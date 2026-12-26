#!/usr/bin/env node
// Protocol-parity harness: drives /ws/conversation exactly like Twilio
// Conversation Relay would, so the voice path is proven before a Twilio number
// exists. Start the server first (`npm run dev`), then run `npm run test:voice`.
//
// Env / first CLI arg:
//   BASE_URL         default http://localhost:3000
//   CALL_NAME        default "Rakesh Kumar"
//   SCENARIO         default post_surgery
//   REASON           default "hernia surgery yesterday"
//   CAREGIVER_PHONE  default +919800000002
//
// The scripted Hinglish conversation (fever -> compound pain/swelling) is tuned
// for post_surgery; with another SCENARIO it runs a generic single-turn check.

import WebSocket from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_URL = (process.env.BASE_URL || process.argv[2] || 'http://localhost:3000').replace(
  /\/+$/,
  ''
);
const CALL_NAME = process.env.CALL_NAME || 'Rakesh Kumar';
const SCENARIO = process.env.SCENARIO || 'post_surgery';
const REASON = process.env.REASON || 'hernia surgery yesterday';
const CAREGIVER_PHONE = process.env.CAREGIVER_PHONE || '+919800000002';

const FEVER_TURN = 'Haan bolo, thoda thoda fever tha raat ko';
const COMPOUND_TURN = 'Pain toh normal hai, swelling nahi hai';
const isPostSurgery = SCENARIO === 'post_surgery';

const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -> ${detail}` : ''}`);
}

async function getJson(path) {
  const res = await fetch(BASE_URL + path);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `GET ${path} failed (${res.status})`);
  return data;
}

async function postJson(path, body) {
  const res = await fetch(BASE_URL + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `POST ${path} failed (${res.status})`);
  return data;
}

function wsUrl(baseUrl, callId) {
  const wsBase = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  return `${wsBase}/ws/conversation?callId=${callId}`;
}

const fmtAnswers = (call) =>
  (call?.answers || []).map((a) => `${a.key}=${a.normalized}`).join(', ') || '(none)';

async function pollCall(callId, predicate, timeoutMs = 8000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await getJson(`/api/calls/${callId}`).catch(() => null);
    if (last && predicate(last)) return last;
    await sleep(400);
  }
  return last;
}

console.log('Nomi Care — Twilio Conversation Relay protocol parity test');
console.log(`BASE_URL=${BASE_URL} · patient=${CALL_NAME} · scenario=${SCENARIO}\n`);

const health = await getJson('/health').catch(() => null);
if (!health?.ok) {
  console.error(`Server not reachable at ${BASE_URL}. Start it with "npm run dev" first.`);
  process.exit(1);
}

// ---------------------------------------------------------------- step 1
const start = await postJson('/api/simulator/start', {
  name: CALL_NAME,
  scenarioKey: SCENARIO,
  reason: REASON,
  caregiverPhone: CAREGIVER_PHONE,
});
const callId = start.callId;
check('call created via POST /api/simulator/start', Boolean(callId), callId);
console.log(`  REST greeting: ${start.nomiReply}\n`);

// ---------------------------------------------------------------- step 2
const ws = new WebSocket(wsUrl(BASE_URL, callId));
const inbox = [];
const waiters = [];

ws.on('message', (raw) => {
  let msg = null;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    return;
  }
  if (waiters.length) waiters.shift()(msg);
  else inbox.push(msg);
});
ws.on('error', (err) => console.error('[ws error]', err.message));

function nextMessage(timeoutMs = 20000) {
  if (inbox.length) return Promise.resolve(inbox.shift());
  return new Promise((resolve) => {
    let wrapped = null;
    const timer = setTimeout(() => {
      const idx = waiters.indexOf(wrapped);
      if (idx >= 0) waiters.splice(idx, 1);
      resolve(null);
    }, timeoutMs);
    wrapped = (msg) => {
      clearTimeout(timer);
      resolve(msg);
    };
    waiters.push(wrapped);
  });
}

async function nextText(timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const msg = await nextMessage(Math.max(1000, timeoutMs - (Date.now() - started)));
    if (!msg) return null;
    if (msg.type === 'text' || typeof msg.token === 'string') return msg;
  }
  return null;
}

await new Promise((resolve, reject) => {
  ws.once('open', resolve);
  ws.once('error', reject);
});

// ---------------------------------------------------------------- step 3
console.log('-> { type: "setup", callSid: "MOCK_..." }');
ws.send(JSON.stringify({ type: 'setup', callSid: `MOCK_${Date.now()}`, from: '+919800000001' }));
const greeting = await nextText(20000);
console.log('[nomi]', greeting?.token || '(no reply)');
check('setup answered with a text frame (last: true)', greeting?.type === 'text' && greeting.last === true);
check('greeting introduces Nomi', /nomi/i.test(greeting?.token || ''), greeting?.token);

// ---------------------------------------------------------------- step 4
const turns = isPostSurgery
  ? [FEVER_TURN, COMPOUND_TURN]
  : [process.env.FIRST_TURN || 'Haan, theek hai'];

for (const [i, turn] of turns.entries()) {
  console.log(`\n-> { type: "prompt", voicePrompt: "${turn}" }`);
  console.log('[patient]', turn);
  ws.send(JSON.stringify({ type: 'prompt', voicePrompt: turn, last: true }));
  const reply = await nextText(45000);
  console.log('[nomi]', reply?.token || '(no reply)');
  check(`turn ${i + 1}: Nomi replied with text`, Boolean(reply?.token), reply?.token);

  // Barge-in once, right after the first reply: must not break state or socket.
  if (i === 0) {
    console.log('\n-> { type: "interrupt" }   (barge-in)');
    ws.send(JSON.stringify({ type: 'interrupt' }));
    await sleep(700);
    check(
      'socket stays open after interrupt',
      ws.readyState === WebSocket.OPEN,
      `readyState=${ws.readyState}`
    );
    const afterInterrupt = await getJson(`/api/calls/${callId}`).catch(() => null);
    check(
      'interrupt recorded as audit event',
      (afterInterrupt?.auditEvents || []).some((a) => a.type === 'interrupted')
    );
  }
}

// ---------------------------------------------------------------- step 5
if (isPostSurgery) {
  const feverCall = await pollCall(
    callId,
    (c) => (c.answers || []).some((a) => a.key === 'fever'),
    8000
  );
  console.log('\nanswers after fever turn   :', fmtAnswers(feverCall));
  const fever = (feverCall?.answers || []).find((a) => a.key === 'fever');
  check(
    'fever answer recorded',
    Boolean(fever),
    fever ? `${fever.normalized} (confidence ${fever.confidence})` : 'missing'
  );
  check(
    'fever normalized to mild or worse',
    ['mild', 'yes', 'moderate', 'severe'].includes(fever?.normalized),
    fever?.normalized
  );

  const compoundCall = await pollCall(
    callId,
    (c) => {
      const keys = new Set((c.answers || []).map((a) => a.key));
      return keys.has('pain') && keys.has('swelling');
    },
    12000
  );
  console.log('answers after compound turn:', fmtAnswers(compoundCall));
  const keys = new Set((compoundCall?.answers || []).map((a) => a.key));
  check(
    'compound answer recorded pain AND swelling in one turn',
    keys.has('pain') && keys.has('swelling'),
    fmtAnswers(compoundCall)
  );
}

// ---------------------------------------------------------------- step 6
const finalCall = await pollCall(
  callId,
  (c) => ['completed', 'escalated', 'failed'].includes(c.status),
  10000
);

console.log('\n--- final call ---');
console.log('status   :', finalCall?.status);
console.log('outcome  :', finalCall?.outcome || '—');
console.log('nurse    :', finalCall?.nurseStatus || 'none');
console.log('answers  :', fmtAnswers(finalCall));
console.log('redFlags :', (finalCall?.redFlags || []).map((f) => f.reason).join('; ') || '(none)');
console.log('summary  :', finalCall?.summary || '(none)');
console.log(
  'notifs   :',
  (finalCall?.notifications || []).map((n) => `${n.channel}:${n.status}`).join(' | ') || '(none)'
);
console.log('audit    :', (finalCall?.auditEvents || []).map((a) => a.type).join(' -> '));

const latencyEvents = (finalCall?.auditEvents || []).filter((a) => a.type === 'latency');

if (isPostSurgery) {
  check('call status is escalated', finalCall?.status === 'escalated', finalCall?.status);
  check(
    'red flag "Fever reported" raised',
    (finalCall?.redFlags || []).some((f) => /fever/i.test(f.reason)),
    (finalCall?.redFlags || []).map((f) => f.reason).join('; ')
  );
} else {
  check(
    'call reached a final state',
    ['completed', 'escalated'].includes(finalCall?.status),
    finalCall?.status
  );
}
check(
  'summary is non-empty',
  Boolean(finalCall?.summary && finalCall.summary.length > 10),
  finalCall?.summary
);
check(
  'audit trail has latency telemetry',
  latencyEvents.length >= 1,
  latencyEvents.map((a) => `${a.payload?.ms}ms#${a.payload?.turnIndex}`).join(', ')
);

// ---------------------------------------------------------------- step 7
console.log('\n-> { type: "end" }');
ws.send(JSON.stringify({ type: 'end' }));
await sleep(900);
check(
  'server closed the socket after end',
  [WebSocket.CLOSING, WebSocket.CLOSED].includes(ws.readyState),
  `readyState=${ws.readyState}`
);

const endedCall = await getJson(`/api/calls/${callId}`).catch(() => null);
check('endedAt stamped on the call', Boolean(endedCall?.endedAt), endedCall?.endedAt || '');

// ---------------------------------------------------------------- summary
console.log(`\n==== ${results.length - failed}/${results.length} checks passed ====`);
if (failed) {
  console.log('FAILED:', results.filter((r) => !r.ok).map((r) => r.name).join(', '));
  console.log('\nCall subset:');
  console.log(
    JSON.stringify(
      {
        callId,
        status: endedCall?.status,
        outcome: endedCall?.outcome,
        answers: endedCall?.answers,
        redFlags: endedCall?.redFlags,
        summary: endedCall?.summary,
        auditEvents: (endedCall?.auditEvents || []).map((a) => a.type),
      },
      null,
      2
    )
  );
}

try {
  ws.close();
} catch {
  /* already closed */
}
process.exit(failed ? 1 : 0);

