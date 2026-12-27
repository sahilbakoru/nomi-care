import { Call } from '../models/Call.js';
import { Patient } from '../models/Patient.js';
import { Scenario } from '../models/Scenario.js';
import { config, isDeepSeekConfigured } from '../config.js';
import { TOOL_DEFINITIONS, executeTool } from './tools.js';
import { normalizeAnswer } from '../rules/redFlags.js';
import { emit } from '../services/eventBus.js';
import { labelForSlot } from '../services/calcom.js';
import {
  findOrCreatePatientByPhone,
  getRecentCallMemory,
  buildMemoryBlock,
  backfillPatientSnapshot,
  memoryDebugString,
  MEMORY_PROMPT_RULES,
} from '../services/patientMemory.js';

const FINAL_STATUSES = ['completed', 'escalated', 'failed', 'no_answer'];

export const MSG_ESCALATED = "Thank you. I'm letting your care team know about this now.";
export const MSG_COMPLETED = "Thank you. I've noted everything and your care team has the summary.";
export const MSG_NOTED = 'Thank you. I have noted that.';
export const MSG_RESCHEDULED =
  'Thank you. Your appointment has been moved and a confirmation SMS will follow.';

function callTopic(callId) {
  return `call:${callId}`;
}

function buildSystemPrompt(scenario, patient, call, memoryBlock = '') {
  const checklist = scenario.questions
    .map((q, i) => `${i + 1}. [${q.key}] ${q.prompt}`)
    .join('\n');

  const recorded = (call.answers || []).length
    ? call.answers.map((a) => `- ${a.key}: ${a.normalized} (confidence ${a.confidence})`).join('\n')
    : '- (nothing recorded yet)';

  return `You are Nomi, an AI safety check-in assistant calling on behalf of a clinic.
Scenario: ${scenario.key} — ${scenario.title} (${scenario.description})

WHO YOU ARE / STYLE
- Introduce yourself ONCE, in your very first message, as an AI assistant calling from the clinic. Never introduce yourself again.
- Ask ONE checklist question at a time.
- Max 2 short sentences per reply.
- Match the patient's language: English, Hindi, or Hinglish.
- If the patient is confused, rephrase the question once in simpler words.

SAFETY (NEVER BREAK)
- Never diagnose. Never advise on medication. Never say "you're fine", "you're okay" or "don't worry".
- Only say "I'll let your care team know."
- If the patient wants to stop, call end_call with outcome="stopped".

TOOL RULES (MANDATORY)
1. Call record_answer as soon as ANY checklist answer is given — BEFORE asking the next question.
2. If the patient answers several questions in one sentence, call record_answer for EACH of those questions in the SAME turn.
3. record_answer(questionKey, rawText, normalizedValue, confidence, reasoning). normalizedValue MUST be one of:
   fever: yes | mild | moderate | severe | no | unknown
   pain: severe | moderate | mild | no | unknown
   swelling: yes | no | unknown
   fasted: yes | no | unknown
   meds: yes | no | unknown
   steady: yes | no | unknown
   Use confidence 0..1. Use "unknown" with confidence below 0.5 when you truly cannot tell.
4. After ALL checklist answers are recorded, call evaluate_red_flags.
5. If evaluate_red_flags returns red flags: call request_human_escalation(reason, severity) and then end_call(outcome="escalated", summary). Exception: for the clinic_prep reschedule case follow the RESCHEDULE FLOW below.
6. If there are no red flags: call end_call(outcome="ok", summary).
7. Never ask the next question before the current answer has been recorded. Never mention tools, JSON or internal keys to the patient.
8. request_human_escalation notifies the nurse, the clinic channel and (when relevant) the caregiver or on-call doctor. Never tell the patient who exactly was contacted — just say the care team has been informed.

RESCHEDULE FLOW (scenario clinic_prep, when fasted = "yes")
- Tell the patient clearly that today's fast did not pass, so the test cannot go ahead.
- Call get_reschedule_slots, then offer the first TWO slots using their labels ("Tomorrow 9:00 AM" / "Tomorrow 11:30 AM") and ask which one they prefer.
- When the patient picks one — even loosely, like "pehla theek hai" or "first one works" — call book_reschedule with that exact slotIso.
- After book_reschedule succeeds: tell the patient the new time and that a confirmation SMS will follow, then call request_human_escalation(reason="Not fasted; rescheduled to <slot label>", severity="reschedule"), then end_call(outcome="rescheduled", summary).
- If the patient does not want a new slot: call request_human_escalation(reason="Not fasted; patient will call the clinic", severity="reschedule") and end_call(outcome="rescheduled", summary).

CALLBACK FLOW (any scenario)
- If the patient asks for a human callback: call get_reschedule_slots, pick the slot they choose, call schedule_callback(slotIso), and confirm the callback time to the patient.

EXAMPLES (patient utterance -> record_answer values)
- "thoda thoda fever tha raat ko" -> questionKey="fever", normalizedValue="mild", confidence=0.9
- "mujhe bukhar hai bahut zyada" -> fever, "severe", 0.9
- "Pain toh normal hai, swelling nahi hai" -> pain="mild" AND swelling="no" (two record_answer calls in one turn)
- "bahut dard ho raha hai" -> pain, "severe", 0.9
- "dard nahi hai" -> pain, "no", 0.9
- "sujan hai" -> swelling, "yes", 0.9
- "sujan nahi hai" -> swelling, "no", 0.92
- "Haan maine chai aur biscuit khaya tha 4 baje" -> fasted, "yes", 0.9
- "only water since morning" -> fasted, "no", 0.9
- "haan liya subah" -> meds, "yes", 0.85
- "nahi liya, bhool gaya" -> meds, "no", 0.9
- "theek hoon, steady hoon" -> steady, "yes", 0.9
- "chakkar aa raha hai" -> steady, "no", 0.9

PATIENT
- Name: ${patient?.name || 'Patient'}
- Language: ${call.language || 'en-IN'}
- Call reason: ${call.reason || scenario.description}

${
  memoryBlock
    ? `${memoryBlock}

MEMORY RULES
- ${MEMORY_PROMPT_RULES}

`
    : ''
}CHECKLIST (ask in this order; skip the ones already recorded)
${checklist}

ANSWERS ALREADY RECORDED
${recorded}
`;
}

export function buildGreeting({ name, scenario, reason }) {
  const firstQ = scenario?.questions?.[0]?.prompt || 'How are you feeling today?';
  const who = name || 'there';
  return `Namaste ${who}, this is Nomi, an AI assistant calling from the clinic${
    reason ? ` about ${reason}` : ''
  }. ${firstQ}`;
}

async function chatCompletion(messages) {
  const payload = JSON.stringify({
    model: config.deepseek.model,
    messages,
    tools: TOOL_DEFINITIONS,
    tool_choice: 'auto',
    temperature: 0.2,
    thinking: { type: 'disabled' },
  });

  let lastErr = null;

  // One retry absorbs transient network hiccups instead of degrading the call.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${config.deepseek.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.deepseek.apiKey}`,
        },
        body: payload,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`DeepSeek API error ${res.status}: ${errText.slice(0, 400)}`);
      }

      const data = await res.json();
      return data.choices?.[0]?.message || {};
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
    }
  }

  throw lastErr;
}

// Sends Nomi's opening line for an existing call and stores it in the transcript.
export async function beginCall(call) {
  const scenario = await Scenario.findOne({ key: call.scenarioKey });
  if (!scenario) throw new Error(`Unknown scenario: ${call.scenarioKey}`);
  const patient = await Patient.findById(call.patientId);

  // --- patient memory: what do we already know about this person? -----------
  // Every start path (simulator / batch / inbound / WS bridge) funnels through
  // here, so the memory stamp is always present on the call.
  const priorCalls = patient
    ? await getRecentCallMemory(patient._id, 2, { excludeCallId: call._id })
    : [];

  // History can predate this feature; fill the snapshot before we read it so the
  // "last outcome / last summary" shown to the nurse is always accurate.
  const patientDoc =
    patient && priorCalls.length ? await backfillPatientSnapshot(patient, priorCalls) : patient;

  const memoryBlock = buildMemoryBlock(patientDoc, priorCalls);
  call.memoryUsed = priorCalls.length > 0;
  call.patientPriorCallCount = priorCalls.length;
  call.memorySummaryLoaded = memoryDebugString(memoryBlock);
  if (priorCalls.length) {
    console.log(
      `[memory] ${patient.name} — ${priorCalls.length} prior call(s) in memory for call ${call._id}`
    );
  }

  const hasGreeting = call.transcript.some((t) => t.speaker === 'nomi');
  const greeting = hasGreeting
    ? [...call.transcript].reverse().find((t) => t.speaker === 'nomi').text
    : buildGreeting({ name: patient?.name, scenario, reason: call.reason });

  if (!hasGreeting) {
    call.transcript.push({ speaker: 'nomi', text: greeting, ts: new Date() });
  }
  if (!FINAL_STATUSES.includes(call.status)) call.status = 'in_progress';
  if (!call.startedAt) call.startedAt = new Date();
  await call.save();

  emit(callTopic(call._id), {
    type: 'transcript',
    speaker: 'nomi',
    text: greeting,
    ts: new Date().toISOString(),
  });

  return { call, nomiReply: greeting, patient: patientDoc, scenario };
}

// Starts a simulated (no Twilio) call. Pass `callId` to reuse a Call that was
// created earlier (batch import / inbound call) instead of creating a new one.
export async function startSimulatedCall({
  callId = null,
  name,
  phone,
  caregiverName = '',
  caregiverPhone = '',
  scenarioKey,
  reason = '',
  language = 'en-IN',
}) {
  if (callId) {
    const existing = await Call.findById(callId);
    if (!existing) throw new Error('Call not found');
    const patient = await Patient.findById(existing.patientId);
    if (patient) {
      let dirty = false;
      if (name && patient.name !== name) {
        patient.name = name;
        dirty = true;
      }
      if (caregiverPhone && patient.caregiverPhone !== caregiverPhone) {
        patient.caregiverPhone = caregiverPhone;
        dirty = true;
      }
      if (caregiverName && patient.caregiverName !== caregiverName) {
        patient.caregiverName = caregiverName;
        dirty = true;
      }
      if (dirty) await patient.save();

      // Memory: when the caller did not pin a language (or left the schema
      // default), reuse what this patient preferred last time.
      if ((!existing.language || existing.language === 'en-IN') && patient.preferredLanguage) {
        existing.language = patient.preferredLanguage;
      }
    }
    return beginCall(existing);
  }

  const scenario = await Scenario.findOne({ key: scenarioKey });
  if (!scenario) throw new Error(`Unknown scenario: ${scenarioKey}`);

  // One Patient per normalized phone number: repeat callers reuse the record
  // (and therefore their memory) instead of creating duplicates.
  const patient = await findOrCreatePatientByPhone({
    name,
    phone,
    caregiverName: caregiverName || (caregiverPhone ? 'Caregiver' : ''),
    caregiverPhone: caregiverPhone || config.twilio.demoCaregiverPhone || '',
    language,
    consentGiven: true,
    verified: true,
  });

  // Language precedence: explicit request → stored preference → schema default.
  const effectiveLanguage =
    (!language || language === 'en-IN') && patient.preferredLanguage
      ? patient.preferredLanguage
      : language || 'en-IN';

  const call = await Call.create({
    patientId: patient._id,
    scenarioKey,
    status: 'in_progress',
    language: effectiveLanguage,
    reason,
    startedAt: new Date(),
  });

  return beginCall(call);
}

// Calls whose PATIENT MEMORY block has already been logged (avoid per-turn spam).
const memoryLogged = new Set();

async function runLlmTurn(callId) {
  const call = await Call.findById(callId);
  const patient = await Patient.findById(call.patientId);
  const scenario = await Scenario.findOne({ key: call.scenarioKey });

  // Continuity: the last finished calls for this patient (never the live one).
  const priorCalls = await getRecentCallMemory(call.patientId, 2, { excludeCallId: call._id });
  const memoryBlock = buildMemoryBlock(patient, priorCalls);
  if (memoryBlock && !memoryLogged.has(String(call._id))) {
    memoryLogged.add(String(call._id));
    console.log(`[memory] PATIENT MEMORY injected for call ${call._id}:\n${memoryBlock}`);
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt(scenario, patient, call, memoryBlock) },
    ...call.transcript.slice(-14).map((t) => ({
      role: t.speaker === 'nomi' ? 'assistant' : 'user',
      content: t.text,
    })),
  ];

  let assistantMsg = await chatCompletion(messages);

  // Tool-call loop (up to 6 rounds: record_answer x N, evaluate, escalate, end)
  for (let round = 0; round < 6; round++) {
    const toolCalls = assistantMsg?.tool_calls || [];
    if (!toolCalls.length) break;

    messages.push(assistantMsg);

    for (const tc of toolCalls) {
      const fnName = tc.function?.name;
      let fnArgs = {};
      try {
        fnArgs = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        fnArgs = {};
      }
      console.log(`[tool] ${fnName}`, JSON.stringify(fnArgs));

      const toolResult = await executeTool(callId, fnName, fnArgs);
      emit(callTopic(callId), { type: 'tool', name: fnName, args: fnArgs, result: toolResult });

      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify(toolResult),
      });
    }

    assistantMsg = await chatCompletion(messages);
  }

  return String(assistantMsg?.content || '').trim();
}


const emitTool = (callId, name, args, result) =>
  emit(callTopic(callId), { type: 'tool', name, args, result });

// Deterministic turn used when the LLM is unavailable (missing key / API error).
// Keyword rules fill any pending question, then the normal escalation flow runs.
async function runDeterministicTurn(callId) {
  const call = await Call.findById(callId);
  if (!call) throw new Error('Call not found');

  // The LLM may have finished the call with tools and only the follow-up chat
  // request failed. Never re-run escalation / end_call on a closed call.
  if (FINAL_STATUSES.includes(call.status)) {
    if (call.status === 'escalated') return MSG_ESCALATED;
    if (call.outcome === 'rescheduled') return MSG_RESCHEDULED;
    return MSG_COMPLETED;
  }

  const scenario = await Scenario.findOne({ key: call.scenarioKey });
  if (!scenario) throw new Error(`Unknown scenario: ${call.scenarioKey}`);

  const lastPatient = [...call.transcript].reverse().find((t) => t.speaker === 'patient');
  const patientText = lastPatient?.text || '';

  const answeredKeys = new Set(call.answers.map((a) => a.key));
  const pendingBefore = scenario.questions.filter((q) => !answeredKeys.has(q.key));

  let recorded = 0;
  for (const q of pendingBefore) {
    const kb = normalizeAnswer(patientText, q.key);
    if (kb.normalized === 'unknown') continue;
    const args = {
      questionKey: q.key,
      rawText: patientText,
      normalizedValue: kb.normalized,
      confidence: kb.confidence,
      reasoning: 'deterministic keyword extraction (LLM unavailable)',
    };
    const result = await executeTool(callId, 'record_answer', args);
    emitTool(callId, 'record_answer', args, result);
    recorded += 1;
  }

  const fresh = await Call.findById(callId);
  const pending = scenario.questions.filter((q) => !fresh.answers.some((a) => a.key === q.key));

  if (pending.length) {
    const next = pending[0];
    return recorded ? `Thank you, I have noted that. ${next.prompt}` : `${next.prompt}`;
  }

  const flagArgs = {};
  const flagsRes = await executeTool(callId, 'evaluate_red_flags', flagArgs);
  emitTool(callId, 'evaluate_red_flags', flagArgs, flagsRes);
  const flags = flagsRes.redFlags || [];

  // clinic_prep: if a slot is already booked keep its outcome, otherwise book
  // the first available slot so the reschedule flow completes without the LLM.
  let rescheduledLabel = '';
  if (fresh.scenarioKey === 'clinic_prep') {
    if (fresh.booking?.slotIso) {
      rescheduledLabel = labelForSlot(fresh.booking.slotIso);
    } else if (flags.length) {
      const slotArgs = { limit: 2 };
      const slotRes = await executeTool(callId, 'get_reschedule_slots', slotArgs);
      emitTool(callId, 'get_reschedule_slots', slotArgs, slotRes);
      const slot = slotRes.slots?.[0];
      if (slot) {
        const bookArgs = { slotIso: slot.slotIso, reason: 'Not fasted' };
        const bookRes = await executeTool(callId, 'book_reschedule', bookArgs);
        emitTool(callId, 'book_reschedule', bookArgs, bookRes);
        if (bookRes.ok) rescheduledLabel = bookRes.label || slot.label || slot.slotIso;
      }
    }
  }

  if (flags.length) {
    const escArgs = {
      reason: rescheduledLabel
        ? `Not fasted; rescheduled to ${rescheduledLabel}`
        : flags.map((f) => f.reason).join('; '),
      severity: flags[0]?.severity || 'urgent',
    };
    const escRes = await executeTool(callId, 'request_human_escalation', escArgs);
    emitTool(callId, 'request_human_escalation', escArgs, escRes);
    const endArgs = { outcome: rescheduledLabel ? 'rescheduled' : 'escalated', summary: '' };
    const endRes = await executeTool(callId, 'end_call', endArgs);
    emitTool(callId, 'end_call', endArgs, endRes);
    return rescheduledLabel ? MSG_RESCHEDULED : MSG_ESCALATED;
  }

  const endArgs = { outcome: 'ok', summary: '' };
  const endRes = await executeTool(callId, 'end_call', endArgs);
  emitTool(callId, 'end_call', endArgs, endRes);
  return MSG_COMPLETED;
}

export async function handlePatientTurn(callId, patientText) {
  const turnStartedAt = Date.now();
  const call = await Call.findById(callId);
  if (!call) throw new Error('Call not found');
  if (FINAL_STATUSES.includes(call.status)) {
    return { nomiReply: 'This call has already ended.', call, done: true };
  }

  const text = String(patientText ?? '').trim();
  if (!text) throw new Error('text is required');

  const topic = callTopic(callId);
  const patientTs = new Date();
  call.transcript.push({ speaker: 'patient', text, ts: patientTs });
  call.status = 'in_progress';
  if (!call.startedAt) call.startedAt = new Date();
  await call.save();

  emit(topic, {
    type: 'transcript',
    speaker: 'patient',
    text,
    ts: patientTs.toISOString(),
  });

  let nomiReply = '';
  if (isDeepSeekConfigured()) {
    try {
      nomiReply = await runLlmTurn(callId);
    } catch (err) {
      console.error('[nomi] LLM error, using deterministic fallback:', err.message);
      await Call.findByIdAndUpdate(callId, {
        $push: {
          auditEvents: { type: 'llm_fallback', payload: { error: err.message }, ts: new Date() },
        },
      }).catch(() => {});
      nomiReply = await runDeterministicTurn(callId);
    }
  } else {
    nomiReply = await runDeterministicTurn(callId);
  }

  let freshCall = await Call.findById(callId);

  // A model can end a call without calling end_call (e.g. it only called
  // request_human_escalation). Close it properly so a summary always exists.
  if (FINAL_STATUSES.includes(freshCall.status) && !freshCall.summary) {
    const endArgs = {
      outcome: freshCall.status === 'escalated' ? 'escalated' : freshCall.outcome || 'ok',
      summary: '',
    };
    const endRes = await executeTool(callId, 'end_call', endArgs);
    emitTool(callId, 'end_call', endArgs, endRes);
    freshCall = await Call.findById(callId);
  }

  if (!nomiReply) {
    if (freshCall.status === 'escalated') nomiReply = MSG_ESCALATED;
    else if (freshCall.status === 'completed' && freshCall.outcome === 'rescheduled') {
      nomiReply = MSG_RESCHEDULED;
    } else if (freshCall.status === 'completed') nomiReply = MSG_COMPLETED;
    else nomiReply = MSG_NOTED;
  }

  const replyTs = new Date();
  freshCall.transcript.push({ speaker: 'nomi', text: nomiReply, ts: replyTs });

  // Latency telemetry (audit + future CSV export). The browser measures its own
  // round-trip separately; the return shape of handlePatientTurn is unchanged.
  const turnIndex = freshCall.transcript.filter((t) => t.speaker === 'patient').length;
  freshCall.auditEvents.push({
    type: 'latency',
    payload: { ms: Date.now() - turnStartedAt, turnIndex },
    ts: new Date(),
  });

  await freshCall.save();

  emit(topic, {
    type: 'transcript',
    speaker: 'nomi',
    text: nomiReply,
    ts: replyTs.toISOString(),
  });

  freshCall = await Call.findById(callId);
  const done = FINAL_STATUSES.includes(freshCall.status);
  return { nomiReply, call: freshCall, done };
}

// Safety net: runs the deterministic rules and closes a call that was left open
// (script ran out, callee hung up, batch timed out).
export async function finalizeCall(callId, { outcome = 'ok', summary = '' } = {}) {
  const call = await Call.findById(callId);
  if (!call) return null;
  if (FINAL_STATUSES.includes(call.status)) return call;

  const flagArgs = {};
  const flagsRes = await executeTool(callId, 'evaluate_red_flags', flagArgs);
  emitTool(callId, 'evaluate_red_flags', flagArgs, flagsRes);
  const flags = flagsRes.redFlags || [];

  if (flags.length) {
    const escArgs = {
      reason: flags.map((f) => f.reason).join('; '),
      severity: flags[0]?.severity || 'urgent',
    };
    const escRes = await executeTool(callId, 'request_human_escalation', escArgs);
    emitTool(callId, 'request_human_escalation', escArgs, escRes);

    // A clinic_prep call that already has a booking is a reschedule, not an escalation.
    const isRescheduled = call.scenarioKey === 'clinic_prep' && Boolean(call.booking);
    const endArgs = { outcome: isRescheduled ? 'rescheduled' : 'escalated', summary };
    const endRes = await executeTool(callId, 'end_call', endArgs);
    emitTool(callId, 'end_call', endArgs, endRes);
  } else {
    const endArgs = { outcome, summary };
    const endRes = await executeTool(callId, 'end_call', endArgs);
    emitTool(callId, 'end_call', endArgs, endRes);
  }

  return Call.findById(callId);
}

