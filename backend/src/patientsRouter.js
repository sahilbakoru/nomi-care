import express from 'express';
import { normalizePhone } from './utils/phone.js';
import {
  getRecentCallMemory,
  buildMemoryBlock,
  shapePatientMemory,
} from './services/patientMemory.js';

import { resolveModel } from './services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');

export const patientsRouter = express.Router();

// Phone lookup used by the UI ("is this a returning patient?").
// Accepts any input format — the number is normalized exactly as it is on write.
patientsRouter.get('/api/patients/by-phone/:phone', async (req, res) => {
  try {
    const normalized = normalizePhone(req.params.phone);
    if (!normalized) return res.status(400).json({ ok: false, error: 'phone is required' });

    const patient = await Patient.findOne({ phone: normalized })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    if (!patient) {
      return res.json({
        ok: true,
        phone: normalized,
        found: false,
        patient: null,
        recentCalls: [],
        memory: { priorCallCount: 0, memoryUsed: false, totalCalls: 0, summary: '' },
      });
    }

    // Last 3 calls of any status (what a nurse wants to see) …
    const recent = await Call.find({ patientId: patient._id }).sort({ createdAt: -1 }).limit(3).lean();
    // … and the finished calls that actually feed the memory block.
    const memoryCalls = await getRecentCallMemory(patient._id, 2);

    res.json({
      ok: true,
      phone: normalized,
      found: true,
      patient: {
        id: String(patient._id),
        name: patient.name || '',
        phone: patient.phone || '',
        language: patient.language || 'en-IN',
        caregiverName: patient.caregiverName || '',
        caregiverPhone: patient.caregiverPhone || '',
        consentGiven: Boolean(patient.consentGiven),
        verified: Boolean(patient.verified),
        ...shapePatientMemory(patient),
      },
      recentCalls: recent.map((c) => ({
        id: String(c._id),
        callId: String(c._id),
        scenarioKey: c.scenarioKey,
        status: c.status,
        outcome: c.outcome || '',
        summary: c.summary || '',
        redFlags: (c.redFlags || []).length,
        redFlagCount: (c.redFlags || []).length,
        createdAt: c.createdAt,
      })),
      memory: {
        priorCallCount: memoryCalls.length,
        memoryUsed: memoryCalls.length > 0,
        totalCalls: Number(patient.totalCalls || 0),
        summary: buildMemoryBlock(patient, memoryCalls),
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});
