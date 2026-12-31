// Nurse Action Page API (signed magic links, no login) + dashboard helpers.
import express from 'express';
import { Scenario } from './models/Scenario.js';
import { config } from './config.js';
import { verifyToken, buildActionUrl } from './services/magicLink.js';
import { getRescheduleSlots, createBooking } from './services/calcom.js';
import { maskPhone, maskEmail } from './services/email.js';
import { emit } from './services/eventBus.js';

import { resolveModel } from './services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');
const Escalation = resolveModel('Escalation');

export const actionRouter = express.Router();

function maskRecipient(channel, recipient) {
  if (!recipient) return '';
  if (channel === 'sms') return maskPhone(recipient);
  if (channel === 'email') return maskEmail(recipient);
  return recipient; // slack channel label
}

async function loadByToken(rawToken) {
  const payload = verifyToken(rawToken);
  if (!payload) return { error: 'Invalid or expired link', status: 401 };

  const call = await Call.findById(payload.callId).catch(() => null);
  if (!call) return { error: 'Call not found', status: 404 };

  const patient = await Patient.findById(call.patientId).catch(() => null);
  const scenario = await Scenario.findOne({ key: call.scenarioKey }).catch(() => null);
  const escalation = await Escalation.findOne({ callId: call._id })
    .sort({ createdAt: -1 })
    .catch(() => null);

  return { payload, call, patient, scenario, escalation };
}

function shapeOverview({ payload, call, patient, scenario, escalation }) {
  const notifications = (call.notifications || []).map((n) => ({
    channel: n.channel,
    role: n.role,
    recipient: maskRecipient(n.channel, n.recipient),
    status: n.status,
    mock: Boolean(n.mock),
    id: n.id || '',
    error: n.error || '',
    ts: n.ts,
  }));

  return {
    ok: true,
    callId: String(call._id),
    patientName: patient?.name || 'Unknown',
    patientPhone: maskPhone(patient?.phone || ''),
    caregiverPhone: maskPhone(patient?.caregiverPhone || ''),
    caregiverName: patient?.caregiverName || '',
    scenarioKey: call.scenarioKey,
    scenarioTitle: scenario?.title || call.scenarioKey,
    scenarioDescription: scenario?.description || '',
    reason: call.reason || '',
    status: call.status,
    nurseStatus: call.nurseStatus || 'none',
    outcome: call.outcome || '',
    summary: call.summary || '',
    language: call.language || 'en-IN',
    createdAt: call.createdAt,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    answers: call.answers || [],
    redFlags: call.redFlags || [],
    transcript: (call.transcript || []).slice(-12),
    notifications,
    actions: call.actions || [],
    booking: call.booking || null,
    followUpBooking: call.followUpBooking || null,
    escalation: escalation
      ? {
          reason: escalation.reason,
          severity: escalation.severity,
          createdAt: escalation.createdAt,
        }
      : null,
    tokenExpiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Shared actions (used by both the magic-link routes and the dashboard routes)
// ---------------------------------------------------------------------------
async function acknowledgeCall(call) {
  call.nurseStatus = 'in_review';
  call.actions.push({ type: 'acknowledge', by: 'nurse', note: '', ts: new Date() });
  call.auditEvents.push({
    type: 'nurse_acknowledge',
    payload: { by: 'nurse', via: 'action_page' },
    ts: new Date(),
  });
  await call.save();
  emit(`call:${call._id}`, {
    type: 'action',
    action: 'acknowledge',
    nurseStatus: call.nurseStatus,
  });
  return call;
}

async function resolveCall(call, note = '') {
  const clean = String(note || '').trim().slice(0, 500);
  call.nurseStatus = 'resolved';
  call.actions.push({ type: 'resolve', by: 'nurse', note: clean, ts: new Date() });
  call.auditEvents.push({
    type: 'nurse_resolve',
    payload: { by: 'nurse', note: clean, via: 'action_page' },
    ts: new Date(),
  });
  await call.save();
  emit(`call:${call._id}`, {
    type: 'action',
    action: 'resolve',
    nurseStatus: call.nurseStatus,
  });
  return call;
}

async function bookCallback(call, patient, slotIso = '') {
  let chosen = String(slotIso || '').trim();
  if (!chosen) {
    const slots = await getRescheduleSlots({ limit: 1 });
    chosen = slots[0]?.slotIso || '';
  }
  if (!chosen) return { ok: false, error: 'No callback slot available' };

  const booking = await createBooking({
    eventType: config.calcom.eventTypeNurse,
    slotIso: chosen,
    patientName: patient?.name || 'Patient',
    patientEmail: patient?.email || '',
    patientPhone: patient?.phone || '',
    notes: 'Nurse callback scheduled from action page',
  });
  if (!booking.ok) return { ok: false, error: booking.error || 'Callback booking failed' };

  call.followUpBooking = {
    id: booking.id,
    slotIso: chosen,
    eventType: booking.eventType || config.calcom.eventTypeNurse,
    link: booking.link || '',
    mock: Boolean(booking.mock),
    warning: booking.warning || '',
    error: booking.error || '',
    ts: new Date(),
  };
  call.nurseStatus = 'follow_up_scheduled';
  call.actions.push({
    type: 'schedule_callback',
    by: 'nurse',
    note: `${booking.label || chosen} (${chosen})`,
    ts: new Date(),
  });
  call.auditEvents.push({
    type: 'nurse_schedule_callback',
    payload: {
      id: booking.id,
      slotIso: chosen,
      label: booking.label || '',
      mock: Boolean(booking.mock),
    },
    ts: new Date(),
  });
  await call.save();
  emit(`call:${call._id}`, {
    type: 'action',
    action: 'schedule_callback',
    nurseStatus: call.nurseStatus,
  });

  return { ok: true, booking: call.followUpBooking, nurseStatus: call.nurseStatus };
}

// ---------------------------------------------------------------------------
// Magic-link routes (no login — the signed token IS the authorisation)
// ---------------------------------------------------------------------------
actionRouter.get('/api/action/:token', async (req, res) => {
  try {
    const ctx = await loadByToken(req.params.token);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    res.json(shapeOverview(ctx));
  } catch (err) {
    console.error('[action] overview error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.get('/api/action/:token/slots', async (req, res) => {
  try {
    const ctx = await loadByToken(req.params.token);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const slots = await getRescheduleSlots({ limit: 3 });
    res.json({ ok: true, slots });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.post('/api/action/:token/acknowledge', async (req, res) => {
  try {
    const ctx = await loadByToken(req.params.token);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const call = await acknowledgeCall(ctx.call);
    res.json({
      ok: true,
      nurseStatus: call.nurseStatus,
      actions: call.actions,
      message: 'Acknowledged — this call is now in review.',
    });
  } catch (err) {
    console.error('[action] acknowledge error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.post('/api/action/:token/resolve', async (req, res) => {
  try {
    const ctx = await loadByToken(req.params.token);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const call = await resolveCall(ctx.call, req.body?.note);
    res.json({
      ok: true,
      nurseStatus: call.nurseStatus,
      actions: call.actions,
      message: 'Marked as resolved.',
    });
  } catch (err) {
    console.error('[action] resolve error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.post('/api/action/:token/schedule-callback', async (req, res) => {
  try {
    const ctx = await loadByToken(req.params.token);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });

    const result = await bookCallback(ctx.call, ctx.patient, req.body?.slotIso);
    if (!result.ok) return res.status(502).json({ ok: false, error: result.error });

    res.json({
      ok: true,
      nurseStatus: result.nurseStatus,
      booking: result.booking,
      actions: ctx.call.actions,
      message: 'Callback scheduled.',
    });
  } catch (err) {
    console.error('[action] schedule-callback error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Dashboard helpers (no token — used by the main Nomi Care UI)
// ---------------------------------------------------------------------------
actionRouter.get('/api/calcom/slots', async (_req, res) => {
  try {
    const slots = await getRescheduleSlots({ limit: 3 });
    res.json({ ok: true, slots });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.get('/api/calls/:id/action-link', async (req, res) => {
  try {
    const call = await Call.findById(req.params.id).catch(() => null);
    if (!call) return res.status(404).json({ ok: false, error: 'Call not found' });
    res.json({ ok: true, url: buildActionUrl(call._id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

async function loadCallWithPatient(id) {
  const call = await Call.findById(id).catch(() => null);
  if (!call) return { error: 'Call not found', status: 404 };
  const patient = await Patient.findById(call.patientId).catch(() => null);
  return { call, patient };
}

actionRouter.post('/api/calls/:id/acknowledge', async (req, res) => {
  try {
    const ctx = await loadCallWithPatient(req.params.id);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const call = await acknowledgeCall(ctx.call);
    res.json({ ok: true, nurseStatus: call.nurseStatus, actions: call.actions });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.post('/api/calls/:id/resolve', async (req, res) => {
  try {
    const ctx = await loadCallWithPatient(req.params.id);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const call = await resolveCall(ctx.call, req.body?.note);
    res.json({ ok: true, nurseStatus: call.nurseStatus, actions: call.actions });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

actionRouter.post('/api/calls/:id/schedule-callback', async (req, res) => {
  try {
    const ctx = await loadCallWithPatient(req.params.id);
    if (ctx.error) return res.status(ctx.status).json({ ok: false, error: ctx.error });
    const result = await bookCallback(ctx.call, ctx.patient, req.body?.slotIso);
    if (!result.ok) return res.status(502).json({ ok: false, error: result.error });
    res.json({ ok: true, nurseStatus: result.nurseStatus, booking: result.booking });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

