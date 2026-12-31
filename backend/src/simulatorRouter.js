import express from 'express';
import { Scenario } from './models/Scenario.js';
import { startSimulatedCall, handlePatientTurn } from './ai/callOrchestrator.js';
import { shapePatientMemory } from './services/patientMemory.js';

import { resolveModel } from './services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');

export const simulatorRouter = express.Router();

// Start a simulated call (no Twilio needed)
simulatorRouter.post('/api/simulator/start', async (req, res) => {
  try {
    const {
      name = 'Rakesh Kumar',
      phone = '+919800000001',
      caregiverName = '',
      caregiverPhone = '+919800000002',
      scenarioKey = 'post_surgery',
      reason = 'hernia surgery yesterday',
      language = 'en-IN',
      // {{variables}} for this call: { procedure, test_name, ... }
      variables = {},
    } = req.body || {};

    const scenario = await Scenario.findOne({ key: scenarioKey });
    if (!scenario) {
      return res.status(400).json({ ok: false, error: `Unknown scenario: ${scenarioKey}` });
    }

    const { call, nomiReply, patient } = await startSimulatedCall({
      name,
      phone,
      caregiverName,
      caregiverPhone,
      scenarioKey,
      reason,
      language,
      variables: variables && typeof variables === 'object' ? variables : {},
    });

    res.json({
      ok: true,
      callId: String(call._id),
      nomiReply,
      call,
      // Returning-patient context so the UI can show the memory badge immediately.
      memory: {
        used: Boolean(call.memoryUsed),
        priorCallCount: Number(call.patientPriorCallCount || 0),
        summary: call.memorySummaryLoaded || '',
      },
      patient: patient
        ? {
            id: String(patient._id),
            name: patient.name || '',
            phone: patient.phone || '',
            language: patient.language || 'en-IN',
            caregiverName: patient.caregiverName || '',
            caregiverPhone: patient.caregiverPhone || '',
            ...shapePatientMemory(patient),
          }
        : null,
    });
  } catch (err) {
    console.error('[simulator] start error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Send patient speech text and get Nomi's next reply.
// All SSE events (transcript / tool / answer / red_flag / escalation / end)
// are emitted from the orchestrator + tools, so the UI updates live.
simulatorRouter.post('/api/simulator/:callId/turn', async (req, res) => {
  try {
    const { text } = req.body || {};
    if (!String(text ?? '').trim()) {
      return res.status(400).json({ ok: false, error: 'text is required' });
    }

    const result = await handlePatientTurn(req.params.callId, String(text));

    res.json({
      ok: true,
      nomiReply: result.nomiReply,
      done: result.done,
      status: result.call.status,
      outcome: result.call.outcome,
      answers: result.call.answers,
      redFlags: result.call.redFlags,
      summary: result.call.summary,
    });
  } catch (err) {
    console.error('[simulator] turn error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Handy for the "Open Chat" deep link: call + patient in one payload.
simulatorRouter.get('/api/simulator/:callId', async (req, res) => {
  try {
    const call = await Call.findById(req.params.callId).lean().catch(() => null);
    if (!call) return res.status(404).json({ ok: false, error: 'Call not found' });
    const patient = await Patient.findById(call.patientId).lean().catch(() => null);
    res.json({ ok: true, call: { ...call, callId: String(call._id) }, patient: patient || null });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});
