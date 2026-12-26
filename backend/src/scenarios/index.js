import { Scenario } from '../models/Scenario.js';

const SCENARIOS = [
  {
    key: 'post_surgery',
    title: 'Post-Surgery Red-Flag Caller',
    description: '24h follow-up after discharge. Checks fever, pain, swelling.',
    questions: [
      { key: 'fever', prompt: 'Have you had any fever since the surgery?' },
      { key: 'pain', prompt: 'Any severe pain at the surgery site?' },
      { key: 'swelling', prompt: 'Any swelling or redness around the wound?' },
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
      'NOMI ALERT: {{name}} reported {{reason}} {{hours}}h after surgery. ' +
      'Answers: fever={{fever}}, pain={{pain}}, swelling={{swelling}}. Please follow up.',
    active: true,
  },
  {
    key: 'clinic_prep',
    title: 'Clinic Prep Checker',
    description: 'Evening before a blood test. Confirms fasting.',
    questions: [
      { key: 'fasted', prompt: 'Have you eaten or drunk anything except water today?' },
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
      "NOMI: {{name}} has not fasted for tomorrow's blood test. " +
      'Please reschedule. Fast from midnight.',
    active: true,
  },
  {
    key: 'caregiver_checkin',
    title: 'Caregiver Check-In',
    description: 'Daily check for people living alone. Pills and steadiness.',
    questions: [
      { key: 'meds', prompt: 'Did you take your pills today?' },
      { key: 'steady', prompt: 'Do you feel steady on your feet?' },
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
      'NOMI: {{name}} check-in — meds={{meds}}, steady={{steady}}. ' +
      'Please check on them.',
    active: true,
  },
];

export async function seedScenarios() {
  for (const s of SCENARIOS) {
    await Scenario.findOneAndUpdate(
      { key: s.key },
      { $set: s },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
  }
  console.log(`[seed] scenarios upserted: ${SCENARIOS.length}`);
}