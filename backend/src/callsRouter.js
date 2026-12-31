import express from 'express';
import { config, isTwilioConfigured } from './config.js';
import { twilioClient } from './twilioClient.js';
import { Scenario } from './models/Scenario.js';
import { beginCall, finalizeCall } from './ai/callOrchestrator.js';
import { emit } from './services/eventBus.js';
import { buildActionUrl } from './services/magicLink.js';
import { findOrCreatePatientByPhone, shapePatientMemory } from './services/patientMemory.js';

import { resolveModel } from './services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');

export const callsRouter = express.Router();

// ---------------------------------------------------------------------------
// TwiML helpers
// ---------------------------------------------------------------------------
function xmlEscape(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// https://host -> wss://host , http://host -> ws://host
function wsBaseUrl() {
  return String(config.baseUrl)
    .replace(/\/+$/, '')
    .replace(/^https:/i, 'wss:')
    .replace(/^http:/i, 'ws:');
}

// Twilio ConversationRelay talks to our WebSocket bridge, which drives the same
// orchestrator the chat simulator uses.
function conversationRelayTwiml(callId, language = 'en-IN') {
  const url = `${wsBaseUrl()}/ws/conversation?callId=${callId}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${xmlEscape(url)}" language="${xmlEscape(language)}" />
  </Connect>
</Response>`;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
callsRouter.get('/api/calls', async (_req, res) => {
  try {
    const calls = await Call.find().sort({ createdAt: -1 }).limit(50).lean();
    const patientIds = [...new Set(calls.map((c) => String(c.patientId)))];
    const patients = await Patient.find({ _id: { $in: patientIds } }).lean();
    const map = new Map(patients.map((p) => [String(p._id), p]));

    res.json(
      calls.map((c) => {
        const patient = map.get(String(c.patientId));
        return {
          ...c,
          callId: String(c._id),
          patientName: patient?.name || 'Unknown',
          phone: patient?.phone || '',
          caregiverPhone: patient?.caregiverPhone || '',
          patient: patient || null,
        };
      })
    );
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

callsRouter.get('/api/calls/:id', async (req, res) => {
  try {
    const call = await Call.findById(req.params.id).lean().catch(() => null);
    if (!call) return res.status(404).json({ ok: false, error: 'Call not found' });

    const patient = await Patient.findById(call.patientId).lean().catch(() => null);
    res.json({
      ...call,
      callId: String(call._id),
      patientName: patient?.name || 'Unknown',
      phone: patient?.phone || '',
      // --- cross-call memory (always present, even for pre-memory calls) ---
      memoryUsed: Boolean(call.memoryUsed),
      patientPriorCallCount: Number(call.patientPriorCallCount || 0),
      memorySummaryLoaded: call.memorySummaryLoaded || '',
      patient: patient
        ? {
            _id: patient._id,
            name: patient.name || '',
            phone: patient.phone || '',
            language: patient.language || 'en-IN',
            caregiverName: patient.caregiverName || '',
            caregiverPhone: patient.caregiverPhone || '',
            ...shapePatientMemory(patient),
          }
        : null,
      // Signed magic link for the Nurse Action Page (7-day expiry).
      actionUrl: buildActionUrl(call._id),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Single manual real call (needs Twilio env vars)
// ---------------------------------------------------------------------------
callsRouter.post('/api/calls/start', async (req, res) => {
  try {
    if (!isTwilioConfigured()) {
      return res.status(400).json({
        ok: false,
        error: 'Twilio number not configured yet. Use simulator.',
      });
    }

    const {
      phone,
      name = 'Test Patient',
      scenarioKey = 'post_surgery',
      caregiverName = '',
      caregiverPhone = '',
      reason = '',
      language = 'en-IN',
    } = req.body || {};

    if (!phone) return res.status(400).json({ ok: false, error: 'phone is required' });

    const scenario = await Scenario.findOne({ key: scenarioKey });
    if (!scenario) {
      return res.status(400).json({ ok: false, error: `Unknown scenario: ${scenarioKey}` });
    }

    const patient = await findOrCreatePatientByPhone({
      name,
      phone,
      caregiverName,
      caregiverPhone,
      language,
      consentGiven: true,
      verified: true,
    });

    const call = await Call.create({
      patientId: patient._id,
      scenarioKey,
      status: 'queued',
      reason,
      language:
        (!language || language === 'en-IN') && patient.preferredLanguage
          ? patient.preferredLanguage
          : language || 'en-IN',
    });

    const twilioCall = await twilioClient.calls.create({
      // Dial the normalized E.164 number stored on the patient record.
      to: patient.phone || phone,
      from: config.twilio.phoneNumber,
      url: `${config.baseUrl}/twilio/outbound?callId=${call._id}`,
      statusCallback: `${config.baseUrl}/twilio/status?callId=${call._id}`,
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
    });

    call.twilioCallSid = twilioCall.sid;
    call.status = 'ringing';
    call.startedAt = new Date();
    call.auditEvents.push({
      type: 'twilio_call_created',
      payload: { sid: twilioCall.sid, to: patient.phone || phone },
      ts: new Date(),
    });
    await call.save();

    console.log('[twilio] call started:', twilioCall.sid, 'to', patient.phone || phone);
    res.json({ ok: true, callId: String(call._id), twilioSid: twilioCall.sid });
  } catch (err) {
    console.error('[twilio] start error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Twilio fetches this TwiML the moment the outbound call is answered.
// It hands the audio to our WebSocket bridge (ConversationRelay).
callsRouter.post('/twilio/outbound', async (req, res) => {
  try {
    const { callId } = req.query;
    let language = 'en-IN';

    if (callId) {
      const call = await Call.findById(callId).catch(() => null);
      if (call) {
        language = call.language || 'en-IN';
        if (['queued', 'ringing'].includes(call.status)) {
          call.status = 'in_progress';
          call.startedAt = call.startedAt || new Date();
          await call.save();
        }
      }
    }

    console.log('[twilio] outbound answered, callId =', callId);
    res.type('text/xml').send(conversationRelayTwiml(callId || 'unknown', language));
  } catch (err) {
    console.error('[twilio] outbound TwiML error:', err.message);
    res.type('text/xml').send('<Response><Say>Sorry, something went wrong.</Say></Response>');
  }
});

// Inbound demo line: creates a Patient + Call when no callId is supplied.
// The greeting lives in the call transcript, so the WS bridge speaks it on "setup".
callsRouter.post('/twilio/inbound', async (req, res) => {
  try {
    const existingId = req.query.callId || req.body?.callId;
    let call = existingId ? await Call.findById(existingId).catch(() => null) : null;

    if (!call) {
      const wantedKey = req.query.scenarioKey || 'post_surgery';
      const scenario = await Scenario.findOne({ key: wantedKey }).catch(() => null);
      const from = req.body?.From || '';

      // Same number calling again → same Patient record (and its memory).
      const patient = await findOrCreatePatientByPhone({
        name: from ? `Inbound ${from}` : 'Inbound Caller',
        phone: from || '+910000000000',
        language: 'en-IN',
        caregiverPhone: config.twilio.demoCaregiverPhone || '',
        consentGiven: true,
        verified: true,
      });

      call = await Call.create({
        patientId: patient._id,
        scenarioKey: scenario?.key || 'post_surgery',
        status: 'in_progress',
        reason: 'inbound call',
        language: 'en-IN',
        startedAt: new Date(),
      });
    }

    const { nomiReply } = await beginCall(call);
    console.log('[twilio] inbound call', String(call._id), '->', nomiReply);

    res.type('text/xml').send(conversationRelayTwiml(call._id, call.language || 'en-IN'));
  } catch (err) {
    console.error('[twilio] inbound TwiML error:', err.message);
    res.type('text/xml').send('<Response><Say>Sorry, something went wrong.</Say></Response>');
  }
});

const STATUS_MAP = {
  queued: 'queued',
  initiated: 'queued',
  ringing: 'ringing',
  'in-progress': 'in_progress',
  completed: 'completed',
  busy: 'no_answer',
  'no-answer': 'no_answer',
  failed: 'failed',
  canceled: 'failed',
};

// Twilio status callback: keeps the Call doc in sync and closes out the run.
callsRouter.post('/twilio/status', async (req, res) => {
  try {
    const { callId } = req.query;
    const { CallStatus, CallSid } = req.body || {};
    const mapped = STATUS_MAP[String(CallStatus || '').toLowerCase()] || null;

    if (callId && mapped) {
      const call = await Call.findById(callId).catch(() => null);
      if (call) {
        if (!call.twilioCallSid && CallSid) call.twilioCallSid = CallSid;
        const isFinal = ['completed', 'escalated', 'failed', 'no_answer'].includes(call.status);

        if (!['completed', 'failed', 'no_answer'].includes(mapped)) {
          if (!isFinal) call.status = mapped;
          await call.save();
        } else if (mapped === 'completed') {
          if (!isFinal) {
            // Hung up before the orchestrator closed the call: run the rules now.
            await finalizeCall(String(call._id));
            const fresh = await Call.findById(call._id);
            if (fresh) {
              if (!fresh.endedAt) fresh.endedAt = new Date();
              await fresh.save();
            }
          } else {
            if (!call.endedAt) call.endedAt = new Date();
            await call.save();
            emit(`call:${call._id}`, {
              type: 'end',
              status: call.status,
              outcome: call.outcome || mapped,
              summary: call.summary,
            });
          }
        } else {
          // failed / no_answer
          if (call.status !== 'escalated') call.status = mapped;
          if (!call.endedAt) call.endedAt = new Date();
          if (!call.outcome) call.outcome = mapped;
          await call.save();
          emit(`call:${call._id}`, {
            type: 'end',
            status: call.status,
            outcome: call.outcome,
            summary: call.summary,
          });
        }
      }
    }

    res.sendStatus(200);
  } catch (err) {
    console.error('[twilio] status error:', err.message);
    res.sendStatus(200);
  }
});

// ---------------------------------------------------------------------------
// Voice helpers (browser Voice Mode + Twilio "say" sanity check)
// ---------------------------------------------------------------------------
const DEFAULT_TEST_SAY_MESSAGE = 'Hi, this is Nomi. This is a test call. Goodbye.';

callsRouter.get('/api/voice/status', (_req, res) => {
  res.json({
    ok: true,
    // Browsers expose speechSynthesis / SpeechRecognition; the UI probes itself
    // too, this flag just tells callers the server expects browser voice to work.
    browserSupportedHint: true,
    twilioConfigured: isTwilioConfigured(),
    bridgePath: '/ws/conversation',
  });
});

// One-off Twilio sanity check: dial a phone and <Say> a message, no DB records.
callsRouter.post('/api/voice/test-say', async (req, res) => {
  try {
    if (!isTwilioConfigured()) {
      return res.status(400).json({
        ok: false,
        error: 'Twilio not configured. Set TWILIO_* env vars to test.',
      });
    }

    const { phone, message } = req.body || {};
    if (!phone) return res.status(400).json({ ok: false, error: 'phone is required' });

    const text = String(message || '').trim() || DEFAULT_TEST_SAY_MESSAGE;
    const twiml = `<Response><Say language="en-IN">${xmlEscape(text)}</Say><Hangup/></Response>`;

    const twilioCall = await twilioClient.calls.create({
      to: phone,
      from: config.twilio.phoneNumber,
      twiml,
    });

    console.log('[twilio] test-say call started:', twilioCall.sid, 'to', phone);
    res.json({ ok: true, sid: twilioCall.sid });
  } catch (err) {
    console.error('[twilio] test-say error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

