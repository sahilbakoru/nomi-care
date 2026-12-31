// Fans an escalation out to every channel/role chosen by the routing matrix and
// records exactly what was sent (real or mock) on the Call + Escalation docs.
import { emit } from './eventBus.js';
import { sendSms } from './sms.js';
import { sendSlackAlert } from './slack.js';
import { sendNurseAlertEmail, sendCleanSummaryEmail, maskPhone } from './email.js';
import { resolveRouting } from './routing.js';
import { buildActionUrl } from './magicLink.js';
import { interpolateTemplate, buildVariableContext } from '../utils/variables.js';

import { resolveModel } from './tenantDb.js';

const Call = resolveModel('Call');
const Escalation = resolveModel('Escalation');

export function fillTemplate(template, vars) {
  return String(template || '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? 'unknown');
}

// The call handed to request_human_escalation can be a snapshot taken before the
// transcript was written/updated. Re-read the transcript so the email's
// "last 4 lines" excerpt is never empty/stale.
export async function withFreshTranscript(call) {
  const base = typeof call?.toObject === 'function' ? call.toObject() : { ...(call || {}) };
  let transcript = Array.isArray(base.transcript) ? base.transcript : [];

  if (base._id) {
    try {
      const fresh = await Call.findById(base._id).select('transcript').lean();
      const dbLines = Array.isArray(fresh?.transcript) ? fresh.transcript : [];
      if (dbLines.length >= transcript.length) transcript = dbLines;
    } catch (err) {
      console.error('[notify] transcript refresh failed:', err.message);
    }
  }

  return { ...base, transcript };
}

// Escalation text: the agent's template with {{patient_name}} / {{procedure}} /
// {{test_name}} / {{reason}} plus every recorded answer ({{fever}}, {{pain}} …).
export function buildEscalationMessage({ call, patient, scenario, reason }) {
  const answersObj = Object.fromEntries(
    (call?.answers || []).map((a) => [a.key, a.normalized])
  );
  const ctx = buildVariableContext({ patient, call, scenario, answers: answersObj });
  return interpolateTemplate(
    scenario?.escalationTemplate || 'NOMI ALERT: {{patient_name}} needs follow-up ({{reason}}).',
    {
      ...ctx,
      ...answersObj,
      // legacy placeholders kept for older templates
      name: patient?.name || 'Patient',
      reason: reason || ctx.reason,
      // All current scenarios are next-day checks, so 24h is the safe default.
      hours: '24',
    }
  );
}

// ---------------------------------------------------------------------------
// Notification preferences (per agent)
// ---------------------------------------------------------------------------
const NOTIFY_MODES = ['urgent_only', 'issues_only', 'all_results'];

export function resolveNotifyPrefs(scenario) {
  const mode = NOTIFY_MODES.includes(scenario?.notifyMode) ? scenario.notifyMode : 'urgent_only';
  const ch = scenario?.notifyChannels || {};
  return {
    mode,
    channels: {
      email: ch.email !== false,
      slack: ch.slack !== false,
      sms: ch.sms !== false,
    },
  };
}

// Does this call warrant an alert? Red flags, an escalation/reschedule outcome,
// or an escalation already recorded on the call.
export function callHasEscalation(call = {}) {
  const flags = call.redFlags || [];
  const severities = flags.map((f) => String(f.severity || 'urgent'));
  return (
    flags.length > 0 ||
    severities.includes('urgent') ||
    severities.includes('reschedule') ||
    ['escalated', 'rescheduled', 'no_answer'].includes(call.outcome) ||
    call.nurseStatus === 'escalated'
  );
}

function statusFor(res) {
  if (!res.ok) return 'failed';
  return res.mock ? 'mock_sent' : 'sent';
}

export function formatSlackText({ call, patient, redFlags = [], reason, actionUrl }) {
  const answers =
    (call?.answers || []).map((a) => `${a.key}=${a.normalized}`).join(', ') || 'none';
  const flags = redFlags.map((f) => f.reason).join('; ') || reason || 'needs review';
  const caregiver = patient?.caregiverPhone ? ` · caregiver ${maskPhone(patient.caregiverPhone)}` : '';
  return [
    `:rotating_light: *Nomi Care alert* — ${patient?.name || 'Patient'} (${call?.scenarioKey || 'call'})`,
    `*Reason:* ${flags}`,
    `*Answers:* ${answers}`,
    `*Contact:* ${maskPhone(patient?.phone) || 'n/a'}${caregiver}`,
    actionUrl ? `*Nurse action page:* ${actionUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * @returns {Promise<Array<{channel, role, recipient, status, id, error, mock, ts}>>}
 */
export async function dispatchEscalationNotifications({
  call,
  patient,
  scenario,
  redFlags = [],
  reason = '',
  severity = 'urgent',
} = {}) {
  const callId = String(call._id);
  const actionUrl = buildActionUrl(callId);
  const prefs = resolveNotifyPrefs(scenario);

  // urgent_only / issues_only: a call with nothing wrong stays completely silent.
  const hasEscalation = callHasEscalation({ ...call, redFlags, outcome: call.outcome || 'escalated' });
  if (prefs.mode !== 'all_results' && !hasEscalation) {
    console.log(`[notify] suppressed by preferences (${prefs.mode}: nothing wrong on this call)`);
    return [];
  }

  // Per-agent channel switch: a disabled channel is dropped before dispatch.
  const allRoutes = resolveRouting(call.scenarioKey, call.answers, redFlags, patient || {});
  const routing = allRoutes.filter((r) => prefs.channels[r.channel] !== false);
  if (allRoutes.length && !routing.length) {
    console.log(
      `[notify] suppressed by preferences (${
        prefs.mode
      }: every matching channel is disabled — ${Object.entries(prefs.channels)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')})`
    );
  }

  const message = buildEscalationMessage({ call, patient, scenario, reason });
  // Emails carry a transcript excerpt — always use the latest transcript.
  const callForEmail = await withFreshTranscript(call);

  // Never double-notify a channel/recipient that already got this call's alert.
  const alreadyNotified = new Set(
    (call.notifications || []).map((n) => `${n.channel}:${n.recipient}`)
  );

  const results = [];

  for (const route of routing) {
    if (alreadyNotified.has(`${route.channel}:${route.recipient}`)) continue;

    let res;
    if (route.channel === 'sms') {
      const body = `${message}\nReview: ${actionUrl}`;
      const sms = await sendSms({ to: route.recipient, body });
      res = {
        ok: sms.ok,
        mock: Boolean(sms.mock),
        id: sms.smsSid || '',
        error: sms.error || '',
      };
    } else if (route.channel === 'email') {
      const mail = await sendNurseAlertEmail({
        call: callForEmail,
        patient,
        scenario,
        redFlags,
        routing,
        actionUrl,
        to: route.recipient,
        severity,
      });
      res = {
        ok: mail.ok,
        mock: Boolean(mail.mock),
        id: mail.id || '',
        error: mail.error || '',
      };
    } else {
      const slack = await sendSlackAlert({
        text: formatSlackText({ call, patient, redFlags, reason, actionUrl }),
      });
      res = {
        ok: slack.ok,
        mock: Boolean(slack.mock),
        id: slack.id || '',
        error: slack.error || '',
      };
    }

    results.push({
      channel: route.channel,
      role: route.role,
      recipient: route.recipient,
      status: statusFor(res),
      id: res.id || '',
      error: res.error || '',
      mock: Boolean(res.mock),
      ts: new Date(),
    });
    alreadyNotified.add(`${route.channel}:${route.recipient}`);
  }

  if (results.length) {
    // Atomic $push so we never clobber concurrent writes on the call document.
    await Call.findByIdAndUpdate(callId, {
      $push: { notifications: { $each: results } },
    }).catch((err) => console.error('[notify] failed to save notifications:', err.message));
  }

  // Escalation log — always written (even with zero routes) so downstream rules
  // know this call already went through escalation.
  await Escalation.create({
    callId: call._id,
    reason: reason || redFlags[0]?.reason || 'Care team follow-up requested',
    severity,
    notifiedTo: results.map((r) => ({
      role: r.role,
      channel: r.channel,
      phone: r.channel === 'sms' ? r.recipient : '',
      recipient: r.recipient,
      smsSid: r.channel === 'sms' ? r.id : '',
      status: r.status,
      mock: r.mock,
      ts: new Date(),
    })),
  });

  const topic = `call:${callId}`;
  for (const r of results) {
    emit(topic, {
      type: 'notification',
      channel: r.channel,
      role: r.role,
      recipient: r.recipient,
      status: r.status,
      mock: r.mock,
      id: r.id,
      error: r.error,
    });
  }

  // Keep the legacy single "escalation" event for the simulator card.
  const primary = results.find((r) => r.channel === 'sms') || results[0];
  if (primary) {
    emit(topic, {
      type: 'escalation',
      recipient: primary.recipient,
      status: primary.status,
      message,
      notifications: results.map((r) => ({
        channel: r.channel,
        role: r.role,
        recipient: r.recipient,
        status: r.status,
        mock: r.mock,
      })),
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// notifyMode "all_results": a call that finished with NO red flags still produces
// a short summary (email and/or Slack, per the agent's notifyChannels).
// ---------------------------------------------------------------------------
const SUMMARY_SLACK_CHANNEL = '#care-summaries';

export function formatCleanSlackText({ call, patient, scenario, actionUrl }) {
  const answers = (call?.answers || []).map((a) => `${a.key}=${a.normalized}`).join(', ') || 'none';
  const agent = scenario?.title || call?.scenarioKey || 'call';
  return [
    `:white_check_mark: *Nomi Care — call completed, no red flags* — ${
      patient?.name || 'Patient'
    } (${agent})`,
    `*Answers:* ${answers}`,
    `*Outcome:* ${call?.outcome || call?.status || 'completed'}`,
    actionUrl ? `*Call record:* ${actionUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function dispatchCleanSummaryNotifications({ call, patient, scenario } = {}) {
  if (!call) return [];
  const prefs = resolveNotifyPrefs(scenario);

  // Only agents configured for "all results" notify about clean calls.
  if (prefs.mode !== 'all_results') return [];
  // Anything with a red flag / escalation goes through the alert path instead.
  if (callHasEscalation(call)) return [];

  const callId = String(call._id);
  // Idempotent: end_call + finalizeCall can both reach here.
  if ((call.notifications || []).some((n) => n.role === 'call_summary')) return [];

  const actionUrl = buildActionUrl(callId);
  const callForEmail = await withFreshTranscript(call);
  const results = [];

  if (prefs.channels.email) {
    const mail = await sendCleanSummaryEmail({
      call: callForEmail,
      patient,
      scenario,
      actionUrl,
    });
    results.push({
      channel: 'email',
      role: 'call_summary',
      recipient: mail.recipient || '',
      status: statusFor({ ok: mail.ok, mock: mail.mock }),
      id: mail.id || '',
      error: mail.error || '',
      mock: Boolean(mail.mock),
      ts: new Date(),
    });
  }

  if (prefs.channels.slack) {
    const slack = await sendSlackAlert({
      text: formatCleanSlackText({ call, patient, scenario, actionUrl }),
    });
    results.push({
      channel: 'slack',
      role: 'call_summary',
      recipient: SUMMARY_SLACK_CHANNEL,
      status: statusFor({ ok: slack.ok, mock: slack.mock }),
      id: slack.id || '',
      error: slack.error || '',
      mock: Boolean(slack.mock),
      ts: new Date(),
    });
  }

  if (!results.length) {
    console.log(`[notify] suppressed by preferences (all_results: every channel is disabled)`);
    return [];
  }

  await Call.findByIdAndUpdate(callId, {
    $push: { notifications: { $each: results } },
  }).catch((err) => console.error('[notify] failed to save clean summary:', err.message));

  const topic = `call:${callId}`;
  for (const r of results) {
    emit(topic, {
      type: 'notification',
      channel: r.channel,
      role: r.role,
      recipient: r.recipient,
      status: r.status,
      mock: r.mock,
      id: r.id,
      error: r.error,
    });
  }

  return results;
}

