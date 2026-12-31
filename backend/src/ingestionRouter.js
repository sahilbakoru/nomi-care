// Patient ingestion endpoints: Google Sheets CSV + inbound webhook.
//
//   GET  /api/ingest/sheets/preview?sheetUrl=…   → headers + 5 sample rows
//   POST /api/ingest/sheets                      → create a batch from a sheet
//   POST /api/webhooks/ingest/:clinicKey         → inbound patient webhook
//   GET  /api/webhooks/logs?limit=50             → recent webhook deliveries
//   POST /api/webhooks/test                      → send one demo webhook
//
// Every webhook call needs the shared secret (header `x-nomi-secret`,
// `?secret=` or body.secret) — default "nomi-demo-secret" (WEBHOOK_SECRET).
import express from 'express';
import { Scenario } from './models/Scenario.js';
import {
  buildPatientAndCallFromRow,
  fetchSheetCsv,
  normalizeGoogleSheetUrl,
  parseCsvText,
} from './services/ingestion.js';
import { parseCsv } from './batch/csv.js';
import { normalizePhone } from './utils/phone.js';

import { resolveModel } from './services/tenantDb.js';

const Batch = resolveModel('Batch');
const WebhookLog = resolveModel('WebhookLog');

export const ingestionRouter = express.Router();

const DEFAULT_CLINIC = 'demo-clinic';
const WEBHOOK_BATCH_NAME = 'Webhook Intake';

function webhookSecret() {
  return process.env.WEBHOOK_SECRET || 'nomi-demo-secret';
}

// Secret may arrive as a header, a query param or a body field.
function secretMatches(req, body) {
  const provided =
    req.headers['x-nomi-secret'] ||
    req.query?.secret ||
    (body && typeof body === 'object' && !Array.isArray(body) ? body.secret : '') ||
    '';
  return String(provided) === webhookSecret();
}

// ---------------------------------------------------------------------------
// Google Sheets: preview
// ---------------------------------------------------------------------------
ingestionRouter.get('/api/ingest/sheets/preview', async (req, res) => {
  try {
    const sheetUrl = String(req.query.sheetUrl || '').trim();
    if (!sheetUrl) return res.status(400).json({ ok: false, error: 'sheetUrl is required' });

    const csvText = await fetchSheetCsv(sheetUrl);
    const rows = parseCsvText(csvText);
    // Show the sheet's own columns (normalized), not the alias keys we add.
    const rawHeaders = (parseCsv(csvText)[0] || [])
      .map((h) => String(h).trim().toLowerCase().replace(/\s+/g, '_'))
      .filter(Boolean);
    const headers = rawHeaders.length
      ? rawHeaders
      : rows.length
        ? Object.keys(rows[0]).filter((k) => k !== '__variables')
        : [];

    res.json({
      ok: true,
      csvUrl: normalizeGoogleSheetUrl(sheetUrl),
      headers,
      rowsCount: rows.length,
      sampleRows: rows.slice(0, 5).map(({ __variables, ...rest }) => ({ ...rest, __variables })),
    });
  } catch (err) {
    console.error('[ingest] sheet preview error:', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Google Sheets: import as a batch (queued calls, nothing is dialled yet)
// ---------------------------------------------------------------------------
ingestionRouter.post('/api/ingest/sheets', async (req, res) => {
  try {
    const body = req.body || {};
    const sheetUrl = String(body.sheetUrl || '').trim();
    if (!sheetUrl) return res.status(400).json({ ok: false, error: 'sheetUrl is required' });

    const defaultScenario = String(body.defaultScenario || 'post_surgery').trim();
    const csvText = await fetchSheetCsv(sheetUrl);
    const rows = parseCsvText(csvText);
    if (!rows.length) {
      return res.status(400).json({ ok: false, error: 'The sheet has no patient rows' });
    }

    const batch = await Batch.create({
      name: body.name || `Sheet import ${new Date().toLocaleString('en-IN')}`,
      status: 'idle',
      mode: 'simulate',
      gapSeconds: 3,
      total: 0,
      source: 'sheets',
      sheetUrl,
      clinicKey: String(body.clinicKey || DEFAULT_CLINIC),
      callIds: [],
    });

    const callIds = [];
    let skippedCount = 0;
    let failedCount = 0;
    const errors = [];

    for (const row of rows) {
      // A row without a name or phone number cannot be called.
      if (!row.name || !row.phone) {
        failedCount += 1;
        errors.push({
          row: row.name || row.phone || Object.values(row)[0] || '?',
          reason: 'name and phone are required',
        });
        continue;
      }
      const { call, skipped, reason } = await buildPatientAndCallFromRow(row, {
        source: 'sheets',
        batchId: batch._id,
        defaultScenario,
        clinicKey: batch.clinicKey,
      });
      callIds.push(call._id);
      if (call.status === 'failed') {
        failedCount += 1;
        errors.push({ row: row.name || row.phone || '?', reason });
      } else if (skipped) {
        skippedCount += 1;
      }
    }

    batch.callIds = callIds;
    batch.total = callIds.length;
    batch.skipped = skippedCount;
    batch.failed = failedCount;
    await batch.save();

    console.log(
      `[ingest] sheet import: ${callIds.length} row(s) → batch ${batch._id} (skipped ${skippedCount}, failed ${failedCount})`
    );

    res.json({
      ok: true,
      batchId: String(batch._id),
      total: batch.total,
      skippedCount,
      failedCount,
      errors: errors.slice(0, 10),
      source: 'sheets',
      sheetUrl,
      preview: rows.slice(0, 5).map(({ __variables, ...rest }) => rest),
    });
  } catch (err) {
    console.error('[ingest] sheet import error:', err.message);
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Webhook: inbound patients
// ---------------------------------------------------------------------------
async function ensureWebhookBatch(clinicKey) {
  const existing = await Batch.findOne({
    clinicKey,
    name: WEBHOOK_BATCH_NAME,
    status: 'idle',
  }).sort({ createdAt: -1 });
  if (existing) return existing;
  return Batch.create({
    name: WEBHOOK_BATCH_NAME,
    status: 'idle',
    mode: 'simulate',
    gapSeconds: 3,
    total: 0,
    source: 'webhook',
    clinicKey,
    callIds: [],
  });
}

// Shared by POST /api/webhooks/ingest/:clinicKey and POST /api/webhooks/test.
async function processWebhookItems({ clinicKey, items, autoBatch = false }) {
  const batch = autoBatch ? await ensureWebhookBatch(clinicKey) : null;
  const callIds = [];
  const errors = [];
  let accepted = 0;
  let failed = 0;
  let skippedConsent = 0;

  for (const item of items) {
    const payload = item && typeof item === 'object' ? item : {};
    const name = String(payload.name || '').trim();
    const phone = normalizePhone(payload.phone);
    const scenarioKey = String(payload.scenario || payload.scenarioKey || 'post_surgery').trim();

    if (!name || !phone) {
      failed += 1;
      errors.push('name and phone are required');
      await WebhookLog.create({
        clinicKey,
        scenarioKey,
        patientName: name,
        phone,
        payload,
        status: 'failed',
        error: 'name and phone are required',
      });
      continue;
    }

    if (!(await Scenario.exists({ key: scenarioKey, active: true }))) {
      failed += 1;
      errors.push(`Unknown scenario: ${scenarioKey}`);
      await WebhookLog.create({
        clinicKey,
        scenarioKey,
        patientName: name,
        phone,
        payload,
        status: 'failed',
        error: `Unknown scenario: ${scenarioKey}`,
      });
      continue;
    }

    // A clinic system is a trusted sender: consent is assumed unless explicitly
    // denied ("no" / false / "0").
    const row = {
      name,
      phone,
      email: payload.email || '',
      scenario: scenarioKey,
      reason: payload.reason || '',
      procedure: payload.procedure || '',
      test_name: payload.test_name || '',
      caregiver_name: payload.caregiver_name || payload.caregiverName || '',
      caregiver_phone: payload.caregiver_phone || payload.caregiverPhone || '',
      language: payload.language || '',
      consent: payload.consent === undefined ? 'yes' : payload.consent,
      __variables: {
        ...(payload.variables && typeof payload.variables === 'object' ? payload.variables : {}),
      },
    };

    const { call, skipped, reason } = await buildPatientAndCallFromRow(row, {
      source: 'webhook',
      batchId: batch?._id || null,
      clinicKey,
      consentDefault: true,
    });

    callIds.push(String(call._id));
    if (skipped) skippedConsent += 1;
    else accepted += 1;

    await WebhookLog.create({
      clinicKey,
      scenarioKey,
      patientName: name,
      phone,
      payload,
      status: 'accepted',
      error: skipped ? reason || 'skipped_no_consent' : '',
      callId: call._id,
    });
  }

  if (batch && callIds.length) {
    const existing = new Set((batch.callIds || []).map(String));
    for (const id of callIds) if (!existing.has(id)) batch.callIds.push(id);
    batch.total = batch.callIds.length;
    batch.skipped = (batch.skipped || 0) + skippedConsent;
    batch.failed = (batch.failed || 0) + failed;
    await batch.save();
  }

  return {
    accepted,
    failed,
    skippedCount: skippedConsent,
    callIds,
    errors: errors.slice(0, 10),
    batchId: batch ? String(batch._id) : null,
  };
}

ingestionRouter.post('/api/webhooks/ingest/:clinicKey', async (req, res) => {
  try {
    const clinicKey = String(req.params.clinicKey || DEFAULT_CLINIC);
    const body = req.body;

    if (!secretMatches(req, body)) {
      await WebhookLog.create({
        clinicKey,
        payload: body && typeof body === 'object' ? body : {},
        status: 'failed',
        error: 'Invalid secret',
      }).catch(() => {});
      return res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
    }

    // Body shapes: { patients: [...] } | [ ... ] | { name, phone, … }
    let items = [];
    let autoBatch = false;
    if (Array.isArray(body)) {
      items = body;
    } else if (body && Array.isArray(body.patients)) {
      items = body.patients;
      autoBatch = Boolean(body.autoBatch);
    } else if (body && typeof body === 'object') {
      items = [body];
      autoBatch = Boolean(body.autoBatch);
    }

    if (!items.length) {
      return res.status(400).json({ ok: false, error: 'No patient payload found' });
    }

    const result = await processWebhookItems({ clinicKey, items, autoBatch });
    console.log(
      `[webhook] ${clinicKey}: accepted ${result.accepted}, failed ${result.failed}${
        result.batchId ? `, batch ${result.batchId}` : ''
      }`
    );
    res.json({ ok: true, clinicKey, ...result });
  } catch (err) {
    console.error('[webhook] ingest error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Recent deliveries (newest first)
ingestionRouter.get('/api/webhooks/logs', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 200));
    const logs = await WebhookLog.find().sort({ createdAt: -1 }).limit(limit).lean();
    res.json(
      logs.map((l) => ({
        ...l,
        id: String(l._id),
        callId: l.callId ? String(l.callId) : null,
      }))
    );
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// One-click demo webhook (same code path as a real delivery)
ingestionRouter.post('/api/webhooks/test', async (req, res) => {
  try {
    const body = req.body || {};
    if (!secretMatches(req, body)) {
      return res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
    }
    const clinicKey = String(body.clinicKey || DEFAULT_CLINIC);
    const item = {
      name: 'Webhook Demo Patient',
      phone: body.phone || '+919800000099',
      email: body.email || '',
      scenario: body.scenario || 'post_surgery',
      reason: 'webhook test',
      procedure: body.procedure || 'laparoscopic surgery',
      consent: 'yes',
    };
    const result = await processWebhookItems({
      clinicKey,
      items: [item],
      autoBatch: Boolean(body.autoBatch),
    });
    res.json({ ok: true, clinicKey, item, ...result });
  } catch (err) {
    console.error('[webhook] test error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

