// Built-in calling-agent templates.
//
// These three are TEMPLATES (isTemplate: true): a clinic can use them as-is or
// duplicate one and customise it, but they can never be edited or deleted — the
// safety guardrails they rely on must stay intact.
//
// seedScenarios() upserts ONLY these keys with $set, so custom agents and any
// clinic edits to their own agents are never overwritten or removed.
import { Scenario } from '../models/Scenario.js';

const DEFAULT_VARIABLES = ['patient_name', 'procedure', 'test_name', 'reason'];

const ALLOWED = {
  fever: ['yes', 'mild', 'moderate', 'severe', 'no', 'unknown'],
  pain: ['severe', 'moderate', 'mild', 'no', 'unknown'],
  swelling: ['yes', 'no', 'unknown'],
  fasted: ['yes', 'no', 'unknown'],
  meds: ['yes', 'no', 'unknown'],
  steady: ['yes', 'no', 'unknown'],
};

const SCENARIOS = [
  {
    key: 'post_surgery',
    title: 'Post-Surgery Red-Flag Caller',
    description: '24h follow-up after discharge. Checks fever, pain, swelling.',
    isTemplate: true,
    clinicKey: 'demo-clinic',
    clinicName: 'Apollo Clinic',
    promptInstructions:
      'Ask about recovery after {{procedure}} for {{patient_name}}. ' +
      'Be warm, clear, and check fever, pain, and swelling.',
    variables: DEFAULT_VARIABLES,
    notifyMode: 'urgent_only',
    notifyChannels: { email: true, slack: true, sms: true },
    questions: [
      {
        key: 'fever',
        prompt: 'Have you had any fever since the surgery?',
        allowedValues: ALLOWED.fever,
      },
      {
        key: 'pain',
        prompt: 'Any severe pain at the surgery site?',
        allowedValues: ALLOWED.pain,
      },
      {
        key: 'swelling',
        prompt: 'Any swelling or redness around the wound?',
        allowedValues: ALLOWED.swelling,
      },
    ],
    redFlagRules: [
      {
        key: 'fever',
        operator: 'in',
        values: ['yes', 'mild', 'moderate', 'severe'],
        severity: 'urgent',
        reason: 'Fever reported',
      },
      {
        key: 'pain',
        operator: 'in',
        values: ['severe', 'moderate'],
        severity: 'urgent',
        reason: 'Significant pain',
      },
      {
        key: 'swelling',
        operator: 'eq',
        values: ['yes'],
        severity: 'urgent',
        reason: 'Swelling reported',
      },
    ],
    escalationTemplate:
      'NOMI ALERT: {{patient_name}} reported {{reason}} {{hours}}h after {{procedure}}. ' +
      'Answers: fever={{fever}}, pain={{pain}}, swelling={{swelling}}. Please follow up.',
    active: true,
  },
  {
    key: 'clinic_prep',
    title: 'Clinic Prep Checker',
    description: 'Evening before a blood test. Confirms fasting.',
    isTemplate: true,
    clinicKey: 'demo-clinic',
    clinicName: 'Apollo Clinic',
    promptInstructions:
      'Remind {{patient_name}} about {{test_name}} tomorrow and politely check whether they ' +
      'have eaten or drunk anything except water.',
    variables: DEFAULT_VARIABLES,
    notifyMode: 'urgent_only',
    notifyChannels: { email: true, slack: true, sms: true },
    questions: [
      {
        key: 'fasted',
        prompt: 'Have you eaten or drunk anything except water today?',
        allowedValues: ALLOWED.fasted,
      },
    ],
    redFlagRules: [
      {
        key: 'fasted',
        operator: 'eq',
        values: ['yes'],
        severity: 'reschedule',
        reason: 'Not fasted',
      },
    ],
    escalationTemplate:
      "NOMI: {{patient_name}} has not fasted for tomorrow's {{test_name}}. " +
      'Please reschedule. Fast from midnight.',
    active: true,
  },
  {
    key: 'caregiver_checkin',
    title: 'Caregiver Check-In',
    description: 'Daily check for people living alone. Pills and steadiness.',
    isTemplate: true,
    clinicKey: 'demo-clinic',
    clinicName: 'Apollo Clinic',
    promptInstructions: 'Daily check for {{patient_name}}. Ask about pills and steadiness.',
    variables: DEFAULT_VARIABLES,
    notifyMode: 'urgent_only',
    notifyChannels: { email: true, slack: true, sms: true },
    questions: [
      { key: 'meds', prompt: 'Did you take your pills today?', allowedValues: ALLOWED.meds },
      { key: 'steady', prompt: 'Do you feel steady on your feet?', allowedValues: ALLOWED.steady },
    ],
    redFlagRules: [
      {
        key: 'meds',
        operator: 'eq',
        values: ['no'],
        severity: 'urgent',
        reason: 'Medication missed',
      },
      {
        key: 'steady',
        operator: 'eq',
        values: ['no'],
        severity: 'urgent',
        reason: 'Reports unsteady',
      },
    ],
    escalationTemplate:
      'NOMI: {{patient_name}} check-in — meds={{meds}}, steady={{steady}}. ' +
      'Please check on them.',
    active: true,
  },
];

export const BUILT_IN_SCENARIO_KEYS = SCENARIOS.map((s) => s.key);

// Upsert only the built-in keys. Custom clinic agents (isTemplate:false, own keys)
// are never touched, which is why this is safe to run on every boot.
export async function seedScenarios() {
  for (const s of SCENARIOS) {
    await Scenario.findOneAndUpdate(
      { key: s.key },
      { $set: { ...s, updatedAt: new Date() } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  }
  console.log(`[seed] scenarios upserted: ${SCENARIOS.length} (built-in templates only)`);
}
