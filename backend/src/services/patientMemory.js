// Cross-call patient memory — deterministic, MongoDB-only (no external APIs, no LLM).
//
//   findOrCreatePatientByPhone()  → one Patient per normalized phone number
//   getRecentCallMemory()         → last N finished calls for that patient
//   buildMemoryBlock()            → compact system-prompt block
//   updatePatientMemoryAfterCall()→ snapshot written when a call finalizes

import { normalizePhone } from '../utils/phone.js';

import { resolveModel } from './tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');

export { normalizePhone };

const FINAL_STATUSES = ['completed', 'escalated', 'failed', 'no_answer'];

// Debug string kept on the Call doc (memorySummaryLoaded).
export const MEMORY_DEBUG_LIMIT = 300;

// Names that carry no information — never let one overwrite a real name.
function isPlaceholderName(name) {
  const n = String(name || '').trim();
  if (!n) return true;
  if (/^unknown$/i.test(n)) return true;
  if (/^inbound\b/i.test(n)) return true;
  if (/^test patient$/i.test(n)) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 1. Patient dedupe by normalized phone
// ---------------------------------------------------------------------------
export async function findOrCreatePatientByPhone({
  name = '',
  phone = '',
  caregiverName = '',
  caregiverPhone = '',
  language = '',
  consentGiven = undefined,
  verified = undefined,
} = {}) {
  const normalized = normalizePhone(phone) || 'not-provided';

  // No unique index on purpose (existing dev DBs already contain duplicate test
  // rows), so we take the newest record and merge into it instead.
  const existing = await Patient.findOne({ phone: normalized }).sort({ createdAt: -1, _id: -1 });

  if (!existing) {
    return Patient.create({
      name: name || 'Unknown',
      phone: normalized,
      language: language || 'en-IN',
      caregiverName: caregiverName || '',
      caregiverPhone: caregiverPhone || '',
      consentGiven: consentGiven === true,
      verified: verified === true,
      preferredLanguage: language || '',
    });
  }

  const patient = existing;
  let dirty = false;

  if (name && !isPlaceholderName(name) && patient.name !== name) {
    patient.name = name;
    dirty = true;
  }
  // Only fill blank fields — never blank out a caregiver we already know.
  if (caregiverName && !patient.caregiverName) {
    patient.caregiverName = caregiverName;
    dirty = true;
  }
  if (caregiverPhone && !patient.caregiverPhone) {
    patient.caregiverPhone = caregiverPhone;
    dirty = true;
  }
  if (language && !patient.language) {
    patient.language = language;
    dirty = true;
  }
  if (language && !patient.preferredLanguage) {
    patient.preferredLanguage = language;
    dirty = true;
  }
  // Consent / verification only ever get upgraded.
  if (consentGiven === true && !patient.consentGiven) {
    patient.consentGiven = true;
    dirty = true;
  }
  if (verified === true && !patient.verified) {
    patient.verified = true;
    dirty = true;
  }

  if (dirty) await patient.save();
  return patient;
}

// ---------------------------------------------------------------------------
// 2. Memory read
// ---------------------------------------------------------------------------
export async function getRecentCallMemory(patientId, limit = 2, { excludeCallId = null } = {}) {
  if (!patientId) return [];
  const query = { patientId, status: { $in: ['completed', 'escalated'] } };
  // A call that escalated mid-conversation is already "escalated"; never feed the
  // live call back into its own prompt.
  if (excludeCallId) query._id = { $ne: excludeCallId };

  return Call.find(query)
    .sort({ createdAt: -1 })
    .limit(Math.max(1, Number(limit) || 2))
    .lean();
}

// ---------------------------------------------------------------------------
// 3. Prompt block
// ---------------------------------------------------------------------------
const shortDate = (d) => {
  if (!d) return 'unknown date';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return 'unknown date';
  return date.toISOString().slice(0, 10);
};

const oneLine = (value, max = 220) =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

// Compact (< ~150 words) continuity block. Empty string when there is no history.
export function buildMemoryBlock(patient, priorCalls = []) {
  const calls = (priorCalls || []).filter(Boolean);
  if (!calls.length) return '';

  const last = calls[0];
  const name = patient?.name || 'Patient';
  const language = patient?.preferredLanguage || last.language || 'en-IN';
  const outcome = last.outcome || last.status || 'unknown';
  const answers = (last.answers || []).map((a) => `${a.key}=${a.normalized}`).join(', ');
  const flags = (last.redFlags || []).map((f) => f.reason).join(', ');
  const summary = oneLine(last.summary);

  return [
    'PATIENT MEMORY (from previous calls — use for continuity, do not fabricate):',
    `- Patient: ${name}`,
    `- Preferred language: ${language}`,
    `- Prior calls: ${calls.length}`,
    `- Last call: ${shortDate(last.endedAt || last.createdAt)} (${
      last.scenarioKey || 'unknown'
    }) — outcome: ${outcome}`,
    `- Last answers: ${answers || 'none recorded'}`,
    flags ? `- Last red flags: ${flags}` : null,
    summary ? `- Last summary: ${summary}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

// Rules appended to the prompt whenever a memory block is injected.
export const MEMORY_PROMPT_RULES =
  'Use PATIENT MEMORY only for continuity (language preference, prior answers/outcome). ' +
  'Do not repeat questions already answered in the immediately prior call unless clinically necessary. ' +
  'Never invent details.';

// Short string stored on the Call for debugging ("what did we inject?").
export const memoryDebugString = (block) => String(block || '').slice(0, MEMORY_DEBUG_LIMIT);

// ---------------------------------------------------------------------------
// 4. Memory write (called when a call finalizes)
// ---------------------------------------------------------------------------
export async function updatePatientMemoryAfterCall(callId) {
  const call = await Call.findById(callId).catch(() => null);
  if (!call) return null;
  // Live calls never write memory; only finished ones do.
  if (!FINAL_STATUSES.includes(call.status)) return null;

  const patient = await Patient.findById(call.patientId);
  if (!patient) return null;

  // Count finished calls straight from the DB so the number is always exact —
  // including calls that predate this feature (they were never counted).
  if (!call.memoryUpdated) {
    const finalCount = await Call.countDocuments({
      patientId: call.patientId,
      status: { $in: FINAL_STATUSES },
    });
    patient.totalCalls = Math.max(finalCount, Number(patient.totalCalls || 0));
    call.memoryUpdated = true;
    await call.save();
  }

  // "Last call" snapshot: refresh only when this call is the newest we know of,
  // so an older call finishing late cannot clobber a newer snapshot.
  const when = call.endedAt || new Date();
  const previous = patient.lastCallAt ? new Date(patient.lastCallAt).getTime() : 0;
  if (!previous || when.getTime() >= previous) {
    patient.lastScenarioKey = call.scenarioKey || patient.lastScenarioKey || '';
    patient.lastOutcome = call.outcome || call.status || '';
    patient.lastCallSummary = String(call.summary || '').trim();
    patient.lastCallAt = when;
  }

  patient.preferredLanguage = call.language || patient.preferredLanguage || 'en-IN';

  await patient.save();
  return patient;
}

// Backfill the snapshot from the newest finished call when it is missing or older
// than that call — calls that finished before this feature never wrote one.
export async function backfillPatientSnapshot(patient, priorCalls = []) {
  const newest = (priorCalls || [])[0];
  if (!patient || !newest) return patient;

  const when = newest.endedAt || newest.createdAt || new Date();
  const current = patient.lastCallAt ? new Date(patient.lastCallAt).getTime() : 0;
  if (current && current >= new Date(when).getTime()) return patient;

  patient.lastScenarioKey = newest.scenarioKey || '';
  patient.lastOutcome = newest.outcome || newest.status || '';
  patient.lastCallSummary = String(newest.summary || '').trim();
  patient.lastCallAt = when;
  if (!patient.preferredLanguage) {
    patient.preferredLanguage = newest.language || patient.language || 'en-IN';
  }

  const finals = await Call.countDocuments({
    patientId: patient._id,
    status: { $in: FINAL_STATUSES },
  });
  patient.totalCalls = Math.max(finals, Number(patient.totalCalls || 0));

  await patient.save();
  return patient;
}

// Small helper for the API/UI: the memory fields of a patient, shaped.
export function shapePatientMemory(patient) {
  if (!patient) return null;
  return {
    preferredLanguage: patient.preferredLanguage || '',
    lastScenarioKey: patient.lastScenarioKey || '',
    lastOutcome: patient.lastOutcome || '',
    lastCallSummary: patient.lastCallSummary || '',
    lastCallAt: patient.lastCallAt || null,
    totalCalls: Number(patient.totalCalls || 0),
  };
}

