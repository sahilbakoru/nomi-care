// Fans an escalation out to every channel/role chosen by the routing matrix and
// records exactly what was sent (real or mock) on the Call + Escalation docs.
import { Call } from '../models/Call.js';
import { Escalation } from '../models/Escalation.js';
import { emit } from './eventBus.js';
import { sendSms } from './sms.js';
import { sendSlackAlert } from './slack.js';
import { sendNurseAlertEmail, maskPhone } from './email.js';
import { resolveRouting } from './routing.js';
import { buildActionUrl } from './magicLink.js';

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

export function buildEscalationMessage({ call, patient, scenario, reason }) {
  const answersObj = Object.fromEntries(
    (call?.answers || []).map((a) => [a.key, a.normalized])
  );
  return fillTemplate(
    scenario?.escalationTemplate || 'NOMI ALERT: {{name}} needs follow-up ({{reason}}).',
    {
      ...answersObj,
      name: patient?.name || 'Patient',
      reason,
      // All current scenarios are next-day checks, so 24h is the safe default.
      hours: '24',
    }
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
  const routing = resolveRouting(call.scenarioKey, call.answers, redFlags, patient || {});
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
