// Dynamic {{variable}} interpolation + the variable context offered to clinic
// agents.
//
// Clinic instructions, question prompts and escalation templates may reference
// {{patient_name}}, {{procedure}}, {{test_name}}, … These are interpolated into
// LAYER 2 of the system prompt (clinic configuration). The safety guardrails
// (LAYER 1) are never interpolated and never editable by a clinic, so no
// variable can widen what the agent is allowed to do.

const VAR_PATTERN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

// Replaces {{key}} (whitespace inside the braces is fine) with String(vars[key]).
// Missing / null / empty values become an empty string — never "undefined".
export function interpolateTemplate(template, vars = {}) {
  return String(template ?? '').replace(VAR_PATTERN, (_, key) => {
    const value = vars?.[key];
    if (value === undefined || value === null) return '';
    return String(value);
  });
}

// Answers arrive either as an array of { key, normalized } (Call.answers) or as a
// plain map (e.g. { fever: 'yes' }). Both become { key: value }.
function normalizeAnswers(answers) {
  if (!answers) return {};
  if (Array.isArray(answers)) {
    return Object.fromEntries(
      answers
        .filter((a) => a && a.key)
        .map((a) => [String(a.key), String(a.normalized ?? a.value ?? '')])
    );
  }
  if (typeof answers === 'object') {
    return Object.fromEntries(
      Object.entries(answers).map(([k, v]) => [
        k,
        String(v && typeof v === 'object' ? (v.normalized ?? '') : (v ?? '')),
      ])
    );
  }
  return {};
}

// One object with every variable a template may use. Merge order (later wins):
//   1. built-ins  → patient, clinic, language, date, caregiver
//   2. patient.variables
//   3. call.variables
//   4. derived context (procedure / test_name / reason)
//   5. recorded answers (so escalation templates can say {{fever}}, {{pain}} …)
export function buildVariableContext({ patient, call, scenario, answers } = {}) {
  const patientVars =
    patient?.variables && typeof patient.variables === 'object' ? patient.variables : {};
  const callVars = call?.variables && typeof call.variables === 'object' ? call.variables : {};
  const answerMap = normalizeAnswers(answers ?? call?.answers);

  return {
    // 1) built-ins
    patient_name: patient?.name || 'Patient',
    clinic_name: scenario?.clinicName || 'Nomi Clinic',
    language: call?.language || patient?.language || 'en-IN',
    date: new Date().toLocaleDateString('en-IN'),
    caregiver_name: patient?.caregiverName || '',

    // 2) patient.variables
    ...patientVars,

    // 3) call.variables
    ...callVars,

    // 4) derived context
    procedure: patientVars.procedure || callVars.procedure || '',
    test_name: patientVars.test_name || callVars.test_name || '',
    reason: call?.reason || scenario?.description || '',

    // 5) answers
    ...answerMap,
  };
}

// URL/identifier-safe slug: lowercase, non-alphanumerics collapsed to "_",
// trimmed underscores, max 40 chars.
export function slugify(input) {
  return String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}
