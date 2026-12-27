// Nomi Care — Nurse Action Page (signed magic link, no login)
const $ = (id) => document.getElementById(id);

const token = new URLSearchParams(location.search).get('token') || '';
const state = { data: null, busy: false, slots: [] };

const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );

const NURSE_PILL = {
  none: 'pill-muted',
  escalated: 'pill-danger',
  in_review: 'pill-warn',
  resolved: 'pill-ok',
  follow_up_scheduled: 'pill-info',
};

const NURSE_LABEL = {
  none: 'no review needed',
  escalated: 'escalated — needs review',
  in_review: 'in review',
  resolved: 'resolved',
  follow_up_scheduled: 'callback scheduled',
};

const ANSWER_LABELS = {
  fever: 'Fever',
  pain: 'Pain',
  swelling: 'Swelling',
  fasted: 'Ate / drank today',
  meds: 'Took pills today',
  steady: 'Steady on feet',
};

const pretty = (s) => String(s || '').replace(/_/g, ' ');

const initialsOf = (name = '') => {
  const parts = String(name || '')
    .replace(/[^A-Za-z\s.]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((p) => !/^(mr|mrs|ms|dr)\.?$/i.test(p));
  const letters = parts
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
  return letters || 'NC';
};
const dt = (ts) =>
  ts
    ? new Date(ts).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—';

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer = null;
function toast(msg) {
  const node = $('toast');
  node.textContent = msg;
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 3600);
}

function showError(message) {
  $('aLoading').classList.add('hidden');
  $('aContent').classList.add('hidden');
  $('aError').classList.remove('hidden');
  $('aErrorBody').innerHTML = `
    <div class="flag"><span>⚠ ${esc(message)}</span></div>
    <p class="hint">This review link is invalid or has expired. Ask the clinic to resend the alert email, or open the call from the Nomi Care dashboard.</p>`;
}

function answerTone(key, value) {
  if (!value || value === 'unknown') return 'pill-muted';
  const good = {
    fever: ['no'],
    pain: ['no'],
    swelling: ['no'],
    fasted: ['no'],
    meds: ['yes'],
    steady: ['yes'],
  };
  const bad = {
    fever: ['yes', 'moderate', 'severe'],
    pain: ['moderate', 'severe'],
    swelling: ['yes'],
    fasted: ['yes'],
    meds: ['no'],
    steady: ['no'],
  };
  const warn = { fever: ['mild'], pain: ['mild'] };
  if ((good[key] || []).includes(value)) return 'pill-ok';
  if ((bad[key] || []).includes(value)) return 'pill-danger';
  if ((warn[key] || []).includes(value)) return 'pill-warn';
  return 'pill-info';
}

// Which answer keys are implicated by a red flag ("Fever reported", "Not fasted", ...)
function flagKeys(data) {
  const keys = new Set();
  for (const f of data.redFlags || []) {
    const reason = String(f.reason || '').toLowerCase();
    for (const key of Object.keys(ANSWER_LABELS)) {
      if (reason.includes(key)) keys.add(key);
    }
  }
  return keys;
}

// ------------------------------ rendering ------------------------------
function render() {
  const d = state.data;
  $('aLoading').classList.add('hidden');
  $('aError').classList.add('hidden');
  $('aContent').classList.remove('hidden');

  const nursePill = $('aNursePill');
  nursePill.textContent = NURSE_LABEL[d.nurseStatus] || pretty(d.nurseStatus);
  nursePill.className = `pill ${NURSE_PILL[d.nurseStatus] || 'pill-muted'}`;

  $('aTitle').textContent = d.patientName;
  $('aAvatar').textContent = initialsOf(d.patientName);
  $('aSub').textContent = `${d.scenarioTitle} · ${d.reason || 'no reason given'} · ${dt(d.createdAt)}`;

  const statusPill = $('aStatusPill');
  statusPill.textContent = d.outcome
    ? `${pretty(d.status)} · ${pretty(d.outcome)}`
    : pretty(d.status);
  statusPill.className = `pill ${
    d.status === 'escalated' ? 'pill-danger' : d.status === 'completed' ? 'pill-ok' : 'pill-info'
  }`;

  $('aFacts').innerHTML = [
    ['Patient', `${esc(d.patientName)} · ${esc(d.patientPhone || 'no phone')}`],
    [
      'Caregiver',
      d.caregiverPhone
        ? `${esc(d.caregiverName || 'Caregiver')} · ${esc(d.caregiverPhone)}`
        : '—',
    ],
    ['Scenario', esc(d.scenarioKey)],
    ['Reason', esc(d.reason || '—')],
    ['Call window', `${esc(dt(d.startedAt))} → ${esc(dt(d.endedAt))}`],
    [
      'Escalation',
      d.escalation
        ? `${esc(pretty(d.escalation.severity))} · ${esc(d.escalation.reason)}`
        : '—',
    ],
    ['Link expires', esc(dt(d.tokenExpiresAt))],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join('');

  $('aSummary').innerHTML = `<span class="summary-label">Nomi summary</span><p>${esc(
    d.summary || '—'
  )}</p>`;

  renderAnswers();
  renderFlags();
  renderNotifications();
  renderBookings();
  renderTranscript();
  renderLog();
  renderActionBar();
}

function renderAnswers() {
  const d = state.data;
  if (!d.answers.length) {
    $('aAnswers').innerHTML = '<p class="hint">No answers were recorded on this call.</p>';
    return;
  }
  const flagged = flagKeys(d);
  $('aAnswers').innerHTML = d.answers
    .map((a) => {
      const isFlag = flagged.has(a.key);
      const conf = typeof a.confidence === 'number' ? a.confidence.toFixed(2) : '—';
      return `<div class="answer-row">
        <div>
          <span class="answer-key">${esc(ANSWER_LABELS[a.key] || a.key)}${
        isFlag ? ' <span class="pill pill-danger">red flag</span>' : ''
      }</span>
          <span class="answer-raw">“${esc(a.raw || '')}” · confidence ${conf}</span>
        </div>
        <span class="pill ${answerTone(a.key, a.normalized)}">${esc(a.normalized)}</span>
      </div>`;
    })
    .join('');
}

function renderFlags() {
  const d = state.data;
  if (!d.redFlags.length) {
    $('aFlags').innerHTML = '<div class="flag flag-ok">✓ No red flags recorded</div>';
    return;
  }
  $('aFlags').innerHTML = d.redFlags
    .map((f) => {
      const cls = f.severity === 'reschedule' ? 'flag flag-reschedule' : 'flag';
      return `<div class="${cls}"><span>⚠ ${esc(f.reason)}</span><span class="pill pill-danger">${esc(
        f.severity || 'urgent'
      )}</span></div>`;
    })
    .join('');
}


function renderNotifications() {
  const d = state.data;
  if (!d.notifications.length) {
    $('aNotifs').innerHTML = '<p class="hint">No notifications were sent for this call.</p>';
    return;
  }
  $('aNotifs').innerHTML = d.notifications
    .map((n) => {
      const tone =
        n.status === 'sent' ? 'pill-ok' : n.status === 'mock_sent' ? 'pill-warn' : 'pill-danger';
      const label =
        n.status === 'mock_sent' ? 'mock (not delivered)' : pretty(n.status || 'unknown');
      return `<div class="notif-row">
        <span class="pill pill-info">${esc(n.channel)}</span>
        <span class="notif-role">${esc(pretty(n.role || '—'))}</span>
        <span class="notif-recipient">${esc(n.recipient || '—')}</span>
        <span class="pill ${tone}">${esc(label)}</span>
        ${n.mock ? '<span class="pill pill-muted">MOCK</span>' : ''}
        <span class="notif-ts">${esc(dt(n.ts))}</span>
      </div>`;
    })
    .join('');
}

function bookingRow(label, b) {
  if (!b) return '';
  // Mock bookings are never real Cal.com events — no clickable link, clear label.
  const link = b.mock
    ? '<span class="booking-mock-note">Mock booking (Cal.com not connected / API error)</span>'
    : b.link
      ? `<a class="booking-link" href="${esc(b.link)}" target="_blank" rel="noreferrer">${esc(b.link)}</a>`
      : '—';
  const hint = b.mock ? String(b.warning || b.error || '').trim() : '';
  return `<div class="booking-row">
    <div><span class="notif-role">${esc(label)}</span>
      <span class="pill ${b.mock ? 'pill-warn' : 'pill-ok'}">${
    b.mock ? 'MOCK booking' : 'confirmed'
  }</span></div>
    <div class="booking-slot">${esc(b.slotIso)}</div>
    <div class="hint">${esc(b.eventType || '')} · id ${esc(b.id || '—')} · ${link}</div>
    ${hint ? `<div class="hint booking-error-hint">${esc(hint.slice(0, 240))}</div>` : ''}
  </div>`;
}

function renderBookings() {
  const d = state.data;
  const rows = [];
  if (d.booking) rows.push(bookingRow('Patient reschedule', d.booking));
  if (d.followUpBooking) rows.push(bookingRow('Nurse callback', d.followUpBooking));
  $('aBookings').innerHTML = rows.length
    ? rows.join('')
    : '<p class="hint">No Cal.com booking for this call.</p>';
}

function renderTranscript() {
  const d = state.data;
  if (!d.transcript.length) {
    $('aTranscript').innerHTML = '<p class="hint">No transcript.</p>';
    return;
  }
  $('aTranscript').innerHTML = d.transcript
    .map(
      (t) => `<div class="transcript-line">
        <span class="transcript-who ${t.speaker === 'nomi' ? 'is-nomi' : ''}">${
        t.speaker === 'nomi' ? 'Nomi' : 'Patient'
      }</span>
        <span>${esc(t.text)}</span>
        <span class="transcript-ts">${esc(dt(t.ts))}</span>
      </div>`
    )
    .join('');
}

function renderLog() {
  const d = state.data;
  if (!d.actions.length) {
    $('aLogCard').classList.add('hidden');
    return;
  }
  $('aLogCard').classList.remove('hidden');
  $('aLog').innerHTML = d.actions
    .map(
      (a) => `<div class="audit-line"><span class="audit-type">${esc(a.type)}</span> · by ${esc(
        a.by || 'nurse'
      )} · ${esc(dt(a.ts))}${a.note ? `<br/>${esc(a.note)}` : ''}</div>`
    )
    .join('');
}

// ------------------------------ actions ------------------------------
function renderActionBar() {
  const d = state.data;
  const resolved = d.nurseStatus === 'resolved';
  const acknowledged = d.nurseStatus === 'in_review' || d.nurseStatus === 'follow_up_scheduled';

  $('btnAck').disabled = state.busy || resolved || acknowledged;
  $('btnAck').textContent = acknowledged ? 'Acknowledged ✓' : 'Acknowledge';
  $('btnCallback').disabled = state.busy || resolved;
  $('btnResolve').disabled = state.busy || resolved;
  $('btnResolve').textContent = resolved ? 'Resolved ✓' : 'Mark resolved';
}

function showActionMsg(text, tone = 'ok') {
  const node = $('aActionMsg');
  node.textContent = text;
  node.className = `action-msg ${tone === 'ok' ? 'action-msg-ok' : 'action-msg-err'}`;
  node.classList.remove('hidden');
}

async function refresh(message) {
  state.data = await api(`/api/action/${token}`);
  render();
  if (message) showActionMsg(message);
}

async function doAcknowledge() {
  if (state.busy) return;
  state.busy = true;
  renderActionBar();
  try {
    const res = await api(`/api/action/${token}/acknowledge`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.busy = false;
    await refresh(res.message || 'Acknowledged.');
    toast('Call marked in review');
  } catch (err) {
    state.busy = false;
    renderActionBar();
    showActionMsg(err.message, 'err');
  }
}

async function openSlotPicker() {
  try {
    const data = await api(`/api/action/${token}/slots`);
    state.slots = data.slots || [];
    $('aSlotList').innerHTML = state.slots
      .map(
        (s) => `<button class="slot-btn" type="button" data-slot="${esc(s.slotIso)}">
          <span class="slot-label">${esc(s.label)}</span>
          <span class="slot-meta">${esc(s.slotIso)}${s.mock ? ' · MOCK' : ''}</span>
        </button>`
      )
      .join('');
    $('aSlotPicker').classList.remove('hidden');
    $('aResolveBox').classList.add('hidden');
  } catch (err) {
    showActionMsg(err.message, 'err');
  }
}

async function bookSlot(slotIso) {
  if (state.busy) return;
  state.busy = true;
  renderActionBar();
  try {
    const res = await api(`/api/action/${token}/schedule-callback`, {
      method: 'POST',
      body: JSON.stringify({ slotIso }),
    });
    state.busy = false;
    $('aSlotPicker').classList.add('hidden');
    await refresh(
      `Callback scheduled for ${res.booking?.slotIso || slotIso}${
        res.booking?.mock ? ' (mock booking)' : ''
      }.`
    );
    toast('Callback scheduled');
  } catch (err) {
    state.busy = false;
    renderActionBar();
    showActionMsg(err.message, 'err');
  }
}

async function doResolve() {
  if (state.busy) return;
  state.busy = true;
  renderActionBar();
  try {
    const note = $('aNote').value.trim();
    const res = await api(`/api/action/${token}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    state.busy = false;
    $('aResolveBox').classList.add('hidden');
    $('aNote').value = '';
    await refresh(res.message || 'Marked as resolved.');
    toast('Call marked resolved');
  } catch (err) {
    state.busy = false;
    renderActionBar();
    showActionMsg(err.message, 'err');
  }
}

function wire() {
  $('btnAck').addEventListener('click', doAcknowledge);
  $('btnCallback').addEventListener('click', openSlotPicker);
  $('btnResolve').addEventListener('click', () => {
    $('aResolveBox').classList.remove('hidden');
    $('aSlotPicker').classList.add('hidden');
    $('aNote').focus();
  });
  $('btnSlotCancel').addEventListener('click', () => $('aSlotPicker').classList.add('hidden'));
  $('aSlotList').addEventListener('click', (e) => {
    const btn = e.target.closest('.slot-btn');
    if (btn) bookSlot(btn.dataset.slot);
  });
  $('btnResolveCancel').addEventListener('click', () => $('aResolveBox').classList.add('hidden'));
  $('btnResolveConfirm').addEventListener('click', doResolve);
}

async function init() {
  wire();
  if (!token) {
    showError('This link is missing its token.');
    return;
  }
  try {
    state.data = await api(`/api/action/${token}`);
    render();
  } catch (err) {
    showError(err.message);
  }
}

init();
