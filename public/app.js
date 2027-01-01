// Nomi Care — clinical dashboard front-end (vanilla JS, ES modules, no build step)

const $ = (id) => document.getElementById(id);

const state = {
  health: null,
  scenarios: [],
  tab: 'home',
  search: '',
  // simulator
  callId: null,
  scenarioKey: 'post_surgery',
  status: null,
  outcome: '',
  nurseStatus: 'none',
  transcript: [],
  answers: {}, // key -> { raw, normalized, confidence }
  redFlags: [],
  tools: [],
  escalation: null,
  notifications: [],
  booking: null,
  followUpBooking: null,
  actionUrl: '',
  summary: '',
  done: false,
  sending: false,
  callStream: null,
  callStartedAt: null,
  timerId: null,
  // voice mode + latency telemetry
  voiceMode: false,
  voiceReady: false, // speechSynthesis available
  sttReady: false, // SpeechRecognition available
  speaking: false,
  listening: false,
  recognition: null,
  speakSeq: 0,
  lastNomiReply: '',
  lastLatencies: [],
  twilioConfigured: false,
  // batch
  batchId: null,
  batch: null,
  batchStream: null,
  // history
  history: [],
  historyFilter: 'all',
  historyLoaded: false,
  // cross-call patient memory (Live Simulator badge)
  callMemory: { used: false, priorCallCount: 0, summary: '' },
  patientMemory: null,
  // returning-patient cue shown on the command-center landing
  preCallMemory: null,
  // Home overview + workflow builder
  home: { calls: [], batches: [], agents: [] },
  wf: { docs: [], currentId: null, zoom: 1, tx: 0, ty: 0 },
  // Phase A — clinic platform layer
  agents: { templates: [], agents: [], loaded: false },
  editingAgentId: null,
  webhookSecret: 'nomi-demo-secret',
  activeVariables: {},
  // Bring Your Own Database (Settings → Data storage)
  storage: {
    mode: 'default',
    hasUri: false,
    uriMasked: '',
    lastTestStatus: '',
    lastTestError: '',
    lastTestedAt: null,
    activeConnection: 'default',
    fallbackActive: false,
    // true once the clinic flips the radio (so a late fetch can't revert it)
    storageTouched: false,
  },
};

const ANSWER_LABELS = {
  fever: 'Fever',
  pain: 'Pain',
  swelling: 'Swelling',
  fasted: 'Ate / drank today',
  meds: 'Took pills today',
  steady: 'Steady on feet',
};

const SIM_DEFAULTS = {
  post_surgery: {
    name: 'Rakesh Kumar',
    phone: '+919800000001',
    caregiver: '+919800000002',
    reason: 'hernia surgery yesterday',
    procedure: 'hernia repair',
    testName: '',
  },
  clinic_prep: {
    name: 'Anita Rao',
    phone: '+919800000004',
    caregiver: '',
    reason: 'blood test tomorrow 9am',
    procedure: '',
    testName: 'blood test',
  },
  caregiver_checkin: {
    name: 'Mr. Sharma',
    phone: '+919800000005',
    caregiver: '+919800000006',
    reason: 'lives alone daily check',
    procedure: '',
    testName: '',
  },
};

const NOTIFY_MODE_LABEL = {
  urgent_only: 'Urgent only',
  issues_only: 'Issues only',
  all_results: 'All results',
};

// Quick-start demo cards (fill the form + start a call).
const PRESETS = {
  rakesh: {
    scenarioKey: 'post_surgery',
    name: 'Rakesh Kumar',
    phone: '+919800000001',
    caregiver: '+919800000002',
    reason: 'hernia surgery yesterday',
    procedure: 'hernia repair',
    testName: '',
  },
  meera: {
    scenarioKey: 'post_surgery',
    name: 'Meera Nair',
    phone: '+919800000003',
    caregiver: '',
    reason: 'knee replacement 2 days ago',
    procedure: 'knee replacement',
    testName: '',
  },
  anita: {
    scenarioKey: 'clinic_prep',
    name: 'Anita Rao',
    phone: '+919800000004',
    caregiver: '',
    reason: 'blood test tomorrow 9am',
    procedure: '',
    testName: 'blood test',
  },
  sharma: {
    scenarioKey: 'caregiver_checkin',
    name: 'Mr. Sharma',
    phone: '+919800000005',
    caregiver: '+919800000006',
    reason: 'lives alone daily check',
    procedure: '',
    testName: '',
  },
};

const NURSE_PILL = {
  none: 'pill-muted',
  escalated: 'pill-danger',
  in_review: 'pill-warn',
  resolved: 'pill-ok',
  follow_up_scheduled: 'pill-info',
};

const STATUS_PILL = {
  queued: 'pill-muted',
  ringing: 'pill-info',
  in_progress: 'pill-info',
  calling: 'pill-info',
  completed: 'pill-ok',
  escalated: 'pill-danger',
  failed: 'pill-danger',
  no_answer: 'pill-warn',
  skipped_no_consent: 'pill-warn',
  skipped_unverified: 'pill-warn',
  idle: 'pill-muted',
  running: 'pill-info',
  paused: 'pill-warn',
  done: 'pill-ok',
  stopped: 'pill-muted',
};

const CHANNEL_ICON = { sms: '💬', email: '✉️', slack: '#', booking: '🗓️' };

const TOOL_ICON = {
  record_answer: '✎',
  evaluate_red_flags: '⚑',
  request_human_escalation: '🚨',
  end_call: '⏹',
  get_reschedule_slots: '🗓️',
  book_reschedule: '✓',
  schedule_callback: '☎',
};

// ------------------------------ helpers ------------------------------
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );

const prettyStatus = (s) => String(s || '').replace(/_/g, ' ');

const timeOf = (ts) =>
  new Date(ts || Date.now()).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

const dateTimeOf = (ts) => {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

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
  return letters || '?';
};

const maskPhone = (phone = '') => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length >= 8) return `+${digits.slice(0, 2)} ${digits.slice(2, 4)}****${digits.slice(-2)}`;
  return `****${digits.slice(-2)}`;
};

function debounce(fn, ms = 220) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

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

// Bottom-right toast stack (auto-dismiss, max 4 visible).
function toast(message, type = 'info') {
  const stack = $('toastStack');
  const text = String(message ?? '').trim();
  if (!stack || !text) return;
  const icons = { ok: '✓', danger: '!', warn: '⚠', info: 'i' };
  const el = document.createElement('div');
  el.className = `toast-item toast-${type}`;
  el.innerHTML = `<span class="ti-icon">${esc(icons[type] || 'i')}</span><span>${esc(text)}</span>`;
  stack.appendChild(el);
  while (stack.children.length > 4) stack.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 240);
  }, 3800);
}

const twilioConnected = () => Boolean(state.health?.twilioConfigured || state.twilioConfigured);
const scenarioByKey = (key) => state.scenarios.find((s) => s.key === key) || null;
const scenarioLabel = (key) => scenarioByKey(key)?.title || key;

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

function channelBadge(channel) {
  const ch = String(channel || 'sms').toLowerCase();
  const cls =
    ch === 'email'
      ? 'chan-email'
      : ch === 'slack'
        ? 'chan-slack'
        : ch === 'booking'
          ? 'chan-booking'
          : 'chan-sms';
  return `<span class="chan-badge ${cls}">${esc(CHANNEL_ICON[ch] || '•')} ${esc(ch)}</span>`;
}

// ------------------------------ shell / navigation ------------------------------
const PAGE_META = {
  home: { title: 'Home', crumb: 'Workspace / Home' },
  simulator: { title: 'Live Simulator', crumb: 'Workspace / Live Simulator' },
  batch: { title: "Today's Care List", crumb: 'Workspace / Campaign Queue' },
  history: { title: 'Call History', crumb: 'Workspace / Call History' },
  agents: { title: 'Calling Agents', crumb: 'Workspace / Calling Agents' },
  workflow: { title: 'Workflow', crumb: 'Workspace / Workflow' },
  settings: { title: 'Settings', crumb: 'Workspace / Settings' },
};

function closeSidebar() {
  $('app').classList.remove('sidebar-open');
}

function switchTab(tab) {
  if (!PAGE_META[tab]) return;
  state.tab = tab;
  if (window.location.hash !== `#${tab}`) {
    window.history.replaceState(null, '', `#${tab}`);
  }
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('is-active', p.id === `tab-${tab}`));
  $('pageTitle').textContent = PAGE_META[tab].title;
  $('pageCrumb').textContent = PAGE_META[tab].crumb;
  closeSidebar();
  if (tab === 'home') loadHome();
  if (tab === 'history') loadHistory();
  if (tab === 'agents') loadAgents();
  if (tab === 'workflow') wfOpenList();
  if (tab === 'batch') loadWebhookLogs();
  if (tab === 'settings') loadStorage({ syncRadios: true });
}

function wireShell() {
  $('nav').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    switchTab(btn.dataset.tab);
  });

  $('navAudit').addEventListener('click', () => {
    state.historyFilter = 'escalated';
    setHistoryFilterPills();
    switchTab('history');
    renderHistory();
  });

  $('btnMenu').addEventListener('click', () => $('app').classList.add('sidebar-open'));
  $('sidebarScrim').addEventListener('click', closeSidebar);

  // Global search filters the history list and the batch queue.
  const onSearch = debounce((value) => {
    state.search = value;
    if ($('globalSearch').value !== value) $('globalSearch').value = value;
    if ($('historySearch').value !== value) $('historySearch').value = value;
    renderHistory();
    renderBatch();
  }, 180);

  $('globalSearch').addEventListener('input', (e) => onSearch(e.target.value));
  $('historySearch').addEventListener('input', (e) => onSearch(e.target.value));
}

async function loadHealth() {
  try {
    state.health = await api('/health');
  } catch {
    state.health = { twilioConfigured: false };
  }

  const pill = $('modePill');
  const topPill = $('twilioPillTop');
  if (twilioConnected()) {
    pill.textContent = 'Twilio Connected';
    pill.className = 'pill pill-info';
    if (topPill) {
      topPill.textContent = 'Twilio Connected';
      topPill.className = 'pill pill-info';
    }
  } else {
    pill.textContent = 'Simulator Ready';
    pill.className = 'pill pill-ok';
    if (topPill) {
      topPill.textContent = 'Simulator Ready';
      topPill.className = 'pill pill-ok';
    }
  }

  const hint = $('twilioHint');
  if (hint) {
    hint.textContent = twilioConnected()
      ? 'Twilio is connected: real calls and real SMS are available.'
      : 'Twilio is not configured yet — calls run in the chat simulator and escalation SMS are mocked (logged + stored). Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and a real TWILIO_PHONE_NUMBER to .env to dial real phones.';
  }
  if ($('btnRealBatch')) {
    $('btnRealBatch').title = twilioConnected() ? '' : 'Twilio not configured — use the simulator';
  }
  const updated = $('sideUpdated');
  if (updated) updated.textContent = timeOf(Date.now());
}

async function loadScenarios() {
  try {
    state.scenarios = await api('/api/scenarios');
  } catch {
    state.scenarios = [];
  }

  const select = $('simScenario');
  if (state.scenarios.length) {
    select.innerHTML = state.scenarios
      .map(
        (s) =>
          `<option value="${esc(s.key)}">${esc(s.title)}${s.isTemplate ? '' : ' (Custom)'}</option>`
      )
      .join('');
    select.value = state.scenarioKey;
  }

  // Batch "default scenario" dropdown lists the same agents (custom ones included).
  const sheetSelect = $('sheetScenario');
  if (sheetSelect && state.scenarios.length) {
    sheetSelect.innerHTML = state.scenarios
      .map(
        (s) =>
          `<option value="${esc(s.key)}">${esc(s.title)}${s.isTemplate ? '' : ' (Custom)'}</option>`
      )
      .join('');
    if ([...sheetSelect.options].some((o) => o.value === 'post_surgery')) {
      sheetSelect.value = 'post_surgery';
    }
  }

  // Skeleton preset cards → real quick-start cards.
  $('presetSkeletons').classList.add('hidden');
  $('presetGrid').classList.remove('hidden');
  renderAnswers();
}

function applySetup({ scenarioKey, name, phone, caregiver, reason, procedure, testName } = {}) {
  const select = $('simScenario');
  if (scenarioKey) {
    state.scenarioKey = scenarioKey;
    if ([...select.options].some((o) => o.value === scenarioKey)) select.value = scenarioKey;
  }
  if (name !== undefined) $('simName').value = name;
  if (phone !== undefined && $('simPhone')) $('simPhone').value = phone;
  if (caregiver !== undefined) $('simCaregiver').value = caregiver;
  if (reason !== undefined) $('simReason').value = reason;
  if (procedure !== undefined && $('simProcedure')) $('simProcedure').value = procedure;
  if (testName !== undefined && $('simTestName')) $('simTestName').value = testName;
  renderAnswers();
  // Returning-patient cue for whoever is about to be called.
  lookupPreCallMemory($('simPhone')?.value.trim());
}

// ------------------------------ command center (landing ↔ live) ------------------------------
function showLiveWorkspace() {
  $('simEmpty').classList.add('hidden');
  $('simView').classList.remove('hidden');
}

function showLanding() {
  $('simView').classList.add('hidden');
  $('simEmpty').classList.remove('hidden');
  dockVoiceBar();
  lookupPreCallMemory($('simPhone')?.value.trim());
}

// "Back to start" in the live hero: close the call view and go back to the
// command center (the transcript stays in Call History).
function backToLanding() {
  resetSimState();
  showLanding();
}

// ------------------------------ returning-patient cue ------------------------------
function normalizeCallMemory(data) {
  if (!data || data.ok === false) {
    return { found: false, priorCount: 0, lastOutcome: '', lastSummary: '', name: '' };
  }
  const p = data.patient || {};
  const mem = data.memory || {};
  const priorCount = Math.max(
    Number(mem.totalCalls || p.totalCalls || 0),
    Number(mem.priorCallCount || 0),
    (data.recentCalls || []).length
  );
  return {
    found: Boolean(data.found !== false && (data.patient || priorCount)),
    priorCount,
    lastOutcome: p.lastOutcome || '',
    lastSummary: p.lastCallSummary || '',
    name: p.name || '',
  };
}

let preCallSeq = 0;

// Looks the phone up before/at call start so the landing and the live header can
// say "Returning patient · N prior calls" (or "First call for this patient").
async function lookupPreCallMemory(phone) {
  const seq = ++preCallSeq;
  const normalized = String(phone || '').trim();
  if (!normalized) {
    state.preCallMemory = null;
    renderPreCallMemory();
    return null;
  }
  try {
    const data = await api(`/api/patients/by-phone/${encodeURIComponent(normalized)}`);
    if (seq !== preCallSeq) return state.preCallMemory;
    state.preCallMemory = normalizeCallMemory(data);
  } catch {
    if (seq !== preCallSeq) return state.preCallMemory;
    state.preCallMemory = null;
  }
  renderPreCallMemory();
  return state.preCallMemory;
}

function renderPreCallMemory() {
  const node = $('preCallMemory');
  if (!node) return;
  const m = state.preCallMemory;
  if (!m) {
    node.innerHTML = '';
    return;
  }
  if (m.priorCount > 0) {
    node.innerHTML = `<span class="memory-flag memory-returning"><span class="memory-dot"></span>Returning patient · ${esc(
      m.priorCount
    )} prior call${m.priorCount === 1 ? '' : 's'}</span>${
      m.lastOutcome
        ? `<span class="pill ${memoryTone(m.lastOutcome)}">Last: ${esc(prettyStatus(m.lastOutcome))}</span>`
        : ''
    }${
      m.lastSummary ? `<span class="memory-cue-text">${esc(m.lastSummary.slice(0, 110))}</span>` : ''
    }`;
    return;
  }
  const who = $('simName')?.value.trim() || m.name || 'this patient';
  node.innerHTML = `<span class="memory-flag memory-first">First call for ${esc(who)}</span>`;
}

function renderLiveMemoryPill() {
  const pill = $('liveMemoryPill');
  if (!pill) return;
  const mem = state.callMemory || {};
  const pre = state.preCallMemory || {};
  // Prefer the memory-window count returned by the call API so the pill matches
  // the "Patient memory" card next to it; fall back to the pre-call lookup.
  const count = Number(mem.priorCallCount || 0) || Number(pre.priorCount || 0);
  if (count > 0) {
    pill.textContent = `Returning patient · ${count} prior call${count === 1 ? '' : 's'}`;
    pill.className = 'pill pill-info';
    return;
  }
  if (state.callId) {
    pill.textContent = 'First call for this patient';
    pill.className = 'pill pill-muted';
    return;
  }
  pill.className = 'pill pill-muted hidden';
}

// ------------------------------ prompt bar (rule-based intents) ------------------------------
const PROMPT_SCENARIO_RULES = [
  {
    scenarioKey: 'clinic_prep',
    re: /\b(clinic\s*prep|fasting|fasted|blood\s*test|test\s*tomorrow|reschedul\w*)\b/i,
  },
  {
    scenarioKey: 'caregiver_checkin',
    re: /\b(caregiver|meds?|pills?|medicines?|steady|unsteady|dizz\w*|lives?\s*alone)\b/i,
  },
  {
    scenarioKey: 'post_surgery',
    re: /\b(post[-\s]?surgery|post[-\s]?op|surgery|operation|fever|wound|swelling|pain|recovery)\b/i,
  },
];

// Keyword-only resolver (no LLM): "fever check for Rakesh" → post_surgery + Rakesh.
// Returns something applySetup() understands, or null when nothing matches.
function resolvePromptIntent(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const lower = text.toLowerCase();

  const rule = PROMPT_SCENARIO_RULES.find((r) => r.re.test(text));
  const known = Object.entries(PRESETS).find(([, p]) =>
    p.name
      .toLowerCase()
      .replace(/^mr\.?\s+/, '')
      .split(/\s+/)
      .some((part) => part.length >= 4 && lower.includes(part))
  );

  const scenarioKey = rule?.scenarioKey || (known ? known[1].scenarioKey : '');
  if (!scenarioKey) return null;

  const defaults = SIM_DEFAULTS[scenarioKey] || {};
  const namedPreset = known && known[1].scenarioKey === scenarioKey ? known[1] : null;
  const forMatch = text.match(/\bfor\s+([A-Za-z][A-Za-z. ]{1,30})/i);
  const explicitName = forMatch
    ? forMatch[1].replace(/\b(call|check|please|now|today)\b/gi, '').trim()
    : '';

  const name = namedPreset?.name || explicitName || defaults.name || 'Patient';

  return {
    scenarioKey,
    name: name.slice(0, 60),
    phone: namedPreset?.phone || defaults.phone || '+919800000001',
    reason: defaults.reason || '',
    procedure: defaults.procedure || '',
    testName: defaults.testName || '',
    caregiver: namedPreset?.caregiver || (explicitName ? '' : defaults.caregiver || ''),
  };
}

async function submitPrompt(e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  const input = $('promptInput');
  const raw = (input?.value || '').trim();
  if (!raw) {
    toast('Type a request — e.g. "fever check for Rakesh", or pick a card above', 'warn');
    return;
  }
  const intent = resolvePromptIntent(raw);
  if (!intent) {
    toast(
      `Couldn't match “${raw}”. Try “post-surgery fever check for Rakesh”, “clinic prep for Anita” or “caregiver check for Mr. Sharma”.`,
      'warn'
    );
    return;
  }
  if (input) input.value = '';
  applySetup(intent);
  toast(`Starting ${scenarioLabel(intent.scenarioKey)} for ${intent.name}`, 'info');
  await startCall();
}

async function importCsvFromPrompt(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const ok = await importBatch({ csvText: text, name: file.name.replace(/\.csv$/i, '') });
    if (ok !== false) switchTab('batch'); // land on Today's List with the new batch
  } catch (err) {
    toast(err.message, 'danger');
  }
}

function wirePromptBar() {
  $('promptForm')?.addEventListener('submit', submitPrompt);
  $('btnPromptAttach')?.addEventListener('click', () => $('promptCsv')?.click());
  $('promptCsv')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    await importCsvFromPrompt(file);
    e.target.value = '';
  });
}

function wirePresets() {
  $('presetGrid').addEventListener('click', (e) => {
    const card = e.target.closest('[data-preset]');
    if (!card) return;
    const preset = PRESETS[card.dataset.preset];
    if (!preset) return;
    applySetup(preset);
    startCall();
  });
}

// ------------------------------ simulator ------------------------------
function wireSimulator() {
  $('btnStartCall').addEventListener('click', startCall);
  $('btnHeroNewCall').addEventListener('click', startCall);
  $('cfNewCall').addEventListener('click', startCall);
  $('btnEndCall').addEventListener('click', endCall);
  if ($('btnBackToLanding')) $('btnBackToLanding').addEventListener('click', backToLanding);
  if ($('btnMemoryDemo')) $('btnMemoryDemo').addEventListener('click', runMemoryDemo);
  $('cfAudit').addEventListener('click', () => {
    if (state.callId) openCallModal(state.callId);
  });

  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    sendTurn();
  });

  $('simScenario').addEventListener('change', () => {
    const key = $('simScenario').value;
    const preset = SIM_DEFAULTS[key];
    if (preset) applySetup({ ...preset, scenarioKey: key });
    state.scenarioKey = key;
    renderAnswers();
  });

  // Editing the phone (manually or via "for <name>" in the prompt bar) refreshes
  // the returning-patient cue.
  if ($('simPhone')) {
    $('simPhone').addEventListener('change', () => lookupPreCallMemory($('simPhone').value.trim()));
  }
}

// The single #voiceBar node is docked into the visible host (setup card or live hero).
function dockVoiceBar() {
  const bar = $('voiceBar');
  if (!bar) return;
  const host = state.callId ? $('voiceHostLive') : $('voiceHostEmpty');
  if (host && bar.parentElement !== host) host.appendChild(bar);
}

function updateHeroTags() {
  const meta = state.heroMeta || {};
  const name = meta.name || $('simName').value.trim() || 'Patient';
  $('liveName').textContent = name;
  $('liveAvatar').textContent = initialsOf(name);
  $('liveScenarioTag').textContent = scenarioLabel(meta.scenarioKey || state.scenarioKey);
  $('liveReasonTag').textContent = meta.reason || $('simReason').value.trim() || 'General check-in';
  const cg = meta.caregiverPhone || $('simCaregiver').value.trim();
  $('liveCaregiverTag').textContent = cg ? `caregiver ${maskPhone(cg)}` : 'no caregiver on file';

  // {{variable}} context chips (procedure / test_name) for this call.
  const vars = state.activeVariables || {};
  const proc = String(vars.procedure || '').trim();
  const test = String(vars.test_name || '').trim();
  const procTag = $('liveProcTag');
  if (procTag) {
    procTag.textContent = `procedure: ${proc}`;
    procTag.classList.toggle('hidden', !proc);
  }
  const testTag = $('liveTestTag');
  if (testTag) {
    testTag.textContent = `test: ${test}`;
    testTag.classList.toggle('hidden', !test);
  }

  // Notification preference pill for the active agent.
  const notifyPill = $('liveNotifyPill');
  if (notifyPill) {
    const sc = scenarioByKey(meta.scenarioKey || state.scenarioKey);
    if (sc) {
      const mode = sc.notifyMode || 'urgent_only';
      notifyPill.textContent = `Notify: ${NOTIFY_MODE_LABEL[mode] || mode}`;
      notifyPill.className = `pill ${mode === 'all_results' ? 'pill-info' : 'pill-muted'}`;
    } else {
      notifyPill.className = 'pill pill-muted hidden';
    }
  }
}

function startTimer() {
  stopTimer();
  state.callStartedAt = Date.now();
  $('callTimer').textContent = '00:00';
  state.timerId = setInterval(() => {
    if (!state.callStartedAt) return;
    const secs = Math.max(0, Math.floor((Date.now() - state.callStartedAt) / 1000));
    $('callTimer').textContent = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(
      secs % 60
    ).padStart(2, '0')}`;
  }, 1000);
}

function stopTimer() {
  if (state.timerId) clearInterval(state.timerId);
  state.timerId = null;
}

function resetSimState() {
  if (state.callStream) {
    state.callStream.close();
    state.callStream = null;
  }
  stopTimer();
  stopSpeaking({ silent: true });
  abortRecognition();
  state.callId = null;
  state.transcript = [];
  state.answers = {};
  state.redFlags = [];
  state.tools = [];
  state.escalation = null;
  state.notifications = [];
  state.actionUrl = '';
  state.summary = '';
  state.outcome = '';
  state.nurseStatus = 'none';
  state.booking = null;
  state.followUpBooking = null;
  state.heroMeta = null;
  state.done = false;
  state.sending = false;
  state.lastNomiReply = '';
  state.lastLatencies = [];
  state.callStartedAt = null;
  state.callMemory = { used: false, priorCallCount: 0, summary: '' };
  state.patientMemory = null;
  state.activeVariables = {};
  $('summaryBar').innerHTML = '';
  $('chatLog').innerHTML = '';
  $('chatInput').value = '';
  $('callTimer').textContent = '00:00';
  renderLatency();
  renderVoiceControls();
  renderMemory();
  dockVoiceBar();
}

async function startCall() {
  const btn = $('btnStartCall');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    resetSimState();
    const scenarioKey = $('simScenario').value;
    const patientName = $('simName').value.trim() || 'Rakesh Kumar';
    const variables = {
      procedure: ($('simProcedure')?.value || '').trim(),
      test_name: ($('simTestName')?.value || '').trim(),
    };
    const payload = {
      name: patientName,
      phone: ($('simPhone')?.value || '').trim() || '+919800000001',
      caregiverPhone: $('simCaregiver').value.trim(),
      scenarioKey,
      reason: $('simReason').value.trim(),
      language: 'en-IN',
      variables,
    };

    const data = await api('/api/simulator/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    state.callId = data.callId;
    state.scenarioKey = scenarioKey;
    state.status = data.call?.status || 'in_progress';
    state.activeVariables = variables;
    state.heroMeta = {
      name: patientName,
      scenarioKey,
      reason: payload.reason,
      caregiverPhone: payload.caregiverPhone,
    };

    // Cross-call memory: does Nomi already know this patient?
    state.callMemory = {
      used: Boolean(data.memory?.used ?? data.call?.memoryUsed),
      priorCallCount: Number(data.memory?.priorCallCount ?? data.call?.patientPriorCallCount ?? 0),
      summary: data.memory?.summary || data.call?.memorySummaryLoaded || '',
    };
    state.patientMemory = data.patient || null;

    // Landing (hero / quick-start / prompt dock) → rich live workspace.
    showLiveWorkspace();

    startTimer();
    dockVoiceBar();
    updateHeroTags();
    subscribeCallStream(data.callId);
    pushBubble('nomi', data.nomiReply);
    state.lastNomiReply = data.nomiReply || '';
    renderSim();
    loadActionLink();
    toast(
      state.callMemory.used
        ? `Returning patient — ${state.callMemory.priorCallCount} prior call${
            state.callMemory.priorCallCount === 1 ? '' : 's'
          } loaded from memory`
        : 'New call started',
      state.callMemory.used ? 'info' : 'ok'
    );

    if (state.voiceMode) {
      // Voice Mode: speak the greeting, then start listening automatically.
      speak(state.lastNomiReply, {
        onEnd: () => {
          if (!state.done) listenOnce();
        },
      });
    } else {
      $('chatInput').focus();
    }
  } catch (err) {
    toast(err.message, 'danger');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function subscribeCallStream(callId) {
  if (state.callStream) state.callStream.close();
  const es = new EventSource(`/api/calls/${callId}/events`);
  es.onmessage = (evt) => {
    let data = null;
    try {
      data = JSON.parse(evt.data);
    } catch {
      return;
    }
    handleCallEvent(data);
  };
  state.callStream = es;
}

function handleCallEvent(ev) {
  if (!ev || !ev.type || !state.callId) return;

  if (ev.type === 'transcript') {
    pushBubble(ev.speaker, ev.text, ev.ts);
    return;
  }

  if (ev.type === 'tool') {
    state.tools.push({ name: ev.name, args: ev.args || {}, result: ev.result || {} });
    state.tools = state.tools.slice(-14);
    renderTools();
    return;
  }

  if (ev.type === 'answer') {
    state.answers[ev.key] = {
      raw: ev.raw,
      normalized: ev.normalized,
      confidence: ev.confidence,
    };
    renderAnswers();
    return;
  }

  if (ev.type === 'red_flag') {
    if (!state.redFlags.some((f) => f.reason === ev.reason)) {
      state.redFlags.push({ reason: ev.reason, severity: ev.severity, key: ev.key });
      toast(`Red flag detected — ${ev.reason}`, 'danger');
    }
    renderFlags();
    return;
  }

  if (ev.type === 'escalation') {
    state.escalation = { recipient: ev.recipient, status: ev.status, message: ev.message };
    renderEscalation();
    return;
  }

  if (ev.type === 'notification') {
    const key = `${ev.channel}:${ev.role}:${ev.recipient}`;
    if (!state.notifications.some((n) => `${n.channel}:${n.role}:${n.recipient}` === key)) {
      state.notifications.push({
        channel: ev.channel,
        role: ev.role,
        recipient: ev.recipient,
        status: ev.status,
        mock: Boolean(ev.mock),
        id: ev.id || '',
        error: ev.error || '',
      });
      const chan = String(ev.channel || 'alert').toUpperCase();
      toast(`${chan} ${ev.mock ? 'mock ' : ''}sent → ${prettyStatus(ev.role || 'care team')}`, ev.mock ? 'warn' : 'ok');
    }
    renderNotifications();
    return;
  }

  if (ev.type === 'interrupted') {
    // Barge-in reported by the voice bridge (ConversationRelay / harness).
    pushBubble('note', 'Patient interrupted (barge-in)');
    return;
  }

  if (ev.type === 'end') {
    state.status = ev.status;
    state.outcome = ev.outcome || state.outcome;
    state.summary = ev.summary || state.summary;
    state.done = true;
    stopTimer();
    abortRecognition();
    renderSim();
    loadActionLink();
    refreshCallExtras();
    toast(`Call ${prettyStatus(ev.status)}`, ev.status === 'escalated' ? 'warn' : 'ok');
  }
}

// Signed magic link to the Nurse Action Page for the active call.
async function loadActionLink() {
  if (!state.callId || state.actionUrl) return;
  const callId = state.callId;
  try {
    const data = await api(`/api/calls/${callId}/action-link`);
    if (state.callId !== callId) return; // new call started meanwhile
    state.actionUrl = data.url || '';
    renderNotifications();
    renderCallFooter();
  } catch {
    /* non-fatal: the link is also available in Call History */
  }
}

// Pull the persisted call record once a call finishes (outcome, bookings, nurse
// status, magic link) — read-only GET, no extra backend surface needed.
async function refreshCallExtras() {
  const callId = state.callId;
  if (!callId) return;
  try {
    const call = await api(`/api/calls/${callId}`);
    if (state.callId !== callId) return;
    state.outcome = call.outcome || state.outcome;
    state.nurseStatus = call.nurseStatus || state.nurseStatus;
    state.summary = call.summary || state.summary;
    if (call.actionUrl) state.actionUrl = call.actionUrl;
    const hadBooking = Boolean(state.booking || state.followUpBooking);
    state.booking = call.booking || state.booking;
    state.followUpBooking = call.followUpBooking || state.followUpBooking;
    if (!hadBooking && (state.booking || state.followUpBooking)) {
      const b = state.booking || state.followUpBooking;
      toast(b?.mock ? 'Booking created (mock)' : 'Booking confirmed', 'ok');
    }
    // Memory badge: what was injected at call start + what is stored for next time.
    state.callMemory = {
      used: Boolean(call.memoryUsed),
      priorCallCount: Number(call.patientPriorCallCount || 0),
      summary: call.memorySummaryLoaded || state.callMemory.summary,
    };
    if (call.patient) state.patientMemory = call.patient;
    renderMemory();
    renderNotifications();
    renderHero();
    renderCallFooter();
  } catch {
    /* non-fatal */
  }
}

// Deduped bubble append: the same line can arrive from both SSE and the turn response.
function pushBubble(speaker, text, ts, meta = null) {
  const clean = String(text ?? '').trim();
  if (!clean) return;
  const when = ts ? new Date(ts) : new Date();
  const last = state.transcript[state.transcript.length - 1];
  if (
    last &&
    last.speaker === speaker &&
    last.text === clean &&
    Math.abs(when.getTime() - new Date(last.ts).getTime()) < 8000
  ) {
    // Same line arrived twice (SSE + turn response): keep the extra metadata.
    if (meta && typeof meta.latencyMs === 'number' && last.latencyMs == null) {
      last.latencyMs = meta.latencyMs;
      renderTranscript();
    }
    return;
  }
  state.transcript.push({
    speaker,
    text: clean,
    ts: when.toISOString(),
    ...(meta && typeof meta.latencyMs === 'number' ? { latencyMs: meta.latencyMs } : {}),
  });
  renderTranscript();
}

function setComposerEnabled(enabled) {
  $('chatInput').disabled = !enabled;
  $('sendBtn').disabled = !enabled;
  $('chatInput').placeholder = enabled
    ? state.voiceMode
      ? 'Text fallback: type what the patient says…'
      : 'Type what the patient says (English / Hindi / Hinglish)…'
    : 'Call ended — press Start New Call to run another.';
}

// Text-mode submit (chat form).
async function sendTurn() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await submitPatientTurn(text, { source: 'text' });
}

// ------------------------------ memory demo (2 calls) ------------------------------
// Scripted demo: call 1 creates history for +919800000001, call 2 dials the same
// number so Nomi starts with "Returning patient" context.
const MEMORY_DEMO_CALLS = [
  {
    scenarioKey: 'post_surgery',
    name: 'Rakesh Kumar',
    caregiver: '+919800000002',
    reason: 'hernia surgery yesterday',
  },
  {
    scenarioKey: 'post_surgery',
    name: 'Rakesh Kumar',
    caregiver: '+919800000002',
    reason: '24h follow-up recheck',
  },
];

// Mild fever + clean pain/swelling → one red flag, call escalates.
const MEMORY_DEMO_TURNS = [
  'Haan bolo, thoda thoda fever tha raat ko',
  'Pain toh normal hai, swelling nahi hai',
];

let memoryDemoRunning = false;

async function runMemoryDemo() {
  if (memoryDemoRunning) return;
  if (state.callId && !state.done) {
    toast('Finish or end the current call first', 'warn');
    return;
  }

  const btn = $('btnMemoryDemo');
  memoryDemoRunning = true;
  if (btn) btn.disabled = true;

  try {
    // ---- call 1: first call for +919800000001 --------------------------------
    applySetup(MEMORY_DEMO_CALLS[0]);
    await startCall();
    if (!state.callId) throw new Error('could not start call 1');
    toast('Memory demo · call 1 of 2 — first call', 'info');

    for (const line of MEMORY_DEMO_TURNS) {
      if (!state.callId || state.done) break;
      await submitPatientTurn(line, { source: 'demo' });
    }

    // The model usually closes the call itself; make sure it does, so the patient
    // snapshot is written before call 2 starts.
    if (state.callId && !state.done) {
      await submitPatientTurn('Please end the call now.', { source: 'control' });
    }

    // ---- call 2: same number → returning patient -----------------------------
    applySetup(MEMORY_DEMO_CALLS[1]);
    await startCall();
    if (state.callId) {
      toast(
        state.callMemory.used
          ? `Memory demo · call 2 — returning patient (${state.callMemory.priorCallCount} prior)`
          : 'Memory demo · call 2 — no prior memory found',
        state.callMemory.used ? 'ok' : 'warn'
      );
    }
    renderMemory();
  } catch (err) {
    toast(`Memory demo failed: ${err.message}`, 'danger');
  } finally {
    memoryDemoRunning = false;
    if (btn) btn.disabled = false;
  }
}

// Closes the live call through the same endpoint a patient turn uses: the model
// sees "please end the call" and calls end_call (outcome stopped).
async function endCall() {
  if (!state.callId || state.done || state.sending) return;
  stopSpeaking({ silent: true });
  abortRecognition();
  const callId = state.callId;
  await submitPatientTurn('Please end the call now.', { source: 'control' });
  if (state.callId === callId && !state.done) {
    toast('Nomi kept the line open — reply, or start a new call.', 'warn');
  }
}

// Shared by Text Mode (typed) and Voice Mode (SpeechRecognition transcript).
async function submitPatientTurn(text, { source = 'text' } = {}) {
  const clean = String(text ?? '').trim();
  if (!clean || !state.callId || state.done || state.sending) return;

  // Pin the call: if the user starts a new call while this turn is in flight,
  // the late response must not touch the new call's UI state.
  const callId = state.callId;

  state.sending = true;
  setComposerEnabled(false);
  if (state.voiceMode) setVoiceStatus('Thinking…');
  renderVoiceControls();
  renderHero();

  const startedAt = performance.now();

  try {
    const data = await api(`/api/simulator/${callId}/turn`, {
      method: 'POST',
      body: JSON.stringify({ text: clean }),
    });

    if (state.callId !== callId) return; // stale response from a previous call

    const latencyMs = Math.round(performance.now() - startedAt);
    recordLatency(latencyMs);

    // In Voice Mode the round-trip time is painted on Nomi's bubble too.
    pushBubble(
      'nomi',
      data.nomiReply,
      undefined,
      source === 'voice' ? { latencyMs } : undefined
    );
    state.lastNomiReply = data.nomiReply || '';
    state.status = data.status;
    state.done = Boolean(data.done);
    state.summary = data.summary || '';
    if (data.outcome) state.outcome = data.outcome;

    if (Array.isArray(data.answers)) {
      state.answers = {};
      for (const a of data.answers) {
        state.answers[a.key] = { raw: a.raw, normalized: a.normalized, confidence: a.confidence };
      }
    }
    if (Array.isArray(data.redFlags)) {
      state.redFlags = data.redFlags.map((f) => ({
        reason: f.reason,
        severity: f.severity,
        key: f.key,
      }));
    }
    renderSim();
    if (state.done) refreshCallExtras();

    if (state.voiceMode && state.lastNomiReply) {
      // Speak the reply, then listen again unless the call has ended.
      speak(state.lastNomiReply, {
        onEnd: () => {
          if (state.done) {
            setVoiceStatus('Call ended');
            renderVoiceControls();
          } else {
            listenOnce();
          }
        },
      });
    } else if (state.done) {
      setVoiceStatus('Call ended');
    }
  } catch (err) {
    if (state.callId === callId) {
      toast(err.message, 'danger');
      setVoiceStatus(state.voiceMode ? 'Reply failed — click Listen to retry' : 'Idle');
    }
  } finally {
    if (state.callId === callId) {
      state.sending = false;
      setComposerEnabled(!state.done);
      renderVoiceControls();
      renderHero();
      if (!state.voiceMode && !state.done) $('chatInput').focus();
    }
  }
}

function renderTranscript() {
  const log = $('chatLog');
  if (!log) return;
  log.innerHTML = state.transcript
    .map((m) => {
      if (m.speaker === 'note') {
        return `<div class="bubble bubble-note">${esc(m.text)}</div>`;
      }
      const isNomi = m.speaker === 'nomi';
      const latency =
        isNomi && typeof m.latencyMs === 'number'
          ? `<span class="bubble-latency" title="round-trip latency">${(m.latencyMs / 1000).toFixed(1)}s</span>`
          : '';
      return `<div class="bubble bubble-${isNomi ? 'nomi' : 'patient'}">${esc(
        m.text
      )}${latency}<span class="bubble-meta">${isNomi ? 'Nomi' : 'Patient'} · ${timeOf(m.ts)}</span></div>`;
    })
    .join('');
  log.scrollTop = log.scrollHeight;
}




// ------------------------------ voice mode (browser TTS + STT) ------------------------------
function setVoiceStatus(text) {
  const pill = $('voiceStatePill');
  if (!pill) return;
  const label = text || 'Idle';
  pill.textContent = label;
  const t = label.toLowerCase();
  pill.className = `pill ${
    t.includes('speaking')
      ? 'pill-accent'
      : t.includes('listening')
        ? 'pill-live'
        : t.includes('thinking')
          ? 'pill-warn'
          : 'pill-muted'
  }`;

  const footer = $('voiceFooterState');
  if (footer) {
    footer.textContent = !state.voiceMode
      ? ''
      : state.speaking
        ? 'Nomi is speaking… (Esc interrupts)'
        : state.listening
          ? 'Listening… speak now'
          : '';
  }

  renderWaveform();
  renderLiveStatus();
}

function setVoiceHint(text) {
  const node = $('voiceHint');
  if (node) node.textContent = text || '';
}

// Voices are filtered by the selected language; falls back to every voice.
function refreshVoices() {
  const synth = window.speechSynthesis;
  const select = $('voiceName');
  if (!synth || !select) return;

  const all = synth.getVoices() || [];
  state.voices = all;

  const lang = ($('voiceLang').value || 'en-IN').toLowerCase();
  const prefix = lang.split('-')[0];

  let list = all.filter((v) => String(v.lang || '').toLowerCase().startsWith(lang));
  if (!list.length) list = all.filter((v) => String(v.lang || '').toLowerCase().startsWith(prefix));
  if (!list.length) list = all; // nothing matches -> show every installed voice

  const previous = select.value;
  select.innerHTML = list.length
    ? list
        .map((v) => `<option value="${esc(v.name)}">${esc(v.name)} · ${esc(v.lang)}</option>`)
        .join('')
    : '<option value="">Default system voice</option>';

  if (previous && list.some((v) => v.name === previous)) select.value = previous;
  else select.selectedIndex = 0;
}

function initVoice() {
  const synth = window.speechSynthesis;
  state.voiceReady = Boolean(synth && typeof window.SpeechSynthesisUtterance === 'function');
  state.sttReady = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  const pill = $('voiceSupportPill');
  if (state.voiceReady) {
    pill.textContent = 'Browser Voice: Ready';
    pill.className = 'pill pill-ok';
  } else {
    pill.textContent = 'Browser Voice: Not supported';
    pill.className = 'pill pill-warn';
  }

  if (state.voiceReady) {
    refreshVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') synth.onvoiceschanged = refreshVoices;
    setTimeout(refreshVoices, 500); // Chrome populates voices asynchronously
  } else {
    document.querySelectorAll('#modeToggle .seg-btn').forEach((b) => {
      if (b.dataset.mode === 'voice') {
        b.disabled = true;
        b.title = 'This browser does not support speech synthesis';
      }
    });
  }

  setVoiceHint(
    state.voiceReady && state.sttReady
      ? 'Voice Mode speaks Nomi’s replies and listens for your answer (Chrome or Edge recommended).'
      : state.voiceReady
        ? 'Speech output works; speech input is not supported here — type patient replies.'
        : 'This browser has no speech support — Text Mode stays active.'
  );

  setMode('text');
  setVoiceStatus('Idle');
}

function wireVoice() {
  $('modeToggle').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || btn.disabled) return;
    setMode(btn.dataset.mode);
  });

  $('voiceLang').addEventListener('change', refreshVoices);

  $('voiceRate').addEventListener('input', () => {
    $('voiceRateLabel').textContent = Number($('voiceRate').value).toFixed(2);
  });

  $('btnInterrupt').addEventListener('click', interruptSpeaking);
  $('btnListen').addEventListener('click', () => listenOnce());
  $('btnSpeakAgain').addEventListener('click', () => {
    if (!state.lastNomiReply) {
      toast('Nothing to replay yet');
      return;
    }
    speak(state.lastNomiReply, {
      onEnd: () => {
        if (state.voiceMode && !state.done) listenOnce();
      },
    });
  });
  $('linkTextFallback').addEventListener('click', (e) => {
    e.preventDefault();
    $('chatInput').focus();
    toast('Type the patient reply and press Send');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.speaking) {
      e.preventDefault();
      interruptSpeaking();
    }
  });
}

function setMode(mode) {
  if (mode === 'voice' && !state.voiceReady) {
    toast('This browser cannot speak — staying in Text Mode', 'warn');
    mode = 'text';
  }
  state.voiceMode = mode === 'voice';

  document.querySelectorAll('#modeToggle .seg-btn').forEach((b) => {
    const active = b.dataset.mode === mode;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });

  ['voiceLang', 'voiceName', 'voiceRate'].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = !state.voiceMode;
  });
  $('voiceControls').classList.toggle('hidden', !state.voiceMode);

  if (!state.voiceMode) {
    stopSpeaking({ silent: true });
    abortRecognition();
    setVoiceStatus('Idle');
  } else {
    setVoiceStatus(state.done ? 'Call ended' : 'Voice ready — press Listen or Start New Call');
  }

  setComposerEnabled(!state.done);
  renderVoiceControls();
  renderWaveform();
  renderLiveStatus();
}

// Speak Nomi's line. Cancels any previous utterance; onEnd fires unless the
// utterance was cancelled (i.e. interrupted).
function speak(text, { onEnd = null, interruptible = true } = {}) {
  const done = () => {
    if (typeof onEnd === 'function') onEnd();
  };
  if (!state.voiceReady) {
    done();
    return;
  }
  const clean = String(text ?? '').trim();
  if (!clean) {
    done();
    return;
  }

  const synth = window.speechSynthesis;
  const seq = ++state.speakSeq;
  try {
    synth.cancel();
  } catch {
    /* ignore */
  }

  const utter = new window.SpeechSynthesisUtterance(clean);
  const selected = (state.voices || []).find((v) => v.name === $('voiceName').value) || null;
  if (selected) utter.voice = selected;
  utter.lang = $('voiceLang').value || 'en-IN';
  const rate = Number($('voiceRate').value);
  utter.rate = Number.isFinite(rate) ? rate : 0.95;
  utter.pitch = 1;

  state.speaking = true;
  state.interruptible = interruptible !== false;
  setVoiceStatus('Nomi is speaking…');
  renderVoiceControls();

  let finished = false;
  let safety = null;
  const finish = (reason) => {
    if (finished) return;
    finished = true;
    if (safety) clearTimeout(safety);
    if (seq !== state.speakSeq) return; // superseded by a newer utterance
    state.speaking = false;
    renderVoiceControls();
    if (reason === 'cancel') return; // interrupted: the caller decides what is next
    setVoiceStatus(state.done ? 'Call ended' : state.voiceMode ? 'Listening…' : 'Idle');
    done();
  };

  // Safety net: some browsers/voices never fire onend — never leave the UI
  // stuck in "speaking" (estimate generously: ~110ms per char + 2.5s).
  safety = setTimeout(() => finish('end'), clean.length * 110 + 2500);

  utter.onend = () => finish('end');
  utter.onerror = (event) => {
    const code = String(event?.error || '');
    if (code === 'canceled' || code === 'interrupted') {
      finish('cancel');
    } else {
      console.warn('[voice] tts error:', code || 'unknown');
      finish('error');
    }
  };

  try {
    synth.speak(utter);
  } catch (err) {
    console.warn('[voice] speak failed:', err.message);
    finish('error');
  }
}

function stopSpeaking({ silent = false } = {}) {
  state.speakSeq += 1; // invalidate any pending onend handler
  state.speaking = false;
  state.interruptible = true;
  try {
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
  renderVoiceControls();
  renderWaveform();
  if (!silent) setVoiceStatus('Idle');
}

function abortRecognition() {
  state.listening = false;
  try {
    if (state.recognition) state.recognition.abort();
  } catch {
    /* ignore */
  }
  state.recognition = null;
}

// One-shot speech recognition turn: transcript goes to the same /turn endpoint.
function listenOnce() {
  if (state.done) {
    setVoiceStatus('Call ended');
    return;
  }
  if (state.sending || state.speaking || state.listening) return;

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setVoiceStatus('Voice input not supported — type the reply');
    return;
  }

  abortRecognition();

  const rec = new SR();
  state.recognition = rec;
  rec.lang = $('voiceLang').value || 'en-IN';
  rec.interimResults = false;
  rec.continuous = false;
  rec.maxAlternatives = 1;

  rec.onstart = () => {
    state.listening = true;
    setVoiceStatus('Listening…');
    renderVoiceControls();
  };

  rec.onresult = (event) => {
    const transcript = String(event?.results?.[0]?.[0]?.transcript || '').trim();
    state.listening = false;
    renderVoiceControls();
    if (!transcript) return;
    pushBubble('patient', transcript);
    setVoiceStatus('Thinking…');
    submitPatientTurn(transcript, { source: 'voice' });
  };

  rec.onerror = (event) => {
    state.listening = false;
    const code = String(event?.error || 'error');
    if (code === 'no-speech' || code === 'aborted') {
      setVoiceStatus('Could not hear — click Listen to try again');
    } else if (code === 'not-allowed' || code === 'service-not-allowed') {
      setVoiceStatus('Mic blocked — allow access, or type the reply');
      setVoiceHint('Microphone permission was denied. Allow it in the address bar, then click Listen.');
    } else {
      setVoiceStatus(`Mic error (${code}) — click Listen to retry`);
    }
    renderVoiceControls();
  };

  rec.onend = () => {
    state.listening = false;
    renderVoiceControls();
    renderWaveform();
  };

  try {
    rec.start();
  } catch {
    state.listening = false;
    setVoiceStatus('Mic busy — click Listen again');
    renderVoiceControls();
  }
}

// Barge-in: stop Nomi mid-sentence, note it in the chat, start listening again.
function interruptSpeaking() {
  if (!state.speaking) return;
  stopSpeaking({ silent: true });
  pushBubble('note', 'Patient interrupted');
  setVoiceStatus(state.voiceMode && !state.done ? 'Listening…' : 'Idle');
  if (state.voiceMode && state.sttReady && !state.done) listenOnce();
  renderWaveform();
}

function renderVoiceControls() {
  const wrap = $('voiceControls');
  if (!wrap) return;
  const closed = Boolean(state.callId) && state.done;
  wrap.classList.toggle('hidden', !state.voiceMode || closed);

  const speaking = state.speaking && state.interruptible !== false;
  const btnInterrupt = $('btnInterrupt');
  if (btnInterrupt) {
    btnInterrupt.classList.toggle('hidden', !speaking);
    btnInterrupt.disabled = !speaking;
  }

  const btnListen = $('btnListen');
  if (btnListen) {
    btnListen.disabled =
      !state.sttReady || state.speaking || state.sending || state.listening || state.done;
    btnListen.textContent = state.listening ? '🎙 Listening…' : '🎙 Listen';
  }

  const btnSpeak = $('btnSpeakAgain');
  if (btnSpeak) {
    btnSpeak.disabled = !state.voiceReady || !state.lastNomiReply || state.speaking;
  }

  const footer = $('voiceFooterState');
  if (footer) {
    footer.textContent = !state.voiceMode
      ? ''
      : state.speaking
        ? 'Nomi is speaking… (Esc interrupts)'
        : state.listening
          ? 'Listening… speak now'
          : '';
  }
}

// ------------------------------ latency telemetry ------------------------------
function recordLatency(ms) {
  const value = Math.max(0, Math.round(Number(ms) || 0));
  state.lastLatencies.push(value);
  if (state.lastLatencies.length > 10) state.lastLatencies = state.lastLatencies.slice(-10);
  renderLatency();
}

function renderLatency() {
  const node = $('latencyCard');
  if (!node) return;
  const arr = state.lastLatencies;
  if (!arr.length) {
    node.innerHTML =
      '<p class="hint">No turns yet — latency is measured for every patient reply round-trip.</p>';
    return;
  }
  const last = arr[arr.length - 1];
  const avg = Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  const lc = last < 1500 ? 'lc-ok' : last <= 2500 ? 'lc-warn' : 'lc-danger';

  node.innerHTML = `
    <div class="latency-grid">
      <div class="latency-cell">
        <div class="lc-label">Last reply</div>
        <div class="lc-value ${lc}">${last} ms</div>
      </div>
      <div class="latency-cell">
        <div class="lc-label">Avg (last ${arr.length})</div>
        <div class="lc-value lc-muted">${avg} ms</div>
      </div>
      <div class="latency-cell">
        <div class="lc-label">Turns</div>
        <div class="lc-value lc-muted">${arr.length}</div>
      </div>
    </div>`;
}

// ------------------------------ twilio voice helpers ------------------------------
async function loadVoiceStatus() {
  try {
    const data = await api('/api/voice/status');
    state.twilioConfigured = Boolean(data.twilioConfigured);
  } catch {
    state.twilioConfigured = Boolean(state.health?.twilioConfigured);
  }
  const btn = $('btnTestSay');
  if (!btn) return;
  btn.disabled = !state.twilioConfigured;
  btn.title = state.twilioConfigured
    ? 'Place a Twilio test call that speaks a message'
    : 'Twilio not configured — set TWILIO_* env vars to enable';
}

function wireTestSay() {
  $('btnTestSay').addEventListener('click', () => {
    if (!state.twilioConfigured) {
      toast('Twilio not configured — set TWILIO_* env vars first', 'warn');
      return;
    }
    $('testSayRow').classList.toggle('hidden');
  });

  $('btnTestSayGo').addEventListener('click', async () => {
    const phone = $('testSayPhone').value.trim();
    const message = $('testSayMsg').value.trim();
    if (!phone) {
      toast('Enter a phone number for the Twilio test call', 'warn');
      return;
    }
    try {
      const data = await api('/api/voice/test-say', {
        method: 'POST',
        body: JSON.stringify({ phone, message: message || undefined }),
      });
      toast(`Twilio test call placed · ${data.sid || 'ok'}`, 'ok');
    } catch (err) {
      toast(err.message, 'danger');
    }
  });
}






// ------------------------------ simulator rendering ------------------------------
function renderSim() {
  renderHero();
  renderCallFooter();
  renderLiveMemoryPill();
  renderMemory();
  renderAnswers();
  renderFlags();
  renderTools();
  renderEscalation();
  renderNotifications();
  renderLatency();
  renderVoiceControls();
}

// ------------------------------ patient memory ------------------------------
function memoryTone(outcome) {
  const o = String(outcome || '').toLowerCase();
  if (o === 'escalated' || o === 'failed') return 'pill-danger';
  if (o === 'rescheduled') return 'pill-info';
  if (['ok', 'stopped', 'completed'].includes(o)) return 'pill-ok';
  return 'pill-muted';
}

function memoryRowsHtml(mem, p) {
  const rows = [
    ['Prior calls', esc(mem.priorCallCount)],
    p.lastOutcome
      ? ['Last outcome', `<span class="pill ${memoryTone(p.lastOutcome)}">${esc(prettyStatus(p.lastOutcome))}</span>`]
      : null,
    p.lastCallAt ? ['Last call', esc(dateTimeOf(p.lastCallAt))] : null,
    p.preferredLanguage ? ['Preferred language', esc(p.preferredLanguage)] : null,
    Number(p.totalCalls || 0) ? ['Calls on record', esc(Number(p.totalCalls))] : null,
  ].filter(Boolean);

  return `<div class="memory-rows">${rows
    .map(
      ([label, value]) =>
        `<div class="memory-row"><span class="mr-label">${label}</span><span class="mr-value">${value}</span></div>`
    )
    .join('')}</div>`;
}

// "Returning patient · N prior call(s)" badge for the live panel.
function renderMemory() {
  const node = $('memoryCard');
  if (!node) return;

  const mem = state.callMemory || { used: false, priorCallCount: 0, summary: '' };
  const p = state.patientMemory || {};
  const totalCalls = Number(p.totalCalls || 0);

  if (mem.used) {
    node.innerHTML = `
      <div class="memory-flag memory-returning"><span class="memory-dot"></span>Returning patient · ${esc(
        mem.priorCallCount
      )} prior call${mem.priorCallCount === 1 ? '' : 's'}</div>
      ${memoryRowsHtml(mem, p)}
      ${p.lastCallSummary ? `<div class="memory-summary">${esc(p.lastCallSummary)}</div>` : ''}
      ${
        mem.summary
          ? `<details class="memory-detail"><summary>Context injected into the prompt</summary><pre>${esc(
              mem.summary
            )}</pre></details>`
          : ''
      }`;
    return;
  }

  node.innerHTML = `
    <div class="memory-flag memory-first">First call for this patient</div>
    <p class="memory-note">${
      totalCalls
        ? 'Memory saved — the next call will continue from here.'
        : 'Nomi starts fresh. Memory is saved automatically when the call ends.'
    }</p>`;
}

function renderWaveform() {
  const wf = $('waveform');
  if (!wf) return;
  const active = Boolean(state.callId) && !state.done;
  wf.classList.toggle('is-live', active);
  wf.classList.toggle('is-speaking', active && state.voiceMode && state.speaking);
  wf.classList.toggle('is-listening', active && state.voiceMode && state.listening);
}

function renderLiveStatus() {
  const node = $('liveStatusSub');
  if (!node) return;

  if (state.done) {
    node.textContent = `Call ended${state.outcome ? ` · ${prettyStatus(state.outcome)}` : ''}`;
    return;
  }
  if (state.voiceMode && state.speaking) {
    node.textContent = 'Nomi is speaking…';
    return;
  }
  if (state.voiceMode && state.listening) {
    node.textContent = 'Listening…';
    return;
  }
  if (state.sending) {
    node.textContent = 'Nomi is thinking…';
    return;
  }
  node.textContent = state.voiceMode
    ? 'Voice ready'
    : `Call in progress · ${prettyStatus(state.status || 'in_progress')}`;
}

function renderHero() {
  const pill = $('callStatusPill');
  if (!pill) return;
  const status = state.status || 'in_progress';
  pill.textContent = prettyStatus(status);
  pill.className = `pill ${STATUS_PILL[status] || 'pill-muted'}`;

  const hero = $('liveHero');
  if (hero) hero.classList.toggle('is-escalated', status === 'escalated');

  const topCall = $('topCallPill');
  if (topCall) {
    if (!state.callId) {
      topCall.textContent = 'No active call';
      topCall.className = 'pill pill-muted';
    } else {
      const who = state.heroMeta?.name || 'Active call';
      topCall.textContent = `${who} · ${prettyStatus(status)}`;
      topCall.className = `pill ${
        state.done ? (status === 'escalated' ? 'pill-danger' : 'pill-ok') : 'pill-accent'
      }`;
    }
  }

  renderWaveform();
  renderLiveStatus();
}

// Rich "call completed" footer replaces the composer once the call is closed.
function renderCallFooter() {
  const footer = $('callFooter');
  const form = $('chatForm');
  const closed = Boolean(state.callId) && state.done;

  if (footer) footer.classList.toggle('hidden', !closed);
  if (form) form.classList.toggle('hidden', closed);

  const hint = $('chatHint');
  if (hint) hint.textContent = closed ? 'Call closed' : 'Live transcript';

  if (!closed) return;

  const status = state.status || 'completed';
  const pill = $('cfStatusPill');
  if (pill) {
    pill.textContent = state.outcome
      ? `${prettyStatus(status)} · ${prettyStatus(state.outcome)}`
      : prettyStatus(status);
    pill.className = `pill ${STATUS_PILL[status] || 'pill-muted'}`;
  }

  const bar = $('summaryBar');
  if (bar) {
    bar.innerHTML = state.summary
      ? `<span class="summary-label">Nomi summary</span><p>${esc(state.summary)}</p>`
      : '<p class="hint">No summary was recorded for this call.</p>';
  }

  const link = $('cfActionLink');
  if (link) {
    if (state.actionUrl) {
      link.href = state.actionUrl;
      link.classList.remove('hidden');
    } else {
      link.classList.add('hidden');
    }
  }
}

function renderAnswers() {
  const node = $('answersCard');
  if (!node) return;

  const scenario = scenarioByKey(state.scenarioKey);
  const keys = scenario ? scenario.questions.map((q) => q.key) : Object.keys(state.answers);
  const answeredCount = Object.keys(state.answers).length;

  if (!keys.length) {
    node.innerHTML =
      '<div class="placeholder"><span class="ph-dot">?</span>Waiting for Nomi to ask…</div>';
    return;
  }

  const rows = keys.map((key) => {
    const label = ANSWER_LABELS[key] || key;
    const a = state.answers[key];
    if (!a) {
      return `<div class="answer-row"><span class="answer-key">${esc(
        label
      )}</span><span class="pill pill-muted">pending</span></div>`;
    }
    const lowConfidence = (a.confidence ?? 1) < 0.55 || a.normalized === 'unknown';
    const conf = typeof a.confidence === 'number' ? a.confidence.toFixed(2) : '—';
    const flagged = state.redFlags.some((f) =>
      String(f.reason || '')
        .toLowerCase()
        .includes(String(key).toLowerCase())
    );
    return `<div class="answer-row ${flagged ? 'is-flag' : ''}">
      <div>
        <span class="answer-key">${esc(label)}${
      flagged ? ' <span class="pill pill-danger">flag</span>' : ''
    }</span>
        <span class="answer-raw" title="${esc(a.raw)}">“${esc(a.raw || '')}” · conf ${conf}</span>
      </div>
      <span class="pill ${answerTone(key, a.normalized)}">${esc(a.normalized)}${
      lowConfidence ? ' ⚠' : ''
    }</span>
    </div>`;
  });

  const lead = answeredCount === 0 ? '<p class="hint">Waiting for Nomi to ask…</p>' : '';
  node.innerHTML = lead + rows.join('');
}

function renderFlags() {
  const node = $('flagsCard');
  const wrap = $('flagsCardWrap');
  if (!node) return;

  if (state.redFlags.length) {
    if (wrap) wrap.classList.add('is-alert');
    node.innerHTML = state.redFlags
      .map((f) => {
        const tone = f.severity === 'reschedule' ? 'pill-warn' : 'pill-danger';
        return `<div class="clinical-alert">
          <span class="clinical-alert-icon">⚠</span>
          <div class="clinical-alert-body">
            <div class="clinical-alert-title">${esc(f.reason)}</div>
            <div class="clinical-alert-sub">Routing to care team — nurse, Slack and caregiver notified</div>
            <div class="clinical-alert-meta">
              <span class="pill ${tone}">${esc(f.severity || 'urgent')}</span>
              ${f.key ? `<span class="tag tag-muted">${esc(f.key)}</span>` : ''}
            </div>
          </div>
        </div>`;
      })
      .join('');
    return;
  }

  if (wrap) wrap.classList.remove('is-alert');
  if (state.done && state.status === 'completed') {
    const extra = state.outcome === 'rescheduled' ? ' — rescheduled' : ' — call completed';
    node.innerHTML = `<div class="calm-banner">✓ No red flags detected${extra}</div>`;
  } else {
    node.innerHTML = '<div class="monitor-banner">◌ Monitoring… no red flags so far</div>';
  }
}

function summarizeTool(name, args, result) {
  if (name === 'record_answer') {
    const conf = typeof result?.confidence === 'number' ? result.confidence.toFixed(2) : '—';
    return `${args.questionKey} → ${result?.normalized || 'unknown'} (conf ${conf})${
      result?.usedFallback ? ' · keyword fallback' : ''
    }`;
  }
  if (name === 'evaluate_red_flags') {
    const flags = result?.redFlags || [];
    return flags.length
      ? `${flags.length} red flag(s): ${flags.map((f) => f.reason).join(', ')}`
      : 'no red flags';
  }
  if (name === 'request_human_escalation') {
    return `${result?.severity || args.severity || 'urgent'} → ${
      result?.recipient || 'caregiver'
    } · ${result?.smsStatus || 'sent'}`;
  }
  if (name === 'end_call') {
    return `${result?.outcome || args.outcome || 'ok'} · ${result?.status || ''}`;
  }
  if (name === 'get_reschedule_slots') {
    return `${result?.slots?.length ?? 0} slot(s) offered${result?.slots?.[0]?.mock ? ' · mock' : ''}`;
  }
  if (name === 'book_reschedule' || name === 'schedule_callback') {
    return `${result?.label || result?.slotIso || args.slotIso || '—'}${
      result?.booking?.mock ? ' · mock' : ''
    }`;
  }
  return JSON.stringify(result ?? {}).slice(0, 90);
}

function renderTools() {
  const node = $('toolsCard');
  if (!node) return;
  if (!state.tools.length) {
    node.innerHTML =
      '<div class="placeholder"><span class="ph-dot">⚙</span>Tools will appear here as Nomi records answers and checks red flags.</div>';
    return;
  }
  const recent = [...state.tools].reverse().slice(0, 8);
  node.innerHTML = recent
    .map(
      (t) => `<div class="tool-item">
        <span class="tool-icon">${esc(TOOL_ICON[t.name] || '⚙')}</span>
        <div class="tool-body">
          <div class="tool-name">${esc(t.name)}</div>
          <div class="tool-summary">${esc(summarizeTool(t.name, t.args, t.result))}</div>
        </div>
      </div>`
    )
    .join('');
}

function renderEscalation() {
  const node = $('escCard');
  if (!node) return;
  const e = state.escalation;
  if (!e) {
    node.innerHTML = '';
    return;
  }
  const cls = e.status === 'sent' ? 'pill-ok' : e.status === 'mock_sent' ? 'pill-warn' : 'pill-danger';
  const label =
    e.status === 'mock_sent'
      ? 'mock SMS (Twilio not configured)'
      : e.status === 'sent'
        ? 'SMS sent'
        : String(e.status || 'failed');
  node.innerHTML = `
    <div class="esc-row"><strong>Recipient</strong>${esc(e.recipient || '(no caregiver phone)')}</div>
    <div class="esc-row"><strong>Status</strong><span class="pill ${cls}">${esc(label)}</span></div>
    <div class="esc-row"><strong>Message</strong><div class="esc-message">${esc(e.message || '')}</div></div>`;
}

function bookingRowHtml(label, b) {
  // Only a real Cal.com booking may be clickable; mock ones get an explicit label
  // plus the Cal.com failure reason as a tooltip.
  const hint = String(b.warning || b.error || '').trim();
  const detail = b.mock
    ? `<span class="booking-mock-note" title="${esc(hint)}">Mock booking (Cal.com not connected / API error)</span>`
    : b.link
      ? `<a class="booking-link" href="${esc(b.link)}" target="_blank" rel="noreferrer">Cal.com ↗</a>`
      : '';
  return `<div class="notif-row">
    ${channelBadge('booking')}
    <span class="notif-role">${esc(label)}</span>
    <span class="pill ${b.mock ? 'pill-warn' : 'pill-ok'}">${b.mock ? 'MOCK' : 'confirmed'}</span>
    <span class="notif-recipient">${esc(b.slotIso || b.id || '')}</span>
    ${detail}
  </div>`;
}

// Multi-channel notification log for the active call (sms / email / slack / bookings).
function renderNotifications() {
  const node = $('notifyCard');
  if (!node) return;

  const rows = state.notifications.map((n) => {
    const tone =
      n.status === 'sent' ? 'pill-ok' : n.status === 'mock_sent' ? 'pill-warn' : 'pill-danger';
    const label = n.status === 'mock_sent' ? 'mock' : prettyStatus(n.status || 'unknown');
    return `<div class="notif-row">
      ${channelBadge(n.channel)}
      <span class="notif-role">${esc(prettyStatus(n.role || '—'))}</span>
      <span class="notif-recipient">${esc(n.recipient || '—')}</span>
      <span class="pill ${tone}">${esc(label)}</span>
    </div>`;
  });

  const bookings = [
    state.booking ? bookingRowHtml('Patient reschedule', state.booking) : '',
    state.followUpBooking ? bookingRowHtml('Nurse callback', state.followUpBooking) : '',
  ].filter(Boolean);

  const link = state.actionUrl
    ? `<div class="row-actions" style="margin-top:12px;"><a class="btn btn-primary btn-sm action-link-btn" href="${esc(
        state.actionUrl
      )}" target="_blank" rel="noreferrer">Open Nurse Action Page ↗</a></div>`
    : '';

  if (!rows.length && !bookings.length && !link) {
    node.innerHTML =
      '<div class="placeholder"><span class="ph-dot">•</span>No notifications yet — alerts appear here when rules fire.</div>';
    return;
  }

  node.innerHTML = rows.join('') + bookings.join('') + link;
}

// ------------------------------ batch / campaign ------------------------------
function wireBatch() {
  $('btnSample').addEventListener('click', () => importBatch({ useSample: true }));
  $('btnSampleEmpty').addEventListener('click', () => importBatch({ useSample: true }));
  $('btnQuickSample').addEventListener('click', () => importBatch({ useSample: true }));

  $('csvFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importBatch({ csvText: text, name: file.name.replace(/\.csv$/i, '') });
    } catch (err) {
      toast(err.message, 'danger');
    }
    e.target.value = '';
  });

  // Drag & drop onto the dropzone.
  const drop = $('csvDrop');
  if (drop) {
    ['dragenter', 'dragover'].forEach((type) =>
      drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.classList.add('dragover');
      })
    );
    ['dragleave', 'drop'].forEach((type) =>
      drop.addEventListener(type, (e) => {
        e.preventDefault();
        drop.classList.remove('dragover');
      })
    );
    drop.addEventListener('drop', async (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importBatch({ csvText: text, name: file.name.replace(/\.csv$/i, '') });
      } catch (err) {
        toast(err.message, 'danger');
      }
    });
  }

  $('btnStartBatch').addEventListener('click', () => startBatch('simulate'));
  $('btnRealBatch').addEventListener('click', () => startBatch('real'));
  $('btnPauseBatch').addEventListener('click', pauseBatch);
  $('btnStopBatch').addEventListener('click', stopBatch);
  $('btnQuickPause').addEventListener('click', pauseBatch);
  $('btnQuickStop').addEventListener('click', stopBatch);
  $('btnExportBatch').addEventListener('click', exportBatch);
  $('btnTrySingle').addEventListener('click', () => switchTab('simulator'));

  $('batchRows').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-call-id]');
    if (!row) return;
    openCallModal(row.dataset.callId);
  });
}

async function importBatch(payload) {
  try {
    toast('Importing CSV…');
    const data = await api('/api/batches/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    state.batchId = data.batchId;
    toast(
      `Imported ${data.total} patient(s)` +
        (data.skippedCount ? ` · ${data.skippedCount} skipped` : ''),
      'ok'
    );
    await loadBatch();
    subscribeBatchStream(data.batchId);
    return true;
  } catch (err) {
    toast(err.message, 'danger');
    return false;
  }
}

async function loadBatch() {
  if (!state.batchId) return;
  try {
    state.batch = await api(`/api/batches/${state.batchId}`);
    renderBatch();
  } catch (err) {
    toast(err.message, 'danger');
  }
}

function subscribeBatchStream(batchId) {
  if (state.batchStream) state.batchStream.close();
  const es = new EventSource(`/api/batches/${batchId}/events`);
  es.onmessage = (evt) => {
    let data = null;
    try {
      data = JSON.parse(evt.data);
    } catch {
      return;
    }
    handleBatchEvent(data);
  };
  state.batchStream = es;
}

function handleBatchEvent(ev) {
  const batch = state.batch;
  if (!batch || !ev || !ev.type) return;

  if (ev.type === 'batch_started') {
    batch.status = 'running';
    renderBatch();
    toast(`Batch started — ${ev.total} patients`, 'ok');
    return;
  }

  if (ev.type === 'batch_row') {
    const call = (batch.calls || []).find((c) => c.callId === ev.callId);
    if (!call) {
      loadBatch();
      return;
    }
    call.status = ev.status;
    if (ev.result) call.result = ev.result;
    if (ev.outcome) call.outcome = ev.outcome;
    if (['completed', 'escalated', 'failed', 'no_answer'].includes(ev.status) && ev.result) {
      call.summary = ev.result;
    }
    renderBatch();
    return;
  }

  if (ev.type === 'batch_progress') {
    batch.completed = ev.completed;
    batch.escalated = ev.escalated;
    batch.failed = ev.failed;
    batch.skipped = ev.skipped;
    batch.total = ev.total;
    renderBatch();
    return;
  }

  if (ev.type === 'batch_done') {
    batch.status = ev.status || 'done';
    batch.completed = ev.completed;
    batch.escalated = ev.escalated;
    batch.failed = ev.failed;
    batch.skipped = ev.skipped;
    renderBatch();
    toast(
      `Batch completed — ${ev.completed} completed, ${ev.escalated} escalated, ${ev.failed} failed`,
      'ok'
    );
    loadBatch(); // pull final summaries
  }
}

async function startBatch(mode) {
  if (!state.batchId) {
    toast('Load a CSV first', 'warn');
    return;
  }
  try {
    await api(`/api/batches/${state.batchId}/start`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    toast(mode === 'simulate' ? 'Batch running in simulate mode…' : 'Dialing real calls via Twilio…');
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function pauseBatch() {
  if (!state.batchId) return;
  try {
    await api(`/api/batches/${state.batchId}/pause`, { method: 'POST' });
    toast('Pausing after the current call finishes…');
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function stopBatch() {
  if (!state.batchId) return;
  try {
    await api(`/api/batches/${state.batchId}/stop`, { method: 'POST' });
    toast('Stop requested — no further calls will be dialled.', 'warn');
  } catch (err) {
    toast(err.message, 'danger');
  }
}

// Client-side CSV export of the campaign queue (no backend needed).
function exportBatch() {
  const b = state.batch;
  if (!b) return;
  const rows = [
    ['patient', 'phone', 'scenario', 'status', 'outcome', 'answers', 'redFlags', 'summary'],
  ];
  for (const c of b.calls || []) {
    rows.push([
      c.patientName,
      c.phone,
      c.scenarioKey,
      c.status,
      c.outcome || '',
      (c.answers || []).map((a) => `${a.key}=${a.normalized}`).join('; '),
      (c.redFlags || []).map((f) => f.reason).join('; '),
      c.summary || c.result || '',
    ]);
  }
  const csv = rows
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `nomi-care-${(b.name || 'batch').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast('Report exported', 'ok');
}

function counter(label, value, toneClass) {
  return `<div class="counter">
    <div class="counter-label">${esc(label)}</div>
    <div class="counter-value ${toneClass}">${Number(value || 0)}</div>
  </div>`;
}

function batchResultText(call) {
  if (call.summary) return call.summary;
  if (call.status === 'skipped_no_consent') return 'Consent not given — not called';
  if (call.status === 'skipped_unverified') return 'Trial mode: number not in VERIFIED_NUMBERS';
  if (call.status === 'failed') {
    return call.outcome === 'import_failed' ? 'Import failed (see audit trail)' : 'Call failed';
  }
  if (call.status === 'calling') return 'Dialling / talking…';
  if (call.status === 'queued') return 'Waiting in queue';
  return call.outcome || '—';
}

function matchesSearch(call) {
  const q = String(state.search || '')
    .trim()
    .toLowerCase();
  if (!q) return true;
  return [
    call.patientName,
    call.phone,
    call.scenarioKey,
    scenarioLabel(call.scenarioKey),
    call.reason,
    call.summary,
    call.status,
    call.outcome,
  ]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(q));
}

// Tiny SVG bar sparkline of the campaign counters.
function batchSparkline(b) {
  const items = [
    { label: 'completed', value: b.completed || 0, color: '#10b981' },
    { label: 'escalated', value: b.escalated || 0, color: '#f59e0b' },
    { label: 'failed', value: b.failed || 0, color: '#ef4444' },
    { label: 'skipped', value: b.skipped || 0, color: '#94a3b8' },
  ];
  const max = Math.max(1, ...items.map((i) => i.value));
  const bars = items
    .map((it, idx) => {
      const h = Math.round((it.value / max) * 34) + 3;
      const x = 6 + idx * 26;
      return `<rect x="${x}" y="${40 - h}" width="14" height="${h}" rx="4" fill="${it.color}" opacity="${
        it.value ? 1 : 0.22
      }"></rect>`;
    })
    .join('');
  return `<svg viewBox="0 0 110 46" width="118" height="50" role="img" aria-label="Campaign counters: ${items
    .map((i) => `${i.label} ${i.value}`)
    .join(', ')}">${bars}</svg>`;
}

function renderBatchAlerts(b) {
  const calls = (b.calls || [])
    .filter(
      (c) =>
        ['escalated', 'completed', 'failed'].includes(c.status) ||
        c.outcome === 'rescheduled' ||
        (c.redFlags || []).length
    )
    .sort(
      (x, y) => new Date(y.endedAt || y.createdAt || 0) - new Date(x.endedAt || x.createdAt || 0)
    )
    .slice(0, 6);

  if (!calls.length) {
    return '<div class="placeholder"><span class="ph-dot">•</span>Alerts will appear as calls escalate or complete.</div>';
  }

  return calls
    .map((c) => {
      const tone =
        c.status === 'escalated' || c.status === 'failed'
          ? 'ba-danger'
          : c.outcome === 'rescheduled'
            ? 'ba-info'
            : 'ba-ok';
      const flags = (c.redFlags || []).map((f) => f.reason).join(', ');
      return `<div class="batch-alert">
        <span class="ba-dot ${tone}"></span>
        <span class="ba-name">${esc(c.patientName)}</span>
        <span class="hint">${esc(flags || prettyStatus(c.outcome || c.status))}</span>
      </div>`;
    })
    .join('');
}

function renderBatch() {
  const b = state.batch;
  const empty = $('batchEmpty');
  const view = $('batchView');
  if (!empty || !view) return;

  if (!b) {
    view.classList.add('hidden');
    empty.classList.remove('hidden');
    $('btnExportBatch').disabled = true;
    $('navBatchBadge').classList.add('hidden');
    $('topBatchPill').classList.add('hidden');
    return;
  }

  empty.classList.add('hidden');
  view.classList.remove('hidden');

  $('batchName').textContent = b.name || 'Batch';
  const pill = $('batchStatusPill');
  pill.textContent = prettyStatus(b.status);
  pill.className = `pill ${STATUS_PILL[b.status] || 'pill-muted'}`;

  // Where the patient list came from (CSV upload / Google Sheet / webhook).
  const source = String(b.source || 'csv').toLowerCase();
  const sourcePill = $('batchSourcePill');
  if (sourcePill) {
    sourcePill.textContent = source === 'sheets' ? 'SHEETS' : source.toUpperCase();
    sourcePill.className = `pill ${
      source === 'sheets' ? 'pill-info' : source === 'webhook' ? 'pill-accent' : 'pill-muted'
    }`;
  }
  const sheetLink = $('batchSheetLink');
  if (sheetLink) {
    if (b.sheetUrl) {
      sheetLink.innerHTML = `Source sheet: <a class="booking-link" href="${esc(
        b.sheetUrl
      )}" target="_blank" rel="noreferrer">${esc(b.sheetUrl)}</a>`;
      sheetLink.classList.remove('hidden');
    } else {
      sheetLink.classList.add('hidden');
    }
  }

  const total = b.total || (b.calls || []).length || 1;
  const handled = (b.completed || 0) + (b.escalated || 0) + (b.failed || 0) + (b.skipped || 0);
  $('batchProgress').style.width = `${Math.min(100, Math.round((handled / total) * 100))}%`;
  $('batchCounters').innerHTML = [
    counter('Completed', b.completed, 'is-ok'),
    counter('Escalated', b.escalated, 'is-warn'),
    counter('Failed', b.failed, 'is-danger'),
    counter('Skipped', b.skipped, 'is-muted'),
  ].join('');
  $('batchMeta').textContent = `${handled}/${total} handled · source: ${source} · mode: ${
    b.mode || 'simulate'
  } · gap ${b.gapSeconds ?? 3}s between calls · created ${dateTimeOf(b.createdAt)}`;

  const badge = $('navBatchBadge');
  badge.textContent = String(b.total || (b.calls || []).length || 0);
  badge.classList.remove('hidden');
  const topPill = $('topBatchPill');
  topPill.textContent = `${handled}/${total} calls · ${prettyStatus(b.status)}`;
  topPill.className = `pill ${STATUS_PILL[b.status] || 'pill-muted'}`;
  topPill.classList.remove('hidden');

  const calls = b.calls || [];
  const visible = calls.filter(matchesSearch);
  $('batchRowCount').textContent = `${visible.length} of ${calls.length} patients`;

  $('batchRows').innerHTML =
    visible
      .map((c) => {
        const cls = STATUS_PILL[c.status] || 'pill-muted';
        return `<tr data-call-id="${esc(c.callId)}">
          <td>
            <div class="cell-person">
              <span class="avatar">${esc(initialsOf(c.patientName))}</span>
              <div>
                <div class="cell-name">${esc(c.patientName)}</div>
                <div class="cell-sub">${esc(c.reason || '')}</div>
              </div>
            </div>
          </td>
          <td><span class="tag">${esc(scenarioLabel(c.scenarioKey))}</span><div class="cell-sub">${esc(
          c.scenarioKey
        )}</div></td>
          <td>${esc(c.phone || '—')}<div class="cell-sub">${esc(
          c.caregiverPhone ? `caregiver ${c.caregiverPhone}` : 'no caregiver'
        )}</div></td>
          <td><span class="pill ${cls}">${esc(prettyStatus(c.status))}</span>${
          c.outcome === 'rescheduled' ? ' <span class="pill pill-info">rescheduled</span>' : ''
        }</td>
          <td><div class="cell-summary">${esc(batchResultText(c))}</div></td>
          <td><button class="btn btn-ghost btn-sm" type="button">Open Chat</button></td>
        </tr>`;
      })
      .join('') ||
    `<tr><td colspan="6"><div class="empty-block"><strong>No patients match “${esc(
      state.search
    )}”</strong><p class="hint">Clear the search to see the full queue.</p></div></td></tr>`;

  const active = calls.find((c) => c.status === 'calling');
  $('batchActiveCall').innerHTML = active
    ? `<span class="status-dot"></span><strong>${esc(active.patientName)}</strong>
       <span class="pill pill-accent">on the line</span>
       <span class="hint">${esc(scenarioLabel(active.scenarioKey))}</span>`
    : b.status === 'running'
      ? '<span class="status-dot"></span><span>Waiting for the next patient…</span>'
      : `<span class="hint">Queue ${esc(prettyStatus(b.status))} · ${Math.max(
          0,
          total - handled
        )} remaining</span>`;

  $('batchSparkline').innerHTML = batchSparkline(b);
  $('batchAlertList').innerHTML = renderBatchAlerts(b);

  const queued = calls.some((c) => c.status === 'queued');
  const running = b.status === 'running';
  $('btnStartBatch').disabled = running || !queued;
  $('btnPauseBatch').disabled = !running;
  $('btnStopBatch').disabled = !running;
  $('btnQuickPause').disabled = !running;
  $('btnQuickStop').disabled = !running;
  $('btnRealBatch').disabled = running || !twilioConnected() || !queued;
  $('btnExportBatch').disabled = !calls.length;
}

// ------------------------------ call detail drawer ------------------------------
function wireModal() {
  $('modal').addEventListener('click', (e) => {
    if (e.target.closest('[data-close-modal]')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal').classList.contains('hidden')) closeModal();
  });
}

function closeModal() {
  $('modal').classList.add('hidden');
}

const MODAL_SKELETON = `
  <div class="modal-section"><span class="skeleton sk-line w40"></span></div>
  <div class="modal-section">
    <span class="skeleton sk-line w60"></span>
    <span class="skeleton sk-line w80" style="margin-top:10px;"></span>
  </div>
  <div class="modal-section">
    <span class="skeleton sk-line w30"></span>
    <span class="skeleton sk-line w60" style="margin-top:10px;"></span>
  </div>
  <div class="modal-section">
    <span class="skeleton sk-line w30"></span>
    <span class="skeleton sk-line w80" style="margin-top:10px;"></span>
  </div>`;

async function openCallModal(callId) {
  $('modalTitle').textContent = 'Call detail';
  $('modalSub').textContent = 'Loading…';
  $('modalBody').innerHTML = MODAL_SKELETON;
  $('modal').classList.remove('hidden');
  try {
    const call = await api(`/api/calls/${callId}`);
    renderCallModal(call);
  } catch (err) {
    $('modalSub').textContent = '';
    $('modalBody').innerHTML = `<p class="hint">${esc(err.message)}</p>`;
  }
}

function bookingBlock(label, b) {
  // Mock bookings are never real Cal.com events — no clickable link, clear label.
  const link = b.mock
    ? '<span class="booking-mock-note">Mock booking (Cal.com not connected / API error)</span>'
    : b.link
      ? `<a class="booking-link" href="${esc(b.link)}" target="_blank" rel="noreferrer">${esc(b.link)}</a>`
      : '—';
  const hint = b.mock ? String(b.warning || b.error || '').trim() : '';
  return `<div class="booking-row">
    <div>${channelBadge('booking')}<span class="notif-role"> ${esc(label)}</span>
      <span class="pill ${b.mock ? 'pill-warn' : 'pill-ok'}">${b.mock ? 'MOCK booking' : 'confirmed'}</span></div>
    <div class="booking-slot">${esc(b.slotIso || '—')}</div>
    <div class="hint">${esc(b.eventType || '')} · id ${esc(b.id || '—')} · ${link}</div>
    ${hint ? `<div class="hint booking-error-hint">${esc(hint.slice(0, 240))}</div>` : ''}
  </div>`;
}

const modalSection = (title, body) =>
  `<div class="modal-section"><h4>${esc(title)}</h4>${body}</div>`;

// Drawer block: was cross-call memory injected into this call, and what does the
// patient record hold for next time?
function patientMemoryHtml(call) {
  const used = Boolean(call.memoryUsed);
  const prior = Number(call.patientPriorCallCount || 0);
  const loaded = call.memorySummaryLoaded || '';
  const p = call.patient || {};

  if (!used) {
    return `<div class="memory-flag memory-first">First call for this patient</div>
      <p class="memory-note">No prior context was injected into this call's prompt.</p>`;
  }

  return `<div class="memory-flag memory-returning"><span class="memory-dot"></span>Returning patient · ${esc(
    prior
  )} prior call${prior === 1 ? '' : 's'}</div>
    ${memoryRowsHtml({ priorCallCount: prior }, p)}
    ${p.lastCallSummary ? `<div class="memory-summary">${esc(p.lastCallSummary)}</div>` : ''}
    ${
      loaded
        ? `<details class="memory-detail"><summary>Context injected into the prompt</summary><pre>${esc(
            loaded
          )}</pre></details>`
        : ''
    }`;
}

function renderCallModal(call) {
  const patient = call.patient || {};

  $('modalTitle').textContent = call.patientName || 'Call detail';
  $('modalSub').innerHTML = `${esc(scenarioLabel(call.scenarioKey))} · <span class="pill ${
    STATUS_PILL[call.status] || 'pill-muted'
  }">${esc(prettyStatus(call.status))}</span> · ${esc(dateTimeOf(call.createdAt))} ${storageBadgeHtml()}`;

  const answers =
    (call.answers || [])
      .map(
        (a) => `<div class="answer-row">
          <div>
            <span class="answer-key">${esc(ANSWER_LABELS[a.key] || a.key)}</span>
            <span class="answer-raw">“${esc(a.raw || '')}” · conf ${
          typeof a.confidence === 'number' ? a.confidence.toFixed(2) : '—'
        }</span>
          </div>
          <span class="pill ${answerTone(a.key, a.normalized)}">${esc(a.normalized)}</span>
        </div>`
      )
      .join('') || '<p class="hint">No answers were recorded.</p>';

  const flags =
    (call.redFlags || [])
      .map(
        (f) =>
          `<div class="flag"><span>⚠ ${esc(f.reason)}</span><span class="pill pill-danger">${esc(
            f.severity || 'urgent'
          )}</span></div>`
      )
      .join('') || '<div class="flag flag-ok">✓ No red flags</div>';

  const transcript =
    (call.transcript || [])
      .map(
        (t) => `<div class="transcript-line">
          <span class="transcript-who ${t.speaker === 'nomi' ? 'is-nomi' : ''}">${
          t.speaker === 'nomi' ? 'Nomi' : 'Patient'
        }</span>
          <span>${esc(t.text)}</span>
          <span class="transcript-ts">${timeOf(t.ts)}</span>
        </div>`
      )
      .join('') || '<p class="hint">No transcript.</p>';

  const escEvents = (call.auditEvents || []).filter(
    (a) => a.type === 'request_human_escalation'
  );
  const escLog = escEvents.length
    ? escEvents
        .map(
          (a) => `<div class="audit-line">
            <span class="audit-type">SMS → ${esc(a.payload?.recipient || '(no number)')}</span>
            · ${esc(a.payload?.smsStatus || '')} · ${esc(a.payload?.smsSid || '')}<br/>
            ${esc(a.payload?.message || '')}
          </div>`
        )
        .join('')
    : '<p class="hint">No escalation SMS for this call.</p>';

  const audits =
    (call.auditEvents || [])
      .map(
        (a) => `<div class="audit-line">
          <span class="audit-type">${esc(a.type)}</span> · ${esc(dateTimeOf(a.ts))}<br/>
          ${esc(JSON.stringify(a.payload ?? {}))}
        </div>`
      )
      .join('') || '<p class="hint">No audit events.</p>';

  const notificationRows =
    (call.notifications || [])
      .map((n) => {
        const tone =
          n.status === 'sent' ? 'pill-ok' : n.status === 'mock_sent' ? 'pill-warn' : 'pill-danger';
        const label = n.status === 'mock_sent' ? 'mock (not delivered)' : prettyStatus(n.status);
        return `<div class="notif-row">
          ${channelBadge(n.channel)}
          <span class="notif-role">${esc(prettyStatus(n.role || '—'))}</span>
          <span class="notif-recipient">${esc(n.recipient || '—')}</span>
          <span class="pill ${tone}">${esc(label)}</span>
          ${n.mock ? '<span class="pill pill-muted">MOCK</span>' : ''}
          <span class="notif-ts">${esc(dateTimeOf(n.ts))}</span>
        </div>`;
      })
      .join('') || '<p class="hint">No notifications were sent for this call.</p>';

  const bookingBlocks = [
    call.booking ? bookingBlock('Patient reschedule', call.booking) : '',
    call.followUpBooking ? bookingBlock('Nurse callback', call.followUpBooking) : '',
  ]
    .filter(Boolean)
    .join('');

  const actionRows =
    (call.actions || [])
      .map(
        (a) => `<div class="audit-line"><span class="audit-type">${esc(a.type)}</span> · by ${esc(
          a.by || 'nurse'
        )} · ${esc(dateTimeOf(a.ts))}${a.note ? `<br/>${esc(a.note)}` : ''}</div>`
      )
      .join('') || '<p class="hint">No human actions recorded yet.</p>';

  const actionLink = call.actionUrl
    ? `<div class="row-actions" style="margin-top:12px;"><a class="btn btn-primary btn-sm action-link-btn" href="${esc(
        call.actionUrl
      )}" target="_blank" rel="noreferrer">Open Nurse Action Page ↗</a></div>`
    : '';

  $('modalBody').innerHTML = [
    modalSection(
      'Overview',
      `<dl class="kv">
        <dt>Patient</dt><dd>${esc(call.patientName || '—')} · ${esc(call.phone || '—')}</dd>
        <dt>Scenario</dt><dd>${esc(scenarioLabel(call.scenarioKey))} <span class="cell-sub">(${esc(
        call.scenarioKey
      )})</span></dd>
        <dt>Reason</dt><dd>${esc(call.reason || '—')}</dd>
        <dt>Status</dt><dd>${esc(prettyStatus(call.status))}${
        call.outcome ? ` · outcome ${esc(prettyStatus(call.outcome))}` : ''
      }</dd>
        <dt>Nurse status</dt><dd><span class="pill ${
          NURSE_PILL[call.nurseStatus || 'none'] || 'pill-muted'
        }">${esc(prettyStatus(call.nurseStatus || 'none'))}</span></dd>
        <dt>Caregiver</dt><dd>${esc(patient.caregiverPhone || '—')}</dd>
        <dt>Started</dt><dd>${esc(dateTimeOf(call.startedAt))}</dd>
        <dt>Ended</dt><dd>${esc(dateTimeOf(call.endedAt))}</dd>
      </dl>${actionLink}`
    ),
    modalSection('Summary', `<p>${esc(call.summary || '—')}</p>`),
    modalSection('Patient memory', patientMemoryHtml(call)),
    modalSection('Answers', answers),
    modalSection('Red flags', flags),
    modalSection('Notifications (sms · email · slack)', notificationRows),
    bookingBlocks ? modalSection('Bookings', bookingBlocks) : '',
    modalSection('Escalation SMS', escLog),
    modalSection('Actions', actionRows),
    modalSection('Transcript', transcript),
    modalSection('Audit trail', audits),
  ].join('');
}

// ------------------------------ history ------------------------------
function wireHistory() {
  $('btnRefreshHistory').addEventListener('click', loadHistory);
  $('btnGoSim').addEventListener('click', () => switchTab('simulator'));

  $('historyRows').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-call-id]');
    if (row) openCallModal(row.dataset.callId);
  });

  $('historyFilters').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.historyFilter = chip.dataset.filter || 'all';
    setHistoryFilterPills();
    renderHistory();
  });
}

function setHistoryFilterPills() {
  document.querySelectorAll('#historyFilters .chip').forEach((chip) => {
    chip.classList.toggle('is-active', chip.dataset.filter === state.historyFilter);
  });
}

function filterHistory() {
  const filter = state.historyFilter;
  return (state.history || []).filter((c) => {
    if (!matchesSearch(c)) return false;
    if (filter === 'all') return true;
    if (filter === 'escalated') return c.status === 'escalated';
    if (filter === 'rescheduled') return c.outcome === 'rescheduled';
    if (filter === 'completed') return c.status === 'completed' && c.outcome !== 'rescheduled';
    if (filter === 'skipped') {
      return (
        String(c.status || '').startsWith('skipped') ||
        c.status === 'failed' ||
        c.status === 'no_answer'
      );
    }
    return true;
  });
}

async function loadHistory() {
  const skeleton = $('historySkeleton');
  if (skeleton && !state.historyLoaded) skeleton.classList.remove('hidden');
  try {
    state.history = await api('/api/calls');
    state.historyLoaded = true;
  } catch (err) {
    if (skeleton) skeleton.classList.add('hidden');
    $('historyRows').innerHTML = `<tr><td colspan="7" class="hint">${esc(err.message)}</td></tr>`;
    return;
  }
  renderHistory();
}

function renderHistory() {
  const tbody = $('historyRows');
  if (!tbody) return;
  const skeleton = $('historySkeleton');
  const empty = $('historyEmpty');
  if (skeleton) skeleton.classList.add('hidden');

  const all = state.history || [];
  const rows = filterHistory();

  const count = $('historyCount');
  if (count) {
    count.textContent = all.length
      ? `${rows.length} of ${all.length} calls${
          state.historyFilter !== 'all' ? ` · ${state.historyFilter}` : ''
        }`
      : 'No calls yet';
  }

  if (!rows.length) {
    tbody.innerHTML = '';
    if (empty) empty.classList.remove('hidden');
    return;
  }
  if (empty) empty.classList.add('hidden');

  tbody.innerHTML = rows
    .map((c) => {
      const flags = (c.redFlags || []).length;
      return `<tr data-call-id="${esc(c.callId)}">
        <td>
          <div class="cell-person">
            <span class="avatar">${esc(initialsOf(c.patientName))}</span>
            <div>
              <div class="cell-name">${esc(c.patientName)}</div>
              <div class="cell-sub">${esc(c.phone || '')}</div>
            </div>
          </div>
        </td>
        <td><span class="tag">${esc(scenarioLabel(c.scenarioKey))}</span></td>
        <td><span class="pill ${STATUS_PILL[c.status] || 'pill-muted'}">${esc(
        prettyStatus(c.status)
      )}</span>${
        c.outcome === 'rescheduled' ? ' <span class="pill pill-info">rescheduled</span>' : ''
      }</td>
        <td>${
          flags
            ? `<span class="pill pill-danger">${flags} flag${flags > 1 ? 's' : ''}</span>`
            : '<span class="pill pill-ok">0</span>'
        }</td>
        <td><div class="cell-summary">${esc(c.summary || '—')}</div></td>
        <td class="cell-sub">${esc(dateTimeOf(c.createdAt))}</td>
        <td><button class="btn btn-ghost btn-sm" type="button">View Details</button></td>
      </tr>`;
    })
    .join('');
}

// ------------------------------ calling agents (Phase A) ------------------------------
function notifyModePill(mode) {
  const label = NOTIFY_MODE_LABEL[mode] || mode || 'Urgent only';
  return `<span class="pill ${mode === 'all_results' ? 'pill-info' : 'pill-muted'}">Notify: ${esc(
    label
  )}</span>`;
}

async function loadAgents() {
  try {
    const data = await api('/api/agents?clinicKey=demo-clinic');
    state.agents = {
      templates: data.templates || [],
      agents: data.agents || [],
      loaded: true,
    };
  } catch (err) {
    state.agents = { templates: [], agents: [], loaded: true };
    toast(err.message, 'danger');
  }
  // The simulator / batch dropdowns read /api/scenarios — keep them in sync.
  await loadScenarios();
  renderAgents();
}

function agentCard(s) {
  const custom = !s.isTemplate;
  const qCount = (s.questions || []).length;
  const ruleCount = (s.redFlagRules || []).length;
  const channels =
    Object.entries(s.notifyChannels || { email: true, slack: true, sms: true })
      .filter(([, on]) => on)
      .map(([ch]) => ch.toUpperCase())
      .join(' · ') || 'no channels sent';

  return `<div class="agent-card" data-agent-id="${esc(s._id)}" data-agent-key="${esc(s.key)}">
    <div class="agent-top">
      <span class="pill ${custom ? 'pill-accent' : 'pill-muted'}">${custom ? 'Custom' : 'Template'}</span>
      ${notifyModePill(s.notifyMode)}
    </div>
    <h4>${esc(s.title)}</h4>
    <p class="hint">${esc(s.description || '—')}</p>
    <div class="agent-meta">
      <span class="tag">${qCount} question${qCount === 1 ? '' : 's'}</span>
      <span class="tag">${ruleCount} rule${ruleCount === 1 ? '' : 's'}</span>
      <span class="tag tag-muted">${esc(channels)}</span>
    </div>
    ${
      s.promptInstructions
        ? `<div class="agent-instructions">${esc(s.promptInstructions)}</div>`
        : ''
    }
    <div class="agent-actions">
      ${
        custom
          ? `<button class="btn btn-ghost btn-sm" data-agent-act="edit" type="button">Edit</button>
             <button class="btn btn-ghost btn-sm" data-agent-act="duplicate" type="button">Duplicate</button>
             <button class="btn btn-ghost btn-sm" data-agent-act="delete" type="button">Delete</button>`
          : `<button class="btn btn-primary btn-sm" data-agent-act="duplicate" type="button">Duplicate &amp; Customize</button>`
      }
      <button class="btn btn-ghost btn-sm" data-agent-act="use" type="button">Use in Simulator</button>
    </div>
  </div>`;
}

function renderAgents() {
  const { templates, agents } = state.agents;

  const tplHost = $('agentTemplates');
  if (tplHost) {
    tplHost.innerHTML = templates.length
      ? templates.map(agentCard).join('')
      : '<div class="placeholder"><span class="ph-dot">•</span>No built-in templates found.</div>';
  }

  const customHost = $('agentCustom');
  if (customHost) {
    customHost.innerHTML = agents.length
      ? agents.map(agentCard).join('')
      : `<div class="empty-block agent-empty">
           <div class="empty-icon">
             <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7.5" width="17" height="12" rx="3" /><path d="M12 3.5v4M8.5 13h.01M15.5 13h.01" /></svg>
           </div>
           <strong>No clinic agents yet</strong>
           <p class="hint">Duplicate a built-in template or create a new agent with your own questions, rules and notification preferences.</p>
           <button class="btn btn-primary" id="btnEmptyNewAgent" type="button">+ Create New Agent</button>
         </div>`;
  }
  const emptyBtn = $('btnEmptyNewAgent');
  if (emptyBtn) emptyBtn.addEventListener('click', () => openAgentBuilder(null));
}


// ------------------------------ agent builder ------------------------------
function questionRowHtml(q = {}) {
  return `<div class="builder-row" data-q-row>
    <input data-q="key" type="text" placeholder="key (e.g. bleeding)" value="${esc(q.key || '')}" />
    <input data-q="prompt" type="text" placeholder="Question Nomi asks" value="${esc(q.prompt || '')}" />
    <input data-q="allowed" type="text" placeholder="allowed: yes, no, unknown" value="${esc(
      (q.allowedValues || []).join(', ')
    )}" />
    <button class="icon-btn row-remove" data-remove-row type="button" title="Remove question">✕</button>
  </div>`;
}

function ruleRowHtml(r = {}) {
  const keys = currentBuilderQuestionKeys();
  const options = (keys.length ? keys : ['fever', 'pain', 'swelling'])
    .map((k) => `<option value="${esc(k)}"${r.key === k ? ' selected' : ''}>${esc(k)}</option>`)
    .join('');
  const ops = ['eq', 'in', 'neq']
    .map((op) => `<option value="${op}"${(r.operator || 'eq') === op ? ' selected' : ''}>${op}</option>`)
    .join('');
  const sevs = ['urgent', 'reschedule', 'info']
    .map(
      (sev) =>
        `<option value="${sev}"${(r.severity || 'urgent') === sev ? ' selected' : ''}>${sev}</option>`
    )
    .join('');
  return `<div class="builder-row" data-r-row>
    <select data-r="key">${options}</select>
    <select data-r="operator">${ops}</select>
    <input data-r="values" type="text" placeholder="values: yes, moderate" value="${esc(
      (r.values || []).join(', ')
    )}" />
    <select data-r="severity">${sevs}</select>
    <input data-r="reason" type="text" placeholder="reason (shown to the nurse)" value="${esc(
      r.reason || ''
    )}" />
    <button class="icon-btn row-remove" data-remove-row type="button" title="Remove rule">✕</button>
  </div>`;
}

function currentBuilderQuestionKeys() {
  return [...document.querySelectorAll('#agentQuestions [data-q-row]')]
    .map((row) => row.querySelector('[data-q="key"]')?.value.trim())
    .filter(Boolean);
}

// Keep each rule's question-key <select> in sync with the questions above it.
function refreshRuleKeys() {
  const keys = currentBuilderQuestionKeys();
  if (!keys.length) return;
  document.querySelectorAll('#agentRules [data-r-row]').forEach((row) => {
    const select = row.querySelector('[data-r="key"]');
    if (!select) return;
    const current = select.value;
    select.innerHTML = keys
      .map((k) => `<option value="${esc(k)}"${k === current ? ' selected' : ''}>${esc(k)}</option>`)
      .join('');
  });
}

function showAgentFormError(message) {
  const box = $('agentFormError');
  box.textContent = message;
  box.classList.remove('hidden');
}

function hideAgentFormError() {
  const box = $('agentFormError');
  box.textContent = '';
  box.classList.add('hidden');
}

function openAgentBuilder(agent = null) {
  state.editingAgentId = agent?._id || null;
  $('agentModalTitle').textContent = agent ? `Edit: ${agent.title}` : 'New agent';
  $('agentModalSub').textContent = agent
    ? `key: ${agent.key} · built-in safety guardrails always apply`
    : 'Built-in safety guardrails are always applied';
  $('agentTitle').value = agent?.title || '';
  $('agentClinic').value = agent?.clinicName || 'Apollo Clinic';
  $('agentDescription').value = agent?.description || '';
  $('agentInstructions').value = agent?.promptInstructions || '';
  $('agentVariables').value = (agent?.variables || []).join(', ');
  $('agentEscalation').value = agent?.escalationTemplate || '';
  $('agentNotifyMode').value = agent?.notifyMode || 'urgent_only';
  $('agentChanEmail').checked = agent?.notifyChannels?.email !== false;
  $('agentChanSlack').checked = agent?.notifyChannels?.slack !== false;
  $('agentChanSms').checked = agent?.notifyChannels?.sms !== false;

  const questions = agent?.questions?.length ? agent.questions : [{}];
  $('agentQuestions').innerHTML = questions.map(questionRowHtml).join('');
  const rules = agent?.redFlagRules || [];
  $('agentRules').innerHTML = rules.length ? rules.map(ruleRowHtml).join('') : '';
  refreshRuleKeys();
  hideAgentFormError();
  $('agentModal').classList.remove('hidden');
  $('agentTitle').focus();
}

function closeAgentBuilder() {
  $('agentModal').classList.add('hidden');
  state.editingAgentId = null;
}

function readAgentForm() {
  const questions = [...document.querySelectorAll('#agentQuestions [data-q-row]')]
    .map((row) => ({
      key: row.querySelector('[data-q="key"]').value.trim(),
      prompt: row.querySelector('[data-q="prompt"]').value.trim(),
      allowedValues: row
        .querySelector('[data-q="allowed"]')
        .value.split(',')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
    }))
    .filter((q) => q.key || q.prompt);

  const redFlagRules = [...document.querySelectorAll('#agentRules [data-r-row]')]
    .map((row) => ({
      key: row.querySelector('[data-r="key"]').value,
      operator: row.querySelector('[data-r="operator"]').value,
      values: row
        .querySelector('[data-r="values"]')
        .value.split(',')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
      severity: row.querySelector('[data-r="severity"]').value,
      reason: row.querySelector('[data-r="reason"]').value.trim(),
    }))
    .filter((r) => r.values.length || r.reason);

  return {
    title: $('agentTitle').value.trim(),
    clinicName: $('agentClinic').value.trim() || 'Apollo Clinic',
    description: $('agentDescription').value.trim(),
    promptInstructions: $('agentInstructions').value.trim(),
    variables: $('agentVariables')
      .value.split(',')
      .map((v) => v.trim())
      .filter(Boolean),
    questions,
    redFlagRules,
    escalationTemplate: $('agentEscalation').value.trim(),
    notifyMode: $('agentNotifyMode').value,
    notifyChannels: {
      email: $('agentChanEmail').checked,
      slack: $('agentChanSlack').checked,
      sms: $('agentChanSms').checked,
    },
  };
}

async function submitAgentForm(e) {
  e.preventDefault();
  hideAgentFormError();
  const payload = readAgentForm();
  if (!payload.title) return showAgentFormError('Title is required.');
  if (!payload.questions.length) return showAgentFormError('Add at least one question.');

  const btn = $('btnAgentSave');
  btn.disabled = true;
  try {
    const editing = state.editingAgentId;
    const data = await api(editing ? `/api/agents/${editing}` : '/api/agents', {
      method: editing ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
    toast(editing ? 'Agent updated' : `Agent created (${data.key})`, 'ok');
    closeAgentBuilder();
    await loadAgents();
  } catch (err) {
    showAgentFormError(err.message);
  } finally {
    btn.disabled = false;
  }
}

function findAgentById(id) {
  return (
    [...state.agents.templates, ...state.agents.agents].find(
      (a) => String(a._id) === String(id)
    ) || null
  );
}

async function duplicateAgent(id) {
  try {
    const data = await api(`/api/agents/${id}/duplicate`, { method: 'POST' });
    toast(`Duplicated → ${data.agent.title}`, 'ok');
    await loadAgents();
    // Open the copy straight away so the clinic can customise it.
    const copy = findAgentById(data.agent._id);
    if (copy) openAgentBuilder(copy);
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function deleteAgent(id) {
  const agent = findAgentById(id);
  if (!agent) return;
  const ok = window.confirm(`Delete "${agent.title}"? Past calls keep their history.`);
  if (!ok) return;
  try {
    await api(`/api/agents/${id}`, { method: 'DELETE' });
    toast('Agent deleted', 'ok');
    await loadAgents();
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function useAgentInSimulator(key) {
  if (!state.scenarios.some((s) => s.key === key)) await loadScenarios();
  const select = $('simScenario');
  if (![...select.options].some((o) => o.value === key)) {
    toast('Agent is not in the simulator list yet — press Refresh', 'warn');
    return;
  }
  select.value = key;
  select.dispatchEvent(new Event('change'));
  switchTab('simulator');
  toast(`Loaded ${scenarioLabel(key)} in the simulator`, 'info');
}

function wireAgents() {
  $('btnRefreshAgents')?.addEventListener('click', loadAgents);
  $('btnNewAgent')?.addEventListener('click', () => openAgentBuilder(null));
  $('btnAgentCancel')?.addEventListener('click', closeAgentBuilder);
  $('agentForm')?.addEventListener('submit', submitAgentForm);

  $('btnAddQuestion')?.addEventListener('click', () => {
    $('agentQuestions').insertAdjacentHTML('beforeend', questionRowHtml({}));
    refreshRuleKeys();
  });
  $('btnAddRule')?.addEventListener('click', () => {
    $('agentRules').insertAdjacentHTML('beforeend', ruleRowHtml({}));
  });

  const modal = $('agentModal');
  modal?.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-agent-modal]')) closeAgentBuilder();
    if (e.target.closest('[data-remove-row]')) {
      const row = e.target.closest('[data-q-row], [data-r-row]');
      if (row) row.remove();
      refreshRuleKeys();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('agentModal').classList.contains('hidden')) closeAgentBuilder();
  });
  $('agentQuestions')?.addEventListener('input', (e) => {
    if (e.target.matches('[data-q="key"]')) refreshRuleKeys();
  });

  // Card actions (event delegation on both grids).
  const onCardClick = (e) => {
    const btn = e.target.closest('[data-agent-act]');
    if (!btn) return;
    const card = btn.closest('[data-agent-id]');
    const id = card?.dataset.agentId;
    const key = card?.dataset.agentKey;
    const act = btn.dataset.agentAct;
    if (act === 'duplicate') return duplicateAgent(id);
    if (act === 'delete') return deleteAgent(id);
    if (act === 'use') return useAgentInSimulator(key);
    if (act === 'edit') {
      const agent = findAgentById(id);
      if (agent) openAgentBuilder(agent);
    }
  };
  $('agentTemplates')?.addEventListener('click', onCardClick);
  $('agentCustom')?.addEventListener('click', onCardClick);
}

// ------------------------------ ingestion: sheets + webhook ------------------------------
function sheetRowsTable(rows) {
  if (!rows?.length) return '';
  const cols = Object.keys(rows[0]).filter((k) => k !== '__variables');
  return `<div class="table-wrap"><table class="table table-preview">
    <thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${rows
      .map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c] ?? '')}</td>`).join('')}</tr>`)
      .join('')}</tbody>
  </table></div>`;
}

async function previewSheet() {
  const sheetUrl = $('sheetUrl').value.trim();
  if (!sheetUrl) return toast('Paste a Google Sheets URL first', 'warn');
  const host = $('sheetPreview');
  host.innerHTML = '<div class="placeholder"><span class="ph-dot">•</span>Fetching sheet…</div>';
  try {
    const data = await api(`/api/ingest/sheets/preview?sheetUrl=${encodeURIComponent(sheetUrl)}`);
    host.innerHTML = `<div class="hint">${data.rowsCount} row(s) · ${
      data.headers.length
    } column(s) · showing first ${data.sampleRows.length}</div>${sheetRowsTable(data.sampleRows)}`;
    toast(`Sheet preview: ${data.rowsCount} rows`, 'ok');
  } catch (err) {
    host.innerHTML = `<div class="form-error">${esc(err.message)}</div>`;
    toast(err.message, 'danger');
  }
}

async function importSheet() {
  const sheetUrl = $('sheetUrl').value.trim();
  if (!sheetUrl) return toast('Paste a Google Sheets URL first', 'warn');
  try {
    toast('Importing sheet…');
    const data = await api('/api/ingest/sheets', {
      method: 'POST',
      body: JSON.stringify({ sheetUrl, defaultScenario: $('sheetScenario').value }),
    });
    state.batchId = data.batchId;
    toast(
      `Sheet imported · ${data.total} row(s)` +
        (data.skippedCount ? ` · ${data.skippedCount} skipped` : ''),
      'ok'
    );
    await loadBatch();
    subscribeBatchStream(data.batchId);
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function loadWebhookLogs() {
  try {
    const logs = await api('/api/webhooks/logs?limit=10');
    const host = $('webhookLogs');
    if (!host) return;
    host.innerHTML = logs.length
      ? logs
          .map(
            (l) => `<div class="webhook-log">
          <span class="pill ${l.status === 'accepted' ? 'pill-ok' : 'pill-danger'}">${esc(l.status)}</span>
          <span class="wl-name">${esc(l.patientName || '—')}</span>
          <span class="hint">${esc(maskPhone(l.phone) || '—')}</span>
          <span class="hint">${esc(l.scenarioKey || '—')}</span>
          <span class="hint">${esc(timeOf(l.createdAt))}</span>
          ${l.error ? `<span class="hint wl-error">${esc(l.error)}</span>` : ''}
        </div>`
          )
          .join('')
      : '<div class="placeholder"><span class="ph-dot">•</span>No webhook deliveries yet.</div>';
  } catch (err) {
    toast(err.message, 'danger');
  }
}

async function sendTestWebhook() {
  const secret = $('webhookSecret').value.trim() || state.webhookSecret;
  state.webhookSecret = secret;
  try {
    const data = await api('/api/webhooks/test', {
      method: 'POST',
      body: JSON.stringify({ secret }),
    });
    toast(`Webhook accepted · ${data.accepted} patient(s) queued`, 'ok');
    $('webhookResult').textContent = `Accepted ${data.accepted} · failed ${data.failed} · call ${
      data.callIds?.[0] || '—'
    }`;
    await loadWebhookLogs();
  } catch (err) {
    $('webhookResult').textContent = err.message;
    toast(err.message, 'danger');
  }
}

function wireIngestion() {
  const url = `${location.origin}/api/webhooks/ingest/demo-clinic`;
  if ($('webhookUrl')) $('webhookUrl').textContent = url;
  $('btnSheetPreview')?.addEventListener('click', previewSheet);
  $('btnSheetImport')?.addEventListener('click', importSheet);
  $('btnWebhookTest')?.addEventListener('click', sendTestWebhook);
  $('btnWebhookLogs')?.addEventListener('click', loadWebhookLogs);
}

// ------------------------------ settings: data storage (BYODB) ------------------------------
// Badge used in the call detail drawer: tells the nurse where this call's PHI lives.
function storageBadgeHtml() {
  const clinic = state.storage.mode === 'clinic';
  const fallback = Boolean(state.storage.fallbackActive);
  const label = clinic ? (fallback ? 'Clinic DB (fallback)' : 'Clinic DB') : 'Default';
  const cls = clinic ? (fallback ? 'pill-warn' : 'pill-info') : 'pill-muted';
  return `<span class="pill ${cls}">Storage: ${esc(label)}</span>`;
}

function storageStatus() {
  const s = state.storage;
  // Reflect the option the clinic is looking at (selected radio), not only the
  // saved mode — so Test Connection gives immediate feedback before saving.
  const selected = selectedStorageMode();
  if (selected !== 'clinic') return { text: 'Default DB', cls: 'pill-muted' };
  if (s.mode === 'clinic' && s.fallbackActive) return { text: 'Fallback → Default DB', cls: 'pill-warn' };
  if (s.lastTestStatus === 'ok') return { text: 'Connected', cls: 'pill-ok' };
  if (s.lastTestStatus === 'failed') return { text: 'Failed', cls: 'pill-danger' };
  return { text: 'Not tested', cls: 'pill-warn' };
}

function selectedStorageMode() {
  const checked = document.querySelector('input[name="storageMode"]:checked');
  return checked ? checked.value : 'default';
}

function toggleClinicFields() {
  const clinic = selectedStorageMode() === 'clinic';
  $('clinicDbFields')?.classList.toggle('hidden', !clinic);
  const save = $('btnStorageSave');
  if (save) save.textContent = clinic ? 'Save & Use Clinic DB' : 'Save (Use Default DB)';
}

function renderStorage({ syncRadios = false } = {}) {
  const s = state.storage;

  // Never clobber a choice the clinic just made — only mirror the saved mode
  // while the form is untouched.
  if (syncRadios && !state.storage.storageTouched) {
    document.querySelectorAll('input[name="storageMode"]').forEach((radio) => {
      radio.checked = radio.value === (s.mode === 'clinic' ? 'clinic' : 'default');
    });
  }

  const pill = $('storageStatusPill');
  if (pill) {
    const status = storageStatus();
    pill.textContent = status.text;
    pill.className = `pill ${status.cls}`;
  }

  toggleClinicFields();

  const masked = $('storageUriMasked');
  if (masked) {
    masked.textContent = s.hasUri ? `Saved: ${s.uriMasked}` : '';
    masked.classList.toggle('hidden', !s.hasUri);
  }

  const msg = $('storageMessage');
  if (msg) {
    if (s.mode === 'clinic' && s.fallbackActive) {
      msg.innerHTML =
        '<span class="wl-error">Clinic database unreachable — falling back to the default Nomi DB so calls keep working.</span>';
    } else if (s.lastTestStatus === 'failed' && s.lastTestError) {
      msg.innerHTML = `<span class="wl-error">Last connection error: ${esc(s.lastTestError)}</span>`;
    } else if (s.mode === 'clinic' && s.activeConnection === 'clinic') {
      msg.textContent = `Patient records are being written to ${s.uriMasked || 'your database'}.`;
    } else if (s.lastTestStatus === 'ok') {
      msg.innerHTML =
        '<span class="wl-ok">Connection OK — press “Save &amp; Use Clinic DB” to start storing patient data there.</span>';
    } else {
      msg.textContent = '';
    }
  }

  const badge = $('navStorageBadge');
  if (badge) badge.classList.toggle('hidden', s.mode !== 'clinic');
  const hint = $('storageHint');
  if (hint) hint.textContent = s.lastTestedAt ? `Last tested ${dateTimeOf(s.lastTestedAt)}` : '';
}

async function loadStorage({ syncRadios = false } = {}) {
  try {
    const data = await api('/api/settings/storage');
    state.storage = { ...state.storage, ...data };
  } catch (err) {
    toast(err.message, 'danger');
  }
  renderStorage({ syncRadios });
}

async function testStorage() {
  const uri = ($('storageUri')?.value || '').trim();
  const btn = $('btnStorageTest');
  const label = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Testing…';
  }
  try {
    const data = await api('/api/settings/storage/test', {
      method: 'POST',
      body: JSON.stringify({ uri }),
    });
    state.storage = { ...state.storage, ...data };
    toast('Connection successful', 'ok');
  } catch (err) {
    toast(err.message, 'danger');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = label || 'Test Connection';
    }
  }
  await loadStorage();
}

async function saveStorage() {
  const mode = selectedStorageMode();
  const uri = ($('storageUri')?.value || '').trim();
  const btn = $('btnStorageSave');
  if (btn) btn.disabled = true;
  try {
    const data = await api('/api/settings/storage/save', {
      method: 'POST',
      body: JSON.stringify({ mode, uri }),
    });
    state.storage = { ...state.storage, ...data };
    state.storage.storageTouched = false; // saved → follow the server again
    if ($('storageUri')) $('storageUri').value = '';
    toast(
      mode === 'clinic'
        ? 'Saved — patient data now goes to your clinic database'
        : 'Saved — using the default Nomi database',
      'ok'
    );
    await loadHealth();
  } catch (err) {
    toast(err.message, 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
  // A successful save re-syncs the radios to the saved mode; a failed one keeps
  // whatever the clinic had selected so they can fix the URI and retry.
  await loadStorage({ syncRadios: Boolean(state.storage.mode === mode) });
}

async function resetStorage() {
  const ok = window.confirm(
    'Clear the stored connection string and go back to the default Nomi database?'
  );
  if (!ok) return;
  try {
    const data = await api('/api/settings/storage/reset', { method: 'POST', body: JSON.stringify({}) });
    state.storage = { ...state.storage, ...data };
    state.storage.storageTouched = false;
    if ($('storageUri')) $('storageUri').value = '';
    toast('Storage reset to the default database', 'ok');
    await loadHealth();
  } catch (err) {
    toast(err.message, 'danger');
  }
  await loadStorage({ syncRadios: true });
}

function wireSettings() {
  $('storageOptions')?.addEventListener('change', () => {
    state.storage.storageTouched = true;
    renderStorage({ syncRadios: false });
  });
  $('btnStorageTest')?.addEventListener('click', testStorage);
  $('btnStorageSave')?.addEventListener('click', saveStorage);
  $('btnStorageReset')?.addEventListener('click', resetStorage);
}

// ------------------------------ home (call overview) ------------------------------
function homeKpi(label, value, tone = '', sub = '') {
  return `<div class="kpi">
    <span class="kpi-label">${esc(label)}</span>
    <strong class="kpi-value ${tone}">${esc(value)}</strong>
    ${sub ? `<span class="kpi-sub">${esc(sub)}</span>` : ''}
  </div>`;
}

async function loadHome() {
  try {
    const [calls, batches, agents] = await Promise.all([
      api('/api/calls'),
      api('/api/batches').catch(() => []),
      api('/api/agents').catch(() => ({ all: [] })),
    ]);
    state.home = { calls: calls || [], batches: batches || [], agents: agents?.all || [] };
  } catch (err) {
    state.home = { calls: [], batches: [], agents: [] };
    toast(err.message, 'danger');
  }
  renderHome();
}

// Tiny 7-day activity chart (total bars + escalated overlay).
function homeActivitySvg(calls) {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    days.push({
      key: d.toDateString(),
      label: d.toLocaleDateString('en-IN', { weekday: 'short' }).slice(0, 2),
      total: 0,
      escalated: 0,
    });
  }
  const byKey = new Map(days.map((d) => [d.key, d]));
  for (const c of calls) {
    const bucket = byKey.get(new Date(c.createdAt || Date.now()).toDateString());
    if (!bucket) continue;
    bucket.total += 1;
    if (c.status === 'escalated' || c.outcome === 'escalated') bucket.escalated += 1;
  }
  const max = Math.max(1, ...days.map((d) => d.total));
  const bars = days
    .map((d, i) => {
      const h = Math.round((d.total / max) * 58);
      const eh = Math.round((d.escalated / max) * 58);
      const x = 10 + i * 35;
      return `<rect x="${x}" y="${72 - h}" width="18" height="${h}" rx="5" fill="#ddd6fe"></rect>
        <rect x="${x}" y="${72 - h}" width="18" height="${eh}" rx="5" fill="#fca5a5"></rect>
        <text x="${x + 9}" y="88" text-anchor="middle" class="home-bar-label">${esc(d.label)}</text>
        <text x="${x + 9}" y="${66 - h}" text-anchor="middle" class="home-bar-value">${d.total || ''}</text>`;
    })
    .join('');
  return `<svg viewBox="0 0 260 96" class="home-activity" role="img" aria-label="Calls per day over the last 7 days">${bars}</svg>`;
}

function renderHome() {
  const calls = state.home?.calls || [];
  const agents = state.home?.agents || [];

  const completed = calls.filter((c) => c.status === 'completed').length;
  const escalated = calls.filter((c) => c.status === 'escalated' || c.outcome === 'escalated').length;
  const rescheduled = calls.filter((c) => c.outcome === 'rescheduled').length;
  const skipped = calls.filter(
    (c) => String(c.status || '').startsWith('skipped') || c.status === 'failed'
  ).length;
  const patients = new Set(calls.map((c) => String(c.patientId))).size;
  const openAttn = calls.filter((c) => (c.redFlags || []).length && c.nurseStatus !== 'resolved');

  $('homeKpis').innerHTML = [
    homeKpi('Calls', calls.length, '', 'latest 50'),
    homeKpi('Completed', completed, 'is-ok', 'no red flags'),
    homeKpi('Escalated', escalated, 'is-danger', 'rules triggered'),
    homeKpi('Rescheduled', rescheduled, 'is-info', 'slot booked'),
    homeKpi('Skipped / failed', skipped, 'is-muted', 'no consent or error'),
    homeKpi('Patients', patients, '', `${agents.length} agent${agents.length === 1 ? '' : 's'}`),
  ].join('');

  const recent = calls.slice(0, 8);
  $('homeRecentHint').textContent = calls.length
    ? `${calls.length} call${calls.length === 1 ? '' : 's'} on record`
    : '';
  $('homeRecentRows').innerHTML = recent.length
    ? recent
        .map((c) => {
          const flags = (c.redFlags || []).length;
          return `<tr data-call-id="${esc(c.callId)}">
            <td>
              <div class="cell-person">
                <span class="avatar">${esc(initialsOf(c.patientName))}</span>
                <div>
                  <div class="cell-name">${esc(c.patientName)}</div>
                  <div class="cell-sub">${esc(c.phone || '')}</div>
                </div>
              </div>
            </td>
            <td><span class="tag">${esc(scenarioLabel(c.scenarioKey))}</span></td>
            <td><span class="pill ${STATUS_PILL[c.status] || 'pill-muted'}">${esc(prettyStatus(c.status))}</span></td>
            <td>${flags ? `<span class="pill pill-danger">${flags}</span>` : '<span class="pill pill-ok">0</span>'}</td>
            <td class="cell-sub">${esc(dateTimeOf(c.createdAt))}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="5"><div class="empty-block"><strong>No calls yet</strong><p class="hint">Start a call in the Live Simulator or import a list on Today's List.</p></div></td></tr>`;

  $('homeAttentionHint').textContent = openAttn.length ? `${openAttn.length} open` : 'nothing open';
  $('homeAttention').innerHTML = openAttn.length
    ? openAttn
        .slice(0, 5)
        .map(
          (c) => `<button class="home-attn" data-call-id="${esc(c.callId)}" type="button">
        <span class="pill ${c.nurseStatus === 'in_review' ? 'pill-warn' : 'pill-danger'}">${esc(
            prettyStatus(c.nurseStatus || c.status)
          )}</span>
        <span class="home-attn-body">
          <strong>${esc(c.patientName)}</strong>
          <span class="hint">${esc((c.redFlags || [])[0]?.reason || c.outcome || '')} · ${esc(
            dateTimeOf(c.createdAt)
          )}</span>
        </span>
      </button>`
        )
        .join('')
    : '<div class="placeholder"><span class="ph-dot">•</span>No escalations waiting for review.</div>';

  $('homeActivity').innerHTML = homeActivitySvg(calls);
}

function wireHome() {
  $('btnHomeRefresh')?.addEventListener('click', loadHome);
  $('btnHomeNewCall')?.addEventListener('click', () => switchTab('simulator'));
  $('homeRecentRows')?.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-call-id]');
    if (row) openCallModal(row.dataset.callId);
  });
  $('homeAttention')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-call-id]');
    if (btn) openCallModal(btn.dataset.callId);
  });
}

// ------------------------------ workflow builder ------------------------------
const WF_STORAGE_KEY = 'nomi.workflows.v1';

const WF_BLOCKS = {
  agent: { name: 'Agent', title: 'Call agent' },
  action: { name: 'Action', title: 'Action' },
  conditional: { name: 'Conditional', title: 'Conditional' },
  switch: { name: 'Switch', title: 'Switch' },
  await: { name: 'Await', title: 'Await' },
  outcome: { name: 'Outcome', title: 'Outcome' },
};

// One seeded workflow that mirrors how Nomi actually runs a post-surgery call.
function wfDefaultDocs() {
  return [
    {
      id: 'wf-post-surgery',
      name: 'Post-surgery follow-up',
      version: 1,
      updatedAt: Date.now(),
      nodes: [
        { id: 'start', type: 'start', x: 40, y: 300 },
        {
          id: 'a1',
          type: 'agent',
          title: 'Post-Surgery Red-Flag Caller',
          agentKey: 'post_surgery',
          mode: 'call',
          phone: '+919800000001',
          window: '09:00 AM → 06:00 PM',
          duration: 240,
          retries: 0,
          vars: '2/2',
          x: 190,
          y: 170,
        },
        {
          id: 'c1',
          type: 'conditional',
          title: 'Red flags?',
          expr: 'evaluate_red_flags → count > 0',
          x: 600,
          y: 300,
        },
        { id: 'o1', type: 'outcome', title: 'Escalate to nurse', value: 'escalated', x: 930, y: 150 },
        { id: 'o2', type: 'outcome', title: 'Clean — send summary', value: 'ok', x: 930, y: 420 },
      ],
      edges: [
        { from: 'start', to: 'a1' },
        { from: 'a1', to: 'c1' },
        { from: 'c1', to: 'o1', label: 'match' },
        { from: 'c1', to: 'o2', label: 'no match' },
      ],
    },
  ];
}

function wfLoad() {
  try {
    const raw = localStorage.getItem(WF_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    state.wf.docs = Array.isArray(parsed) && parsed.length ? parsed : wfDefaultDocs();
  } catch {
    state.wf.docs = wfDefaultDocs();
  }
}

function wfSave() {
  try {
    localStorage.setItem(WF_STORAGE_KEY, JSON.stringify(state.wf.docs));
  } catch {
    /* storage unavailable — the canvas still works for this session */
  }
}

const wfCurrent = () => state.wf.docs.find((d) => d.id === state.wf.currentId) || null;

function wfAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hour${Math.round(s / 3600) === 1 ? '' : 's'} ago`;
  return `${Math.round(s / 86400)} day${Math.round(s / 86400) === 1 ? '' : 's'} ago`;
}

function wfOpenList() {
  state.wf.currentId = null;
  if (window.location.hash.startsWith('#workflow/')) window.history.replaceState(null, '', '#workflow');
  $('wfEditorView')?.classList.add('hidden');
  $('wfListView')?.classList.remove('hidden');
  wfRenderList();
}

function wfRenderList() {
  const q = ($('wfSearch')?.value || '').trim().toLowerCase();
  const docs = state.wf.docs.filter((d) => !q || String(d.name).toLowerCase().includes(q));
  if ($('wfCountHint')) {
    $('wfCountHint').textContent = `${state.wf.docs.length} workflow${state.wf.docs.length === 1 ? '' : 's'}`;
  }
  $('wfCards').innerHTML = docs.length
    ? docs
        .map(
          (d) => `<button class="wf-card" data-wf-id="${esc(d.id)}" type="button">
        <strong>${esc(d.name)}</strong>
        <span class="hint">Edited ${esc(wfAgo(d.updatedAt))}</span>
        <span class="pill pill-ok">Active v${Number(d.version || 1)}</span>
      </button>`
        )
        .join('')
    : `<div class="empty-block"><strong>No workflows yet</strong><p class="hint">Create one to chain agents, branch on call outcomes and wait before following up.</p></div>`;
}

function wfCreate() {
  const name = window.prompt('Workflow name', 'New workflow');
  if (!name) return;
  const doc = {
    id: `wf-${Date.now().toString(36)}`,
    name: String(name).trim().slice(0, 60) || 'New workflow',
    version: 1,
    updatedAt: Date.now(),
    nodes: [{ id: 'start', type: 'start', x: 60, y: 280 }],
    edges: [],
  };
  state.wf.docs.unshift(doc);
  wfSave();
  wfOpenEditor(doc.id);
}

const WF_ICONS = {
  agent:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.6 10.4c1.6 2.2 5.2 2.2 6.8 0"/></svg>',
  action:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3 5.5 13.5H11l-1 7.5L18 10.5h-5.5L13 3Z"/></svg>',
  conditional:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v6"/><path d="M12 10 6 20"/><path d="m12 10 6 10"/></svg>',
  switch:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h5l4 8h7"/><path d="m17 12 3 4-3 4"/></svg>',
  await:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  outcome:
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 21V4"/><path d="M6 5h10l-1.6 3.4L16 12H6"/></svg>',
};

function wfNodeHtml(n) {
  const pos = `left:${Math.round(n.x)}px;top:${Math.round(n.y)}px`;
  if (n.type === 'start') {
    return `<div class="wf-node wf-node-start" data-node-id="${esc(n.id)}" style="${pos}">
      <span class="wf-start-pill">▶ Start</span>
    </div>`;
  }

  if (n.type === 'agent') {
    const options = (state.scenarios || [])
      .map(
        (s) =>
          `<option value="${esc(s.key)}"${s.key === n.agentKey ? ' selected' : ''}>${esc(s.title)}</option>`
      )
      .join('');
    return `<div class="wf-node wf-node-agent" data-node-id="${esc(n.id)}" style="${pos}">
      <div class="wf-node-head"><span class="wf-node-ico">${WF_ICONS.agent}</span><span class="wf-node-title">${esc(
        n.title || 'Agent'
      )}</span></div>
      <div class="wf-seg">
        <span class="wf-seg-btn ${n.mode === 'chat' ? '' : 'is-active'}">Call</span>
        <span class="wf-seg-btn ${n.mode === 'chat' ? 'is-active' : ''}">Chat</span>
      </div>
      <select class="wf-field" data-wf-field="agentKey">${options}</select>
      <div class="wf-row"><span class="wf-code">&lt;/&gt;</span><span>Variables</span><span class="wf-right">${esc(
        n.vars || '0/2'
      )}</span></div>
      <div class="wf-row"><span class="wf-muted">From</span><span class="wf-chip">1 number</span></div>
      <div class="wf-row wf-phone"><span class="wf-dot"></span><span>${esc(
        n.phone || '+919800000001'
      )}</span><span class="wf-muted">Nomi</span></div>
      <div class="wf-row"><span class="wf-muted">Call window</span><span class="wf-chip">${esc(
        n.window || '09:00 AM → 06:00 PM'
      )}</span></div>
      <div class="wf-row">
        <span class="wf-muted">Duration</span><span class="wf-chip">${esc(n.duration ?? 240)}</span>
        <span class="wf-muted">sec</span><span class="wf-muted">Retries</span><span class="wf-chip">${esc(n.retries ?? 0)}</span>
      </div>
    </div>`;
  }

  const icon = WF_ICONS[n.type] || WF_ICONS.action;
  const sub =
    n.type === 'conditional'
      ? `<div class="wf-node-sub"><span class="wf-code">if</span> ${esc(n.expr || 'match')}</div>`
      : n.type === 'outcome'
        ? `<div class="wf-node-sub"><span class="wf-muted">Outcome</span><span class="wf-chip">${esc(n.value || 'ok')}</span></div>`
        : n.type === 'await'
          ? `<div class="wf-node-sub"><span class="wf-muted">Pause</span><span class="wf-chip">${esc(n.wait || '24h')}</span></div>`
          : n.type === 'switch'
            ? `<div class="wf-node-sub"><span class="wf-muted">Route on</span><span class="wf-chip">${esc(n.on || 'outcome')}</span></div>`
            : `<div class="wf-node-sub"><span class="wf-muted">Target</span><span class="wf-chip">${esc(n.target || 'webhook')}</span></div>`;
  return `<div class="wf-node wf-node-${esc(n.type)}" data-node-id="${esc(n.id)}" style="${pos}">
    <div class="wf-node-head"><span class="wf-node-ico">${icon}</span><span class="wf-node-title">${esc(
      n.title || WF_BLOCKS[n.type]?.name || 'Block'
    )}</span></div>
    ${sub}
  </div>`;
}

function wfOpenEditor(id) {
  state.wf.currentId = id;
  state.wf.zoom = 1;
  state.wf.tx = 0;
  state.wf.ty = 0;
  if (window.location.hash !== `#workflow/${id}`) {
    window.history.replaceState(null, '', `#workflow/${id}`);
  }
  $('wfListView')?.classList.add('hidden');
  $('wfEditorView')?.classList.remove('hidden');
  const doc = wfCurrent();
  if ($('wfName')) $('wfName').value = doc?.name || '';
  if ($('wfSavedHint')) $('wfSavedHint').textContent = `Saved ${wfAgo(doc?.updatedAt)}`;
  wfRenderNodes();
  wfApplyZoom();
  requestAnimationFrame(wfFit);
}

function wfRenderNodes() {
  const doc = wfCurrent();
  const host = $('wfNodes');
  if (!doc || !host) return;
  host.innerHTML = doc.nodes.map(wfNodeHtml).join('');
  wfDrawEdges();
}

// Curved connectors between node edges (measured from the rendered cards).
function wfDrawEdges() {
  const doc = wfCurrent();
  const svg = $('wfEdges');
  const host = $('wfNodes');
  if (!doc || !svg || !host) return;

  const box = (id) => {
    const n = doc.nodes.find((x) => x.id === id);
    const el = n && host.querySelector(`[data-node-id="${n.id}"]`);
    if (!n || !el) return null;
    return { x: n.x, y: n.y, w: el.offsetWidth, h: el.offsetHeight };
  };

  svg.innerHTML = (doc.edges || [])
    .map((e) => {
      const a = box(e.from);
      const b = box(e.to);
      if (!a || !b) return '';
      const x1 = a.x + a.w;
      const y1 = a.y + a.h / 2;
      const x2 = b.x;
      const y2 = b.y + b.h / 2;
      const dx = Math.max(50, Math.abs(x2 - x1) / 2);
      const label = e.label
        ? `<text class="wf-edge-label" x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 10}">${esc(e.label)}</text>`
        : '';
      return `<path class="wf-edge" d="M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}"></path>${label}`;
    })
    .join('');
}

function wfApplyZoom() {
  const { zoom: z, tx, ty } = state.wf;
  const tf = `translate(${Math.round(tx || 0)}px, ${Math.round(ty || 0)}px) scale(${z})`;
  if ($('wfNodes')) $('wfNodes').style.transform = tf;
  if ($('wfEdges')) $('wfEdges').style.transform = tf;
  if ($('wfZoomVal')) $('wfZoomVal').textContent = `${Math.round(z * 100)}%`;
}

// Scale + centre the graph so the whole workflow fits the canvas.
function wfFit() {
  const doc = wfCurrent();
  const canvas = $('wfCanvas');
  const host = $('wfNodes');
  if (!doc || !canvas || !host) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = 1;
  let maxY = 1;
  for (const n of doc.nodes) {
    const el = host.querySelector(`[data-node-id="${n.id}"]`);
    const w = el?.offsetWidth || 240;
    const h = el?.offsetHeight || 120;
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + h);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
  }

  const pad = 16;
  const availW = Math.max(200, canvas.clientWidth - pad * 2);
  const availH = Math.max(200, canvas.clientHeight - pad * 2);
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const z = Math.min(1, availW / contentW, availH / contentH);
  const zoom = Math.max(0.55, Math.floor(z * 100) / 100);

  state.wf.zoom = zoom;
  state.wf.tx = pad + Math.max(0, (availW - contentW * zoom) / 2) - minX * zoom;
  state.wf.ty = pad + Math.max(0, (availH - contentH * zoom) / 2) - minY * zoom;
  wfApplyZoom();
}

function wfAddNode(type) {
  const doc = wfCurrent();
  if (!doc) return;
  const last = doc.nodes[doc.nodes.length - 1];
  const node = {
    id: `n${Date.now().toString(36)}${Math.floor(Math.random() * 90 + 10)}`,
    type,
    title: WF_BLOCKS[type]?.title || 'Block',
    x: Math.min(1500, (last?.x || 120) + 320),
    y: Math.max(40, (last?.y || 260) + (doc.nodes.length % 2 ? 140 : -140)),
  };
  if (type === 'agent') {
    Object.assign(node, {
      agentKey: state.scenarioKey || 'post_surgery',
      mode: 'call',
      phone: '+919800000001',
      window: '09:00 AM → 06:00 PM',
      duration: 240,
      retries: 0,
      vars: '0/2',
    });
  }
  if (type === 'conditional') node.expr = 'evaluate_red_flags → count > 0';
  if (type === 'outcome') node.value = 'escalated';
  if (type === 'await') node.wait = '24h';
  if (type === 'switch') node.on = 'outcome';
  if (type === 'action') node.target = 'webhook';

  doc.nodes.push(node);
  if (last) doc.edges.push({ from: last.id, to: node.id });
  doc.updatedAt = Date.now();
  wfSave();
  wfRenderNodes();
  wfFit();
  if ($('wfSavedHint')) $('wfSavedHint').textContent = 'Saved just now';
}

function wireWorkflow() {
  $('btnWfCreate')?.addEventListener('click', wfCreate);
  $('wfSearch')?.addEventListener('input', wfRenderList);
  $('wfCards')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-wf-id]');
    if (card) wfOpenEditor(card.dataset.wfId);
  });

  $('wfBack')?.addEventListener('click', wfOpenList);
  const markSaved = () => {
    const doc = wfCurrent();
    if (doc) {
      doc.updatedAt = Date.now();
      wfSave();
    }
    if ($('wfSavedHint')) $('wfSavedHint').textContent = 'Saved just now';
  };

  $('wfName')?.addEventListener('change', () => {
    const doc = wfCurrent();
    if (!doc) return;
    doc.name = ($('wfName').value || '').trim().slice(0, 60) || doc.name;
    $('wfName').value = doc.name;
    markSaved();
  });

  // Palette + toolbar block insertion
  $('wfPalette')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wf-block]');
    if (btn) wfAddNode(btn.dataset.wfBlock);
  });
  $('wfAddBlock')?.addEventListener('click', () => wfAddNode('agent'));

  // Zoom
  $('wfZoomIn')?.addEventListener('click', () => {
    state.wf.zoom = Math.min(1.6, +(state.wf.zoom + 0.1).toFixed(2));
    wfApplyZoom();
  });
  $('wfZoomOut')?.addEventListener('click', () => {
    state.wf.zoom = Math.max(0.5, +(state.wf.zoom - 0.1).toFixed(2));
    wfApplyZoom();
  });
  $('wfZoomFit')?.addEventListener('click', wfFit);

  // Drag nodes around the canvas
  const host = $('wfNodes');
  host?.addEventListener('pointerdown', (e) => {
    if (e.target.closest('input, select, textarea, button')) return;
    const el = e.target.closest('.wf-node');
    const doc = wfCurrent();
    const node = el && doc?.nodes.find((n) => n.id === el.dataset.nodeId);
    if (!el || !node) return;
    const z = state.wf.zoom || 1;
    const startX = e.clientX;
    const startY = e.clientY;
    const ox = node.x;
    const oy = node.y;
    el.classList.add('is-dragging');
    const onMove = (ev) => {
      node.x = Math.max(0, Math.round(ox + (ev.clientX - startX) / z));
      node.y = Math.max(0, Math.round(oy + (ev.clientY - startY) / z));
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      wfDrawEdges();
    };
    const onUp = () => {
      el.classList.remove('is-dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      markSaved();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // Changing the agent inside a node persists
  host?.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-wf-field="agentKey"]');
    if (!sel) return;
    const el = sel.closest('.wf-node');
    const doc = wfCurrent();
    const node = doc?.nodes.find((n) => n.id === el?.dataset.nodeId);
    if (!node) return;
    node.agentKey = sel.value;
    markSaved();
  });
}

// ------------------------------ init ------------------------------
async function init() {
  wireShell();
  wireSimulator();
  wireBatch();
  wireHistory();
  wireModal();
  wirePresets();
  wireAgents();
  wireIngestion();
  wireSettings();
  wirePromptBar();
  wireHome();
  wireWorkflow();
  wfLoad();
  initVoice();
  wireVoice();
  wireTestSay();

  renderAnswers();
  renderMemory();
  renderLatency();
  renderTools();
  renderFlags();
  renderNotifications();
  renderBatch();
  dockVoiceBar();
  updateHeroTags();

  await loadHealth();
  await loadStorage({ syncRadios: true });
  await loadScenarios();
  await loadVoiceStatus();
  await loadHistory();
  await loadHome();

  setHistoryFilterPills();
  renderHero();
  // Returning-patient cue for the default demo patient on the landing.
  lookupPreCallMemory($('simPhone')?.value.trim());

  // Deep link: /#workflow, /#history … opens that tab directly.
  const [hashTab, hashParam] = window.location.hash.replace('#', '').split('/');
  if (hashTab && PAGE_META[hashTab]) {
    if (hashTab !== state.tab) switchTab(hashTab);
    if (hashTab === 'workflow' && hashParam) wfOpenEditor(decodeURIComponent(hashParam));
  }
}

init();










