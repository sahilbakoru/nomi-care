// Escalation routing matrix: decides WHO gets told WHAT, on WHICH channel.
// Pure + deterministic so it is easy to reason about and test.
import { config } from '../config.js';

const KNOWN_SCENARIOS = ['post_surgery', 'clinic_prep', 'caregiver_checkin'];

// Slack has no per-recipient address on an incoming webhook, so we use a stable
// channel label as the "recipient" (used for display + dedupe).
const SLACK_CHANNELS = {
  postOp: '#post-op-alerts',
  frontDesk: '#front-desk',
  caregiver: '#caregiver-checkins',
  nurse: '#nurse-alerts',
};

function toAnswerMap(answers) {
  if (!answers) return {};
  if (Array.isArray(answers)) {
    return Object.fromEntries(
      answers.map((a) => [a.key, String(a.normalized ?? a.value ?? '').toLowerCase()])
    );
  }
  return Object.fromEntries(
    Object.entries(answers).map(([k, v]) => [
      k,
      String(typeof v === 'string' ? v : v?.normalized ?? '').toLowerCase(),
    ])
  );
}

function looksLikeNoAnswer(answers, redFlags) {
  const reasons = (redFlags || []).map((f) => String(f.reason || '')).join(' | ');
  if (/no[_ ]?answer|not answered|did not answer|unreachable|no response/i.test(reasons)) return true;
  return answers.no_answer === 'yes' || answers.no_answer === 'true';
}

/**
 * @returns {Array<{channel:'sms'|'email'|'slack', role:string, recipient:string, priority:'urgent'|'normal', messageHint:string}>}
 */
export function resolveRouting(scenarioKey, answers, redFlags = [], patient = {}) {
  const routes = [];
  if (patient?.optOut) return routes;

  const a = toAnswerMap(answers);
  const flags = Array.isArray(redFlags) ? redFlags : [];
  const hasFlag = flags.length > 0;
  const unclear = flags.some((f) => /^Unclear answer/i.test(String(f.reason || '')));
  const nurseEmail = patient?.assignedNurseEmail || config.notify.nurseEmail;

  const push = (channel, role, recipient, priority, messageHint) => {
    if (!recipient) return;
    routes.push({ channel, role, recipient, priority, messageHint });
  };

  if (scenarioKey === 'post_surgery') {
    if (hasFlag) {
      push('email', 'post_op_nurse', nurseEmail, 'urgent', 'Post-op red flag — nurse review');
      push('slack', 'post_op_nurse', SLACK_CHANNELS.postOp, 'urgent', 'Post-op red flag — team channel');
    }

    const severe =
      ['severe', 'moderate'].includes(a.fever) || a.pain === 'severe';
    if (severe) {
      const doctorPhone =
        patient?.onCallDoctorPhone ||
        config.twilio.demoCaregiverPhone ||
        config.notify.onCallDoctorPhone;
      push('sms', 'on_call_doctor', doctorPhone, 'urgent', 'Urgent: on-call doctor review');
    } else if (a.fever === 'mild' || a.pain === 'moderate') {
      push(
        'sms',
        'caregiver',
        patient?.caregiverPhone,
        hasFlag ? 'urgent' : 'normal',
        'Caregiver heads-up SMS'
      );
    }
  } else if (scenarioKey === 'clinic_prep') {
    if (a.fasted === 'yes') {
      push('email', 'front_desk', config.notify.nurseEmail, 'normal', 'Fasting failed — front desk');
      push('slack', 'front_desk', SLACK_CHANNELS.frontDesk, 'normal', 'Fasting failed — reschedule');
    }
  } else if (scenarioKey === 'caregiver_checkin') {
    const noAnswer = looksLikeNoAnswer(a, flags);
    if (a.meds === 'no' || a.steady === 'no' || noAnswer) {
      push('sms', 'caregiver', patient?.caregiverPhone, 'urgent', 'Caregiver check-in alert');
      if (a.steady === 'no' || noAnswer) {
        push('email', 'caregiver_nurse', nurseEmail, 'urgent', 'Unsteady / no answer — nurse review');
      }
      if (hasFlag || noAnswer) {
        push('slack', 'caregiver_nurse', SLACK_CHANNELS.caregiver, 'urgent', 'Caregiver check-in urgent');
      }
    }
  }

  // Unclear answers or an unknown scenario always reach a human.
  if (unclear || !KNOWN_SCENARIOS.includes(scenarioKey)) {
    push('email', 'nurse', nurseEmail, 'urgent', 'Unclear answer — nurse review');
    push('slack', 'nurse', SLACK_CHANNELS.nurse, 'urgent', 'Unclear answer — team channel');
  }

  // Deduplicate the same channel + recipient (first match wins).
  const seen = new Set();
  return routes.filter((r) => {
    const key = `${r.channel}:${r.recipient}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const SLACK_CHANNEL_LABELS = SLACK_CHANNELS;
