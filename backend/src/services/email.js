// Nurse alert email. Uses Resend when RESEND_API_KEY is set, otherwise logs a
// MOCK line so the whole workflow is demoable with zero API keys.
import { config } from '../config.js';

const SCENARIO_SHORT = {
  post_surgery: 'post-op',
  clinic_prep: 'clinic prep',
  caregiver_checkin: 'caregiver',
};

const SCENARIO_TITLE = {
  post_surgery: 'Post-Surgery Red-Flag Caller',
  clinic_prep: 'Clinic Prep Checker',
  caregiver_checkin: 'Caregiver Check-In',
};

export function maskPhone(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return raw;
  if (digits.length >= 8) {
    // "+919800000021" -> "+91 98****21"
    return `+${digits.slice(0, 2)} ${digits.slice(2, 4)}****${digits.slice(-2)}`;
  }
  if (digits.length >= 4) {
    return `${digits.slice(0, 1)}${'*'.repeat(Math.max(1, digits.length - 3))}${digits.slice(-2)}`;
  }
  return '*'.repeat(digits.length);
}

export function maskEmail(email) {
  const raw = String(email || '').trim();
  const [user, domain] = raw.split('@');
  if (!user || !domain) return raw;
  const head = user.slice(0, 2);
  return `${head}${'*'.repeat(Math.max(1, user.length - 2))}@${domain}`;
}

function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

function severityPrefix(severity) {
  if (severity === 'reschedule') return '[RESCHEDULE]';
  if (severity === 'info') return '[DIGEST]';
  return '[URGENT]';
}

function formatTime(date) {
  if (!date) return '—';
  try {
    return new Date(date).toLocaleString('en-IN', {
      timeZone: config.calcom.timezone,
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(date).toISOString();
  }
}

function callDurationMinutes(call) {
  if (!call?.startedAt) return null;
  const end = call.endedAt ? new Date(call.endedAt) : new Date();
  const mins = (end.getTime() - new Date(call.startedAt).getTime()) / 60000;
  if (!Number.isFinite(mins) || mins < 0) return null;
  return Math.max(1, Math.round(mins));
}

// Human label for the agent: built-in title, else the clinic agent's own title.
export function agentLabel(call, scenario) {
  return (
    SCENARIO_TITLE[call?.scenarioKey] || scenario?.title || call?.scenarioKey || 'care'
  );
}

export function buildEmailSubject({ patient, call, redFlags = [], severity, scenario } = {}) {
  const prefix = severityPrefix(severity || redFlags[0]?.severity || 'urgent');
  const short = SCENARIO_SHORT[call?.scenarioKey] || scenario?.title || call?.scenarioKey || 'care';
  const who = patient?.name || 'Patient';
  const why = redFlags[0]?.reason || call?.outcome || 'needs review';
  return `${prefix} Nomi ${short} alert — ${who} (${why})`;
}

function escalatedToSummary(routing = []) {
  if (!routing.length) return 'No routing targets (patient opted out or no matching rule)';
  return routing
    .map((r) => {
      const target = r.channel === 'sms' ? maskPhone(r.recipient) : r.recipient || r.channel;
      return `${r.role} via ${r.channel} (${target})`;
    })
    .join(', ');
}

function transcriptExcerpt(call, lines = 4) {
  return (call?.transcript || []).slice(-lines).map((t) => ({
    speaker: t.speaker === 'nomi' ? 'Nomi' : 'Patient',
    text: t.text,
  }));
}

function plainText({
  call,
  patient,
  scenario,
  redFlags,
  routing,
  actionUrl,
  bookingLink,
  bookingNote = '',
  duration,
  excerpt,
}) {
  const answers = call?.answers || [];
  const lines = [];
  lines.push('NOMI CARE — CARE TEAM ALERT');
  lines.push('');
  lines.push(`Patient: ${patient?.name || 'Unknown'} (${maskPhone(patient?.phone)})`);
  lines.push(`Procedure / reason: ${call?.reason || scenario?.description || '—'}`);
  lines.push(
    `Call time: ${formatTime(call?.startedAt || call?.createdAt)}${
      duration ? ` (duration ${duration} min)` : ''
    }`
  );
  lines.push(`Scenario: ${agentLabel(call, scenario)}`);
  lines.push(`Escalated to: ${escalatedToSummary(routing)}`);
  lines.push(
    `Care team status: call=${call?.outcome || call?.status || '—'} · nurse=${
      call?.nurseStatus || 'none'
    }`
  );
  lines.push('');
  lines.push('STRUCTURED ANSWERS');
  if (answers.length) {
    for (const a of answers) {
      lines.push(
        `  - ${a.key}: ${a.normalized}  (raw: "${a.raw || ''}", confidence ${Number(
          a.confidence ?? 0
        ).toFixed(2)})`
      );
    }
  } else {
    lines.push('  (no answers recorded)');
  }
  lines.push('');
  lines.push('RED FLAGS');
  if (redFlags.length) {
    for (const f of redFlags) lines.push(`  - [${f.severity || 'urgent'}] ${f.reason}`);
  } else {
    lines.push('  (none)');
  }
  lines.push('');
  lines.push('TRANSCRIPT EXCERPT (last 4 lines)');
  if (excerpt.length) {
    for (const t of excerpt) lines.push(`  ${t.speaker}: ${t.text}`);
  } else {
    lines.push('  (no transcript)');
  }
  lines.push('');
  lines.push('ACTIONS');
  lines.push(`  Open call record: ${String(config.baseUrl).replace(/\/+$/, '')}/`);
  if (actionUrl) {
    lines.push(`  Schedule callback: ${actionUrl}`);
    lines.push(`  Mark resolved: ${actionUrl}`);
  }
  if (bookingLink) lines.push(`  Cal.com booking: ${bookingLink}`);
  else if (bookingNote) lines.push(`  Cal.com booking: ${bookingNote}`);
  lines.push('');
  lines.push('This is an automated message from Nomi Care. Replies are not monitored.');
  return lines.join('\n');
}

const td = (content, extra = '') =>
  `<td style="padding:6px 10px;border-bottom:1px solid #e5e7eb;${extra}">${content}</td>`;
const th = (label) =>
  `<th style="text-align:left;padding:6px 10px;background:#f9fafb;border-bottom:1px solid #e5e7eb;font-size:11.5px;text-transform:uppercase;color:#6b7280;">${label}</th>`;
const sectionTitle = (label) =>
  `<h3 style="font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:#6b7280;margin:22px 0 8px;">${label}</h3>`;

export function buildEmailContent({
  call,
  patient,
  scenario,
  redFlags = [],
  routing = [],
  actionUrl = '',
  severity,
}) {
  const subject = buildEmailSubject({ patient, call, redFlags, severity, scenario });
  const answers = call?.answers || [];
  const excerpt = transcriptExcerpt(call);
  const duration = callDurationMinutes(call);
  const base = String(config.baseUrl).replace(/\/+$/, '');
  const callLink = `${base}/`;

  // Mock bookings have no real Cal.com event — never present a fake URL as a link.
  const booking = call?.booking || null;
  const bookingLink = booking && !booking.mock ? booking.link || '' : '';
  const bookingNote = booking?.mock
    ? `Mock booking (Cal.com not connected / API error)${
        booking.warning ? ` — ${booking.warning}` : ''
      }`
    : '';

  const text = plainText({
    call,
    patient,
    scenario,
    redFlags,
    routing,
    actionUrl,
    bookingLink,
    bookingNote,
    duration,
    excerpt,
  });

  const answerRows = answers.length
    ? answers
        .map(
          (a) =>
            `<tr>${td(esc(a.key), 'font-weight:600;text-transform:capitalize;')}${td(
              esc(a.normalized)
            )}${td(`&ldquo;${esc(a.raw || '')}&rdquo;`, 'color:#6b7280;')}${td(
              Number(a.confidence ?? 0).toFixed(2),
              'color:#6b7280;'
            )}</tr>`
        )
        .join('')
    : '<tr><td colspan="4" style="padding:6px 10px;color:#6b7280;">No answers recorded.</td></tr>';

  const flagRows = redFlags.length
    ? redFlags
        .map(
          (f) =>
            `<li style="margin:4px 0;"><strong style="color:#b91c1c;">${esc(
              String(f.severity || 'urgent').toUpperCase()
            )}</strong> — ${esc(f.reason)}</li>`
        )
        .join('')
    : '<li style="margin:4px 0;color:#166534;">No red flags.</li>';

  const excerptHtml = excerpt.length
    ? excerpt
        .map(
          (t) =>
            `<div style="margin:3px 0;"><strong style="color:${
              t.speaker === 'Nomi' ? '#7b5cfa' : '#1b1f3b'
            };">${esc(t.speaker)}:</strong> ${esc(t.text)}</div>`
        )
        .join('')
    : '<div style="color:#6b7280;">No transcript.</div>';

  const link = (href, label) =>
    `<a href="${esc(href)}" style="color:#5b3fd6;text-decoration:underline;">${esc(label)}</a>`;

  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:20px;background:#f7f6fb;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1b1f3b;">
  <div style="max-width:660px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
    <div style="padding:16px 20px;background:#ede9fe;border-bottom:1px solid #e5e7eb;">
      <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5b3fd6;font-weight:700;">Nomi Care · Care team alert</div>
      <div style="font-size:19px;font-weight:700;margin-top:4px;">${esc(subject)}</div>
    </div>
    <div style="padding:18px 20px;">
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;">
        <tr><td style="padding:4px 0;width:150px;color:#6b7280;">Patient</td><td style="padding:4px 0;font-weight:600;">${esc(
          patient?.name || 'Unknown'
        )} · ${esc(maskPhone(patient?.phone))}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Procedure / reason</td><td style="padding:4px 0;">${esc(
          call?.reason || scenario?.description || '—'
        )}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Call time</td><td style="padding:4px 0;">${esc(
          formatTime(call?.startedAt || call?.createdAt)
        )}${duration ? ` · ${duration} min` : ''}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Scenario</td><td style="padding:4px 0;">${esc(
          agentLabel(call, scenario)
        )}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Escalated to</td><td style="padding:4px 0;">${esc(
          escalatedToSummary(routing)
        )}</td></tr>
      </table>
      ${sectionTitle('Structured answers')}
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr>${th('Key')}${th('Normalized')}${th('Patient said')}${th('Conf.')}</tr></thead>
        <tbody>${answerRows}</tbody>
      </table>
      ${sectionTitle('Red flags')}
      <ul style="margin:0;padding-left:18px;font-size:13.5px;">${flagRows}</ul>
      ${sectionTitle('Transcript excerpt')}
      <div style="font-size:13px;background:#faf9ff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">${excerptHtml}</div>
      ${sectionTitle('Actions')}
      <div style="font-size:13.5px;line-height:1.9;">
        ${link(callLink, 'Open call record')}<br/>
        ${actionUrl ? `${link(actionUrl, 'Schedule callback')}<br/>${link(actionUrl, 'Mark resolved')}<br/>` : ''}
        ${bookingLink ? `${link(bookingLink, 'Cal.com booking')}<br/>` : ''}
        ${!bookingLink && bookingNote ? `<span style="color:#92400e;">${esc(bookingNote)}</span><br/>` : ''}
      </div>
      <p style="font-size:12px;color:#6b7280;margin-top:20px;">This is an automated message from Nomi Care. Replies to this email are not monitored — use the Nurse Action Page links above.</p>
    </div>
  </div>
</body></html>`;

  return { subject, html, text };
}


export async function sendNurseAlertEmail({
  call,
  patient,
  scenario,
  redFlags = [],
  routing = [],
  actionUrl = '',
  to = '',
  severity,
} = {}) {
  const recipient = to || patient?.assignedNurseEmail || config.notify.nurseEmail;
  const effectiveSeverity =
    severity || redFlags[0]?.severity || (call?.outcome === 'rescheduled' ? 'reschedule' : 'urgent');
  const { subject, html, text } = buildEmailContent({
    call,
    patient,
    scenario,
    redFlags,
    routing,
    actionUrl,
    severity: effectiveSeverity,
  });

  if (!config.notify.resendApiKey) {
    console.log(
      `\n[EMAIL MOCK] to=${recipient} subject=${subject}\n${text
        .split('\n')
        .slice(0, 16)
        .join('\n')}\n`
    );
    return {
      ok: true,
      mock: true,
      id: `MOCK_EMAIL_${Date.now()}`,
      channel: 'email',
      recipient,
      subject,
    };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.notify.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.notify.emailFrom,
        to: [recipient],
        subject,
        html,
        text,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = data?.message || `Resend error ${res.status}`;
      console.error('[email] send failed:', error);
      return { ok: false, mock: false, error, channel: 'email', recipient, subject };
    }

    console.log(`[EMAIL SENT] to=${recipient} id=${data.id || 'unknown'} subject=${subject}`);
    return {
      ok: true,
      mock: false,
      id: data.id || `EMAIL_${Date.now()}`,
      channel: 'email',
      recipient,
      subject,
    };
  } catch (err) {
    console.error('[email] error:', err.message);
    return { ok: false, mock: false, error: err.message, channel: 'email', recipient, subject };
  }
}

// ---------------------------------------------------------------------------
// Clean-result summary (notifyMode "all_results" only): a call that finished
// with NO red flags still gets a short structured email.
// ---------------------------------------------------------------------------
export function buildCleanSummaryContent({ call, patient, scenario, actionUrl = '' } = {}) {
  const answers = call?.answers || [];
  const who = patient?.name || 'Patient';
  const agent = agentLabel(call, scenario);
  const subject = `[OK] Nomi ${agent} — ${who}: call completed, no red flags`;
  const excerpt = transcriptExcerpt(call);
  const duration = callDurationMinutes(call);

  const lines = [];
  lines.push('NOMI CARE — CALL COMPLETED (NO RED FLAGS)');
  lines.push('');
  lines.push(`Patient: ${who} (${maskPhone(patient?.phone)})`);
  lines.push(`Agent: ${agent}`);
  lines.push(`Procedure / reason: ${call?.reason || scenario?.description || '—'}`);
  lines.push(
    `Call time: ${formatTime(call?.startedAt || call?.createdAt)}${
      duration ? ` (duration ${duration} min)` : ''
    }`
  );
  lines.push(`Outcome: ${call?.outcome || call?.status || 'completed'}`);
  lines.push('');
  lines.push('STRUCTURED ANSWERS');
  if (answers.length) {
    for (const a of answers) lines.push(`  - ${a.key}: ${a.normalized}  (raw: "${a.raw || ''}")`);
  } else {
    lines.push('  (no answers recorded)');
  }
  lines.push('');
  lines.push('RED FLAGS: none');
  lines.push('');
  lines.push('TRANSCRIPT EXCERPT (last 4 lines)');
  if (excerpt.length) for (const t of excerpt) lines.push(`  ${t.speaker}: ${t.text}`);
  else lines.push('  (no transcript)');
  lines.push('');
  lines.push(`Open call record: ${String(config.baseUrl).replace(/\/+$/, '')}/`);
  if (actionUrl) lines.push(`Call record + actions: ${actionUrl}`);
  lines.push('');
  lines.push('Automated summary from Nomi Care — sent because this agent notifies on all results.');

  const excerptHtml = excerpt.length
    ? excerpt
        .map(
          (t) =>
            `<div style="margin:3px 0;"><strong style="color:${
              t.speaker === 'Nomi' ? '#7b5cfa' : '#1b1f3b'
            };">${esc(t.speaker)}:</strong> ${esc(t.text)}</div>`
        )
        .join('')
    : '<div style="color:#6b7280;">No transcript.</div>';

  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:20px;background:#f7f6fb;font-family:Inter,'Segoe UI',Arial,sans-serif;color:#1b1f3b;">
  <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;">
    <div style="padding:16px 20px;background:#ecfdf5;border-bottom:1px solid #e5e7eb;">
      <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#047857;font-weight:700;">Nomi Care · Call summary</div>
      <div style="font-size:18px;font-weight:700;margin-top:4px;">${esc(subject)}</div>
    </div>
    <div style="padding:18px 20px;">
      <table style="width:100%;border-collapse:collapse;font-size:13.5px;">
        <tr><td style="padding:4px 0;width:150px;color:#6b7280;">Patient</td><td style="padding:4px 0;font-weight:600;">${esc(who)} · ${esc(maskPhone(patient?.phone))}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Agent</td><td style="padding:4px 0;">${esc(agent)}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Procedure / reason</td><td style="padding:4px 0;">${esc(call?.reason || scenario?.description || '—')}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Call time</td><td style="padding:4px 0;">${esc(formatTime(call?.startedAt || call?.createdAt))}${duration ? ` · ${duration} min` : ''}</td></tr>
        <tr><td style="padding:4px 0;color:#6b7280;">Outcome</td><td style="padding:4px 0;">${esc(call?.outcome || call?.status || 'completed')}</td></tr>
      </table>
      ${sectionTitle('Structured answers')}
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr>${th('Key')}${th('Normalized')}${th('Patient said')}</tr></thead>
        <tbody>${
          answers.length
            ? answers
                .map(
                  (a) =>
                    `<tr>${td(esc(a.key), 'font-weight:600;text-transform:capitalize;')}${td(
                      esc(a.normalized)
                    )}${td(`&ldquo;${esc(a.raw || '')}&rdquo;`, 'color:#6b7280;')}</tr>`
                )
                .join('')
            : '<tr><td colspan="3" style="padding:6px 10px;color:#6b7280;">No answers recorded.</td></tr>'
        }</tbody>
      </table>
      ${sectionTitle('Red flags')}
      <div style="color:#166534;font-size:13.5px;">None — no escalation was needed.</div>
      ${sectionTitle('Transcript excerpt')}
      <div style="font-size:13px;background:#faf9ff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;">${excerptHtml}</div>
      <p style="font-size:12px;color:#6b7280;margin-top:18px;">Automated summary from Nomi Care — sent because this agent notifies on all results.</p>
    </div>
  </div>
</body></html>`;

  return { subject, html, text: lines.join('\n') };
}


export async function sendCleanSummaryEmail({ call, patient, scenario, to = '', actionUrl = '' } = {}) {
  const recipient = to || patient?.assignedNurseEmail || config.notify.nurseEmail;
  const { subject, html, text } = buildCleanSummaryContent({ call, patient, scenario, actionUrl });

  if (!config.notify.resendApiKey) {
    console.log(
      `\n[EMAIL MOCK] to=${recipient} subject=${subject}\n${text
        .split('\n')
        .slice(0, 14)
        .join('\n')}\n`
    );
    return {
      ok: true,
      mock: true,
      id: `MOCK_EMAIL_${Date.now()}`,
      channel: 'email',
      recipient,
      subject,
    };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.notify.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: config.notify.emailFrom, to: [recipient], subject, html, text }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = data?.message || `Resend error ${res.status}`;
      console.error('[email] clean summary failed:', error);
      return { ok: false, mock: false, error, channel: 'email', recipient, subject };
    }
    console.log(`[EMAIL SENT] to=${recipient} id=${data.id || 'unknown'} subject=${subject}`);
    return {
      ok: true,
      mock: false,
      id: data.id || `EMAIL_${Date.now()}`,
      channel: 'email',
      recipient,
      subject,
    };
  } catch (err) {
    console.error('[email] clean summary error:', err.message);
    return { ok: false, mock: false, error: err.message, channel: 'email', recipient, subject };
  }
}

