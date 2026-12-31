import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Scenario } from './models/Scenario.js';
import { config, isTwilioConfigured } from './config.js';
import { parsePatientRows, CSV_COLUMNS } from './batch/csv.js';
import { startBatchRunner, getControl, isRunning } from './batch/runner.js';
import { findOrCreatePatientByPhone } from './services/patientMemory.js';
import { normalizePhone } from './utils/phone.js';

import { resolveModel } from './services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');
const Batch = resolveModel('Batch');

export const batchesRouter = express.Router();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE_CSV_PATH = path.resolve(__dirname, '../../sample-patients.csv');

function shapeCall(call, patient) {
  return {
    callId: String(call._id),
    patientId: String(call.patientId),
    patientName: patient?.name || 'Unknown',
    phone: patient?.phone || '',
    caregiverName: patient?.caregiverName || '',
    caregiverPhone: patient?.caregiverPhone || '',
    scenarioKey: call.scenarioKey,
    status: call.status,
    reason: call.reason || '',
    language: call.language || 'en-IN',
    answers: call.answers || [],
    redFlags: call.redFlags || [],
    summary: call.summary || '',
    outcome: call.outcome || '',
    createdAt: call.createdAt,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
  };
}

async function hydrateCalls(calls) {
  const patientIds = [...new Set(calls.map((c) => String(c.patientId)))];
  const patients = await Patient.find({ _id: { $in: patientIds } }).lean();
  const map = new Map(patients.map((p) => [String(p._id), p]));
  return calls.map((c) => shapeCall(c, map.get(String(c.patientId))));
}

// ---------------------------------------------------------------------------
// Import a CSV (JSON body with csvText/useSample, or raw text/csv body)
// Columns: name,phone,scenario,reason,caregiver_name,caregiver_phone,language,consent
// ---------------------------------------------------------------------------
batchesRouter.post('/api/batches/import', async (req, res) => {
  try {
    const body = typeof req.body === 'string' ? { csvText: req.body } : req.body || {};
    const { csvText, useSample = false, name, mode = 'simulate' } = body;

    let text = csvText || '';
    if (useSample) text = await fs.readFile(SAMPLE_CSV_PATH, 'utf8');
    if (!String(text).trim()) {
      return res.status(400).json({
        ok: false,
        error: `csvText is required (or pass useSample: true). Expected columns: ${CSV_COLUMNS.join(',')}`,
      });
    }

    const rows = parsePatientRows(text);
    if (!rows.length) {
      return res.status(400).json({
        ok: false,
        error: `No patient rows found. Expected columns: ${CSV_COLUMNS.join(',')}`,
      });
    }

    const runMode = mode === 'real' ? 'real' : 'simulate';
    const trialMode = runMode === 'real' && config.twilio.trialMode;

    const batch = await Batch.create({
      name: name || `Batch ${new Date().toLocaleString('en-IN')}`,
      status: 'idle',
      mode: runMode,
      gapSeconds: 3,
      total: 0,
      source: 'csv',
    });

    const scenarioKeys = new Set(
      (await Scenario.find({ active: true }).lean()).map((s) => s.key)
    );

    const callIds = [];
    let skippedCount = 0;
    let failedCount = 0;

    for (const row of rows) {
      const consentGiven = String(row.consent || '').trim().toLowerCase() === 'yes';
      const normalizedPhone = normalizePhone(row.phone);
      const phoneVerified =
        !trialMode ||
        (config.twilio.verifiedNumbers || []).map(normalizePhone).includes(normalizedPhone);

      // One Patient per normalized phone: a number that already exists (from an
      // earlier call or an earlier CSV row) is reused instead of duplicated.
      const patient = await findOrCreatePatientByPhone({
        name: row.name || 'Unknown',
        phone: row.phone || 'not-provided',
        language: row.language || 'en-IN',
        caregiverName: row.caregiverName || '',
        caregiverPhone: row.caregiverPhone || '',
        consentGiven,
        // Simulate mode never dials, so numbers count as verified.
        verified: runMode === 'simulate' ? true : phoneVerified,
      });

      // Email + any extra CSV columns (procedure, test_name, surgery_date, …) are
      // kept on the patient so {{variables}} resolve for this person.
      let patientDirty = false;
      if (row.email && patient.email !== row.email) {
        patient.email = row.email;
        patientDirty = true;
      }
      if (patient.source !== 'csv') {
        patient.source = 'csv';
        patientDirty = true;
      }
      const rowVars = row.variables && Object.keys(row.variables).length ? row.variables : null;
      if (rowVars) {
        const merged = { ...(patient.variables || {}), ...rowVars };
        if (JSON.stringify(merged) !== JSON.stringify(patient.variables || {})) {
          patient.variables = merged;
          patientDirty = true;
        }
      }
      if (patientDirty) await patient.save();

      let status = 'queued';
      let skipReason = '';

      if (!row.name || !row.phone) {
        status = 'failed';
        skipReason = 'Missing name or phone';
      } else if (!scenarioKeys.has(row.scenarioKey)) {
        status = 'failed';
        skipReason = `Unknown scenario: ${row.scenarioKey}`;
      } else if (!consentGiven) {
        status = 'skipped_no_consent';
        skipReason = 'Consent not given (consent must be "yes")';
      } else if (runMode === 'real' && trialMode && !phoneVerified) {
        status = 'skipped_unverified';
        skipReason = 'Trial mode: number not in VERIFIED_NUMBERS';
      }

      const auditEvents = skipReason
        ? [
            {
              type: status === 'failed' ? 'import_failed' : 'import_skipped',
              payload: { reason: skipReason, row, mode: runMode },
              ts: new Date(),
            },
          ]
        : [];

      const call = await Call.create({
        batchId: batch._id,
        patientId: patient._id,
        scenarioKey: row.scenarioKey,
        status,
        reason: row.reason || '',
        language: row.language || 'en-IN',
        // {{variables}} available to the agent for this row.
        variables: row.variables || {},
        outcome: skipReason ? status : '',
        auditEvents,
      });

      callIds.push(call._id);
      if (status === 'failed') failedCount += 1;
      else if (status.startsWith('skipped')) skippedCount += 1;
    }

    batch.callIds = callIds;
    batch.total = callIds.length;
    batch.skipped = skippedCount;
    batch.failed = failedCount;
    await batch.save();

    console.log(
      `[batch] imported ${callIds.length} rows (skipped ${skippedCount}, failed ${failedCount}) batch=${batch._id}`
    );

    res.json({
      ok: true,
      batchId: String(batch._id),
      total: batch.total,
      skippedCount: skippedCount + failedCount,
      failedCount,
      status: batch.status,
      mode: runMode,
    });
  } catch (err) {
    console.error('[batch] import error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
batchesRouter.get('/api/batches', async (_req, res) => {
  try {
    const batches = await Batch.find().sort({ createdAt: -1 }).limit(20).lean();
    res.json(batches.map((b) => ({ ...b, batchId: String(b._id) })));
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

batchesRouter.get('/api/batches/:id', async (req, res) => {
  try {
    const batch = await Batch.findById(req.params.id).lean().catch(() => null);
    if (!batch) return res.status(404).json({ ok: false, error: 'Batch not found' });

    const calls = await Call.find({ batchId: batch._id })
      .sort({ createdAt: 1, _id: 1 })
      .lean();

    res.json({
      ...batch,
      batchId: String(batch._id),
      calls: await hydrateCalls(calls),
      running: isRunning(String(batch._id)),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Runner controls
// ---------------------------------------------------------------------------
batchesRouter.post('/api/batches/:id/start', async (req, res) => {
  try {
    const id = String(req.params.id);
    const { mode = 'simulate' } = req.body || {};
    const runMode = mode === 'real' ? 'real' : 'simulate';

    if (runMode === 'real' && !isTwilioConfigured()) {
      return res.status(400).json({
        ok: false,
        error:
          'Twilio is not configured yet. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and a real E.164 TWILIO_PHONE_NUMBER to .env (and BASE_URL must be a public https URL) then restart. Use mode "simulate" for now.',
      });
    }

    const batch = await Batch.findById(id).catch(() => null);
    if (!batch) return res.status(404).json({ ok: false, error: 'Batch not found' });
    if (isRunning(id)) {
      return res.status(409).json({ ok: false, error: 'Batch is already running' });
    }

    await startBatchRunner(id, runMode);
    res.json({ ok: true, batchId: id, mode: runMode, started: true });
  } catch (err) {
    console.error('[batch] start error:', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

batchesRouter.post('/api/batches/:id/pause', async (req, res) => {
  const id = String(req.params.id);
  if (!isRunning(id)) {
    return res.status(400).json({ ok: false, error: 'Batch is not running' });
  }
  // The current call is allowed to finish, then the runner stops before the next.
  getControl(id).pause = true;
  res.json({ ok: true, batchId: id, pausing: true });
});

batchesRouter.post('/api/batches/:id/stop', async (req, res) => {
  const id = String(req.params.id);
  if (!isRunning(id)) {
    return res.status(400).json({ ok: false, error: 'Batch is not running' });
  }
  getControl(id).stop = true;
  res.json({ ok: true, batchId: id, stopping: true });
});

