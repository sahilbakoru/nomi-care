import { Scenario } from '../models/Scenario.js';
import { config } from '../config.js';
import { normalizeAnswer, evaluateRedFlags } from '../rules/redFlags.js';
import { emit } from '../services/eventBus.js';
import {
  dispatchEscalationNotifications,
  dispatchCleanSummaryNotifications,
  buildEscalationMessage,
} from '../services/notifications.js';
import { getRescheduleSlots, createBooking } from '../services/calcom.js';
import { updatePatientMemoryAfterCall } from '../services/patientMemory.js';

import { resolveModel } from '../services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');
const Escalation = resolveModel('Escalation');

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'record_answer',
      description:
        'Record the patient answer to ONE checklist question. Call it as soon as the answer is given, ' +
        'before asking the next question. If the patient answers several questions in one sentence, ' +
        'call record_answer once per question in the same turn.',
      parameters: {
        type: 'object',
        properties: {
          questionKey: {
            type: 'string',
            description: 'Checklist key: fever, pain, swelling, fasted, meds, steady',
          },
          rawText: { type: 'string', description: 'Exact patient utterance' },
          normalizedValue: {
            type: 'string',
            description:
              'Normalized meaning. Allowed: fever=[yes,mild,moderate,severe,no,unknown], ' +
              'pain=[severe,moderate,mild,no,unknown], swelling/fasted/meds/steady=[yes,no,unknown]',
          },
          confidence: { type: 'number', description: 'Extraction confidence between 0 and 1' },
          reasoning: { type: 'string', description: 'One short sentence on why this value was chosen' },
        },
        required: ['questionKey', 'rawText', 'normalizedValue', 'confidence'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate_red_flags',
      description: 'Run deterministic red-flag rules on the answers collected so far.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_human_escalation',
      description: 'Escalate red flag to caregiver/nurse via SMS and log escalation.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
          severity: { type: 'string', enum: ['urgent', 'reschedule', 'info'] },
        },
        required: ['reason', 'severity'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_reschedule_slots',
      description:
        'Get the next available appointment slots (for rescheduling a clinic appointment or booking a callback).',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'integer', description: 'How many slots to return (default 3)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_reschedule',
      description:
        'Book the chosen reschedule slot for the patient. Only call after the patient confirms which slot they want.',
      parameters: {
        type: 'object',
        properties: {
          slotIso: { type: 'string', description: 'Exact slotIso returned by get_reschedule_slots' },
          reason: { type: 'string', description: 'Short reason, e.g. "Not fasted"' },
        },
        required: ['slotIso'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'schedule_callback',
      description: 'Book a nurse/doctor callback for the patient at a chosen slot.',
      parameters: {
        type: 'object',
        properties: {
          slotIso: { type: 'string', description: 'slotIso from get_reschedule_slots' },
          reason: { type: 'string', description: 'Why the callback is needed' },
        },
        required: ['slotIso'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'end_call',
      description: 'End the call and save a plain-language summary.',
      parameters: {
        type: 'object',
        properties: {
          outcome: {
            type: 'string',
            enum: ['ok', 'escalated', 'rescheduled', 'stopped', 'timeout'],
          },
          summary: { type: 'string' },
        },
        required: ['outcome', 'summary'],
      },
    },
  },
];

// Allowed normalizedValue enums per question key. The LLM proposes, this validates.
export const ALLOWED_VALUES = {
  fever: ['yes', 'mild', 'moderate', 'severe', 'no', 'unknown'],
  pain: ['severe', 'moderate', 'mild', 'no', 'unknown'],
  swelling: ['yes', 'no', 'unknown'],
  fasted: ['yes', 'no', 'unknown'],
  meds: ['yes', 'no', 'unknown'],
  steady: ['yes', 'no', 'unknown'],
};

// Allowed values for one scenario question: the clinic's own list wins, then the
// built-in enum, then a safe yes/no/unknown default for custom questions.
export function allowedValuesForQuestion(q = {}) {
  const explicit = Array.isArray(q.allowedValues)
    ? q.allowedValues.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
    : [];
  if (explicit.length) return explicit;
  return ALLOWED_VALUES[q.key] || ['yes', 'no', 'unknown'];
}

const FALLBACK_CONFIDENCE_CAP = 0.6;

function callTopic(callId) {
  return `call:${callId}`;
}

function answersToText(answers) {
  const text = (answers || []).map((a) => `${a.key}=${a.normalized}`).join(', ');
  return text || 'none';
}

function buildAutoSummary(call) {
  const flags = call.redFlags || [];
  if (flags.length) {
    return `Red flag: ${flags.map((f) => f.reason).join('; ')}. Answers: ${answersToText(
      call.answers
    )}. Caregiver notified.`;
  }
  return `No red flags. Answers: ${answersToText(call.answers)}.`;
}

export async function executeTool(callId, name, args = {}) {
  const call = await Call.findById(callId);
  if (!call) return { ok: false, error: 'Call not found' };
  const patient = await Patient.findById(call.patientId);
  const scenario = await Scenario.findOne({ key: call.scenarioKey });
  const topic = callTopic(callId);

  if (name === 'record_answer') {
    const questionKey = String(args.questionKey || '').toLowerCase().trim();
    const rawText = String(args.rawText ?? '').trim();
    if (!questionKey) return { ok: false, error: 'questionKey is required' };

    // Custom agents define their own allowed values per question; built-in keys
    // fall back to the fixed enum, a completely unknown key only accepts "unknown".
    const scenarioQuestion = scenario?.questions?.find((q) => q.key === questionKey);
    const allowed = scenarioQuestion
      ? allowedValuesForQuestion(scenarioQuestion)
      : ALLOWED_VALUES[questionKey] || ['unknown'];

    let normalized = String(args.normalizedValue ?? '').toLowerCase().trim();
    let confidence = Number(args.confidence);
    confidence = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0;
    let reasoning = String(args.reasoning ?? '');
    let usedFallback = false;

    // Hybrid guard: only trust LLM output that is in the allowed enum.
    // Otherwise fall back to deterministic keyword extraction (confidence capped).
    if (!normalized || !allowed.includes(normalized)) {
      const kb = normalizeAnswer(rawText, questionKey);
      normalized = allowed.includes(kb.normalized) ? kb.normalized : 'unknown';
      confidence = Math.min(kb.confidence, FALLBACK_CONFIDENCE_CAP);
      usedFallback = true;
      reasoning = reasoning ? `${reasoning} | keyword fallback` : 'keyword fallback';
    }

    // Upsert answer in call.answers
    const existingIdx = call.answers.findIndex((a) => a.key === questionKey);
    const entry = {
      key: questionKey,
      raw: rawText,
      normalized,
      confidence,
      ts: new Date(),
    };
    if (existingIdx >= 0) call.answers[existingIdx] = entry;
    else call.answers.push(entry);

    // Advance checklist step if this key matches a scenario question
    const qIndex = scenario?.questions.findIndex((q) => q.key === questionKey) ?? -1;
    if (qIndex >= 0 && qIndex + 1 > call.currentStep) call.currentStep = qIndex + 1;

    call.auditEvents.push({
      type: 'record_answer',
      payload: { questionKey, rawText, normalized, confidence, reasoning, usedFallback },
      ts: new Date(),
    });
    await call.save();

    emit(topic, {
      type: 'answer',
      key: questionKey,
      raw: rawText,
      normalized,
      confidence,
    });

    return { ok: true, questionKey, normalized, confidence, usedFallback };
  }

  if (name === 'evaluate_red_flags') {
    const flags = evaluateRedFlags(scenario, call.answers);
    call.redFlags = flags.map((f) => ({ ...f, ts: new Date() }));
    call.auditEvents.push({
      type: 'evaluate_red_flags',
      payload: { count: flags.length, flags },
      ts: new Date(),
    });
    await call.save();

    for (const flag of flags) {
      emit(topic, {
        type: 'red_flag',
        reason: flag.reason,
        severity: flag.severity,
        key: flag.key,
      });
    }

    return { ok: true, redFlags: flags };
  }

  if (name === 'request_human_escalation') {
    const severity = args.severity || 'urgent';
    // The escalation template already says "<name> reported <reason>", so drop a
    // leading "Patient reported …" the LLM sometimes prepends.
    const rawReason = String(
      args.reason || call.redFlags?.[0]?.reason || 'Care team follow-up requested'
    );
    const reason = rawReason.replace(/^patient\s+(reported\s+)?/i, '').trim() || rawReason;

    // Deterministic rules decide what counts as a red flag: evaluate if missing.
    let flags = call.redFlags || [];
    let current = call;
    if (!flags.length && call.answers.length) {
      const evalRes = await executeTool(callId, 'evaluate_red_flags', {});
      if ((evalRes.redFlags || []).length) {
        flags = evalRes.redFlags;
        current = await Call.findById(callId);
      }
    }

    const message = buildEscalationMessage({ call: current, patient, scenario, reason });

    // Reflect the escalation state inside the notifications themselves (in-memory
    // only — the persisted values are written below after the fan-out).
    current.status = 'escalated';
    current.outcome = 'escalated';
    current.nurseStatus = 'escalated';

    // Multi-channel fan-out (sms / email / slack) driven by the routing matrix.
    const results = await dispatchEscalationNotifications({
      call: current,
      patient,
      scenario,
      redFlags: flags,
      reason,
      severity,
    });

    const fresh = await Call.findById(callId);
    fresh.status = 'escalated';
    fresh.outcome = 'escalated';
    fresh.nurseStatus = 'escalated';
    // A call is never left without a plain-language summary.
    if (!String(fresh.summary || '').trim()) fresh.summary = buildAutoSummary(fresh);
    fresh.auditEvents.push({
      type: 'request_human_escalation',
      payload: {
        reason,
        severity,
        message,
        notifications: results.map((r) => ({
          channel: r.channel,
          role: r.role,
          recipient: r.recipient,
          status: r.status,
          mock: r.mock,
          id: r.id,
        })),
      },
      ts: new Date(),
    });
    await fresh.save();

    // The call is now in a terminal state — write the patient memory snapshot.
    // Idempotent: end_call may run afterwards and only refreshes the snapshot.
    await updatePatientMemoryAfterCall(fresh._id);

    return {
      ok: true,
      escalated: true,
      reason,
      severity,
      message,
      notifications: results.map((r) => ({
        channel: r.channel,
        role: r.role,
        recipient: r.recipient,
        status: r.status,
        mock: r.mock,
      })),
    };
  }

  if (name === 'get_reschedule_slots') {
    const limit = Math.max(1, Math.min(Number(args.limit) || 3, 5));
    const slots = await getRescheduleSlots({ limit });

    call.auditEvents.push({
      type: 'get_reschedule_slots',
      payload: {
        count: slots.length,
        mock: slots.every((s) => s.mock),
        slots: slots.map((s) => ({ slotIso: s.slotIso, label: s.label })),
      },
      ts: new Date(),
    });
    await call.save();

    return {
      ok: true,
      slots: slots.map((s) => ({
        slotIso: s.slotIso,
        label: s.label,
        mock: Boolean(s.mock),
        ...(s.warning ? { warning: s.warning } : {}),
      })),
    };
  }

  if (name === 'book_reschedule') {
    let slotIso = String(args.slotIso || '').trim();
    if (!slotIso) {
      const slots = await getRescheduleSlots({ limit: 1 });
      slotIso = slots[0]?.slotIso || '';
    }
    if (!slotIso) return { ok: false, error: 'slotIso is required' };

    const booking = await createBooking({
      eventType: config.calcom.eventTypeReschedule,
      slotIso,
      patientName: patient?.name || 'Patient',
      patientEmail: patient?.email || '',
      patientPhone: patient?.phone || '',
      notes: String(args.reason || call.reason || ''),
    });

    if (!booking.ok) {
      call.auditEvents.push({
        type: 'book_reschedule_failed',
        payload: { slotIso, error: booking.error || '' },
        ts: new Date(),
      });
      await call.save();
      return { ok: false, error: booking.error || 'Booking failed' };
    }

    const eventType = booking.eventType || config.calcom.eventTypeReschedule;
    call.booking = {
      id: booking.id,
      slotIso,
      eventType,
      link: booking.link || '',
      mock: Boolean(booking.mock),
      // Carries the Cal.com failure reason when a mock booking was substituted.
      warning: booking.warning || '',
      error: booking.error || '',
      ts: new Date(),
    };
    call.actions.push({
      type: 'book_reschedule',
      by: 'nomi',
      note: booking.label ? `${booking.label} (${slotIso})` : slotIso,
      ts: new Date(),
    });
    if (call.scenarioKey === 'clinic_prep') call.outcome = 'rescheduled';

    call.auditEvents.push({
      type: 'book_reschedule',
      payload: {
        id: booking.id,
        slotIso,
        label: booking.label || '',
        eventType,
        mock: Boolean(booking.mock),
        link: booking.link || '',
        // Surface why a mock booking was created (Cal.com failure), never silent.
        ...(booking.warning ? { warning: booking.warning, error: booking.error || '' } : {}),
      },
      ts: new Date(),
    });
    await call.save();

    return {
      ok: true,
      slotIso,
      label: booking.label || slotIso,
      booking: {
        id: booking.id,
        slotIso,
        eventType,
        link: booking.link || '',
        mock: Boolean(booking.mock),
        ...(booking.warning ? { warning: booking.warning } : {}),
      },
    };
  }

  if (name === 'schedule_callback') {
    let slotIso = String(args.slotIso || '').trim();
    if (!slotIso) {
      const slots = await getRescheduleSlots({ limit: 1 });
      slotIso = slots[0]?.slotIso || '';
    }
    if (!slotIso) return { ok: false, error: 'slotIso is required' };

    const booking = await createBooking({
      eventType: config.calcom.eventTypeNurse,
      slotIso,
      patientName: patient?.name || 'Patient',
      patientEmail: patient?.email || '',
      patientPhone: patient?.phone || '',
      notes: String(args.reason || call.reason || ''),
    });

    if (!booking.ok) {
      call.auditEvents.push({
        type: 'schedule_callback_failed',
        payload: { slotIso, error: booking.error || '' },
        ts: new Date(),
      });
      await call.save();
      return { ok: false, error: booking.error || 'Callback booking failed' };
    }

    const eventType = booking.eventType || config.calcom.eventTypeNurse;
    call.followUpBooking = {
      id: booking.id,
      slotIso,
      eventType,
      link: booking.link || '',
      mock: Boolean(booking.mock),
      warning: booking.warning || '',
      error: booking.error || '',
      ts: new Date(),
    };
    call.nurseStatus = 'follow_up_scheduled';
    call.actions.push({
      type: 'schedule_callback',
      by: 'nomi',
      note: booking.label ? `${booking.label} (${slotIso})` : slotIso,
      ts: new Date(),
    });
    call.auditEvents.push({
      type: 'schedule_callback',
      payload: {
        id: booking.id,
        slotIso,
        label: booking.label || '',
        eventType,
        mock: Boolean(booking.mock),
        link: booking.link || '',
        ...(booking.warning ? { warning: booking.warning, error: booking.error || '' } : {}),
      },
      ts: new Date(),
    });
    await call.save();

    return {
      ok: true,
      slotIso,
      label: booking.label || slotIso,
      booking: {
        id: booking.id,
        slotIso,
        eventType,
        link: booking.link || '',
        mock: Boolean(booking.mock),
        ...(booking.warning ? { warning: booking.warning } : {}),
      },
    };
  }

  if (name === 'end_call') {
    let current = call;

    // Deterministic safety net: rules — not the LLM — decide whether this call
    // is a red flag. If the flags were never evaluated (or came back empty) run
    // them now: evaluate_red_flags persists them and emits red_flag events.
    let flags = current.redFlags || [];
    if (!flags.length && current.answers.length) {
      const evalRes = await executeTool(callId, 'evaluate_red_flags', {});
      if ((evalRes.redFlags || []).length) {
        flags = evalRes.redFlags;
        current = await Call.findById(callId);
      }
    }

    // A red flag (or an escalation outcome) must always have an escalation on record.
    if ((flags.length || args.outcome === 'escalated') && !(await Escalation.exists({ callId: current._id }))) {
      await executeTool(callId, 'request_human_escalation', {
        reason: flags.length ? flags.map((f) => f.reason).join('; ') : 'Care team follow-up requested',
        severity: flags[0]?.severity || 'urgent',
      });
      current = await Call.findById(callId);
    }

    // A rescheduled call (clinic_prep) is a completed call with a booking, even
    // though a red flag ("Not fasted") triggered the front-desk notification.
    const requestedOutcome = String(args.outcome || 'ok');
    const isRescheduled = requestedOutcome === 'rescheduled';
    const escalated =
      !isRescheduled && (requestedOutcome === 'escalated' || flags.length > 0);
    const outcome = isRescheduled ? 'rescheduled' : escalated ? 'escalated' : requestedOutcome;
    const givenSummary = String(args.summary || '').trim();
    const summary = givenSummary || buildAutoSummary(current);

    current.status = escalated ? 'escalated' : 'completed';
    current.outcome = outcome;
    current.summary = summary;
    current.endedAt = new Date();
    current.auditEvents.push({
      type: 'end_call',
      payload: { outcome, summary, autoSummary: !givenSummary },
      ts: new Date(),
    });
    await current.save();

    // Persist the patient's cross-call memory (idempotent per call).
    await updatePatientMemoryAfterCall(current._id);

    // notifyMode "all_results": even a clean call produces a summary notification.
    // (Escalated calls already went through the alert fan-out.)
    if (!escalated && !flags.length) {
      await dispatchCleanSummaryNotifications({ call: current, patient, scenario });
    }

    emit(topic, {
      type: 'end',
      status: current.status,
      outcome,
      summary,
    });

    return { ok: true, outcome, status: current.status, summary };
  }

  return { ok: false, error: `Unknown tool: ${name}` };
}

