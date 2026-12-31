import { WebSocketServer } from 'ws';
import { handlePatientTurn, beginCall, finalizeCall } from './ai/callOrchestrator.js';
import { emit } from './services/eventBus.js';
import { isTwilioConfigured } from './config.js';
import { twilioClient } from './twilioClient.js';

import { resolveModel } from './services/tenantDb.js';

const Call = resolveModel('Call');

// Twilio Conversation Relay bridge — protocol parity with the local harness
// (backend/scripts/voice-parity-test.js) and the browser Voice Mode.
//
// Twilio connects to  ws(s)://<host>/ws/conversation?callId=<id>  and exchanges JSON:
//   <- { type: "setup", callSid, from, to, ... }   first frame, expects the greeting
//   <- { type: "prompt", voicePrompt, last? }     what the patient said
//   <- { type: "interrupt", ... }                 caller barged in over Nomi
//   <- { type: "end", ... }                       call finished on the Twilio side
//   -> { type: "text", token, last: true }        what Nomi says
//   -> { type: "end" }                            (optional) ask Twilio to hang up

const FINAL_STATUSES = ['completed', 'escalated', 'failed', 'no_answer'];
const socketsByCall = new Map();

const MSG_NO_CALL = 'Sorry, I cannot find this call.';
const MSG_PROMPT_ERROR = "Sorry, I had trouble hearing you. I'll let your care team know.";
const MSG_GENERIC_ERROR = 'Sorry, I had a problem on my side. I will let your care team know.';

function safeSend(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch (err) {
    console.error('[ws] send error:', err.message);
  }
}

function safeClose(ws, code = 1000, reason = '') {
  try {
    if (ws && (ws.readyState === 1 || ws.readyState === 0)) ws.close(code, reason);
  } catch (err) {
    console.error('[ws] close error:', err.message);
  }
}

async function loadCall(callId) {
  if (!callId) return null;
  return (await Call.findById(callId).catch(() => null)) || null;
}

async function pushAudit(callId, type, payload = {}) {
  await Call.findByIdAndUpdate(callId, {
    $push: { auditEvents: { type, payload, ts: new Date() } },
  }).catch((err) => console.error('[ws] audit error:', err.message));
}

export function attachWebSocketServer(server) {
  const wss = new WebSocketServer({ server, path: '/ws/conversation' });

  wss.on('connection', (ws, req) => {
    let callId = '';
    try {
      const url = new URL(req.url, 'http://localhost');
      callId = url.searchParams.get('callId') || '';
    } catch {
      callId = '';
    }

    console.log('[ws] connection open, callId =', callId || '(none)');
    const topic = () => `call:${callId}`;

    ws.on('message', async (raw) => {
      let msg = null;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        console.warn('[ws] non-JSON frame ignored');
        return;
      }

      const type = msg?.type;

      try {
        // ------------------------------------------------------------ setup
        if (type === 'setup') {
          callId = callId || msg.callId || msg.customParameters?.callId || '';
          const call = await loadCall(callId);

          if (!call) {
            console.warn('[ws] setup for unknown callId =', callId || '(none)');
            safeSend(ws, { type: 'text', token: MSG_NO_CALL, last: true });
            safeClose(ws, 1000, 'unknown call');
            return;
          }

          callId = String(call._id);
          socketsByCall.set(callId, ws);

          // A real Twilio call carries its own SID here.
          if (
            msg.callSid &&
            /^CA[0-9a-fA-F]{32}$/.test(String(msg.callSid)) &&
            !call.twilioCallSid
          ) {
            call.twilioCallSid = String(msg.callSid);
            await call.save();
          }

          const existing = [...call.transcript].reverse().find((t) => t.speaker === 'nomi');
          let greeting;
          if (existing) {
            // Greeting already produced (simulator start / inbound TwiML / retry):
            // speak it again rather than introducing ourselves twice.
            greeting = existing.text;
            emit(topic(), {
              type: 'transcript',
              speaker: 'nomi',
              text: greeting,
              ts: new Date().toISOString(),
            });
          } else {
            const started = await beginCall(call); // persists transcript + emits SSE
            greeting = started.nomiReply;
          }

          safeSend(ws, { type: 'text', token: greeting, last: true });
          console.log('[ws] setup done, callId =', callId);
          return;
        }

        // ----------------------------------------------------------- prompt
        if (type === 'prompt') {
          const voicePrompt =
            typeof msg.voicePrompt === 'string' ? msg.voicePrompt.trim() : '';

          if (!callId || !(await loadCall(callId))) {
            safeSend(ws, { type: 'text', token: MSG_NO_CALL, last: true });
            safeClose(ws, 1000, 'unknown call');
            return;
          }
          if (!voicePrompt) {
            safeSend(ws, { type: 'text', token: 'Sorry, I did not catch that.', last: true });
            return;
          }

          try {
            // Persists transcript, runs tools, emits SSE (transcript/tool/answer/
            // red_flag/escalation/notification/end) — same path as the chat UI.
            const result = await handlePatientTurn(callId, voicePrompt);
            safeSend(ws, { type: 'text', token: result.nomiReply, last: true });
          } catch (err) {
            console.error('[ws] prompt error:', err.message);
            safeSend(ws, { type: 'text', token: MSG_PROMPT_ERROR, last: true });
            await pushAudit(callId, 'ws_prompt_error', { message: err.message });
          }

          // Conversation finished? Hang up the real call if we can.
          const fresh = await loadCall(callId);
          if (
            fresh &&
            FINAL_STATUSES.includes(fresh.status) &&
            fresh.twilioCallSid &&
            isTwilioConfigured()
          ) {
            try {
              await twilioClient.calls(fresh.twilioCallSid).update({ status: 'completed' });
            } catch (err) {
              console.error('[ws] hangup error:', err.message);
            }
          }
          return;
        }

        // -------------------------------------------------------- interrupt
        if (type === 'interrupt') {
          // The caller started talking over Nomi. Never close the socket and
          // never change call state — just record it and let the next prompt
          // frame carry what they said.
          console.log('[ws] interrupt (barge-in), callId =', callId || '(none)');
          const call = await loadCall(callId);
          if (call && !FINAL_STATUSES.includes(call.status)) {
            await pushAudit(callId, 'interrupted', { at: new Date().toISOString() });
            emit(topic(), { type: 'interrupted', ts: new Date().toISOString() });
          }
          return;
        }

        // ------------------------------------------------------------- end
        if (type === 'end') {
          if (!callId) {
            safeClose(ws, 1000, 'end');
            return;
          }
          const call = await loadCall(callId);

          if (call && !FINAL_STATUSES.includes(call.status)) {
            const spoke = (call.transcript || []).some((t) => t.speaker === 'patient');

            if (spoke) {
              // Let the deterministic rules close it out (red flags, escalation,
              // summary) exactly like a clean end_call would.
              await finalizeCall(callId);
              const fresh = await loadCall(callId);
              if (fresh && !fresh.endedAt) {
                fresh.endedAt = new Date();
                await fresh.save();
              }
            } else {
              // Nobody ever spoke: treat it as a failed call.
              call.status = 'failed';
              call.outcome = call.outcome || 'failed';
              call.endedAt = call.endedAt || new Date();
              call.auditEvents.push({
                type: 'ws_end_no_speech',
                payload: { via: 'conversation-relay' },
                ts: new Date(),
              });
              await call.save();
              emit(topic(), {
                type: 'end',
                status: call.status,
                outcome: call.outcome,
                summary: call.summary || '',
              });
            }
          } else if (call && !call.endedAt) {
            call.endedAt = new Date();
            await call.save();
          }

          const fresh = await loadCall(callId);
          socketsByCall.delete(callId);
          console.log('[ws] end received, callId =', callId, '->', fresh?.status);
          safeClose(ws, 1000, 'end');
          return;
        }

        console.log('[ws] unhandled message type:', type);
      } catch (err) {
        console.error('[ws] handler error:', err.message);
        safeSend(ws, { type: 'text', token: MSG_GENERIC_ERROR, last: true });
      }
    });

    // -------------------------------------------------------------- close
    ws.on('close', async () => {
      if (callId && socketsByCall.get(callId) === ws) socketsByCall.delete(callId);
      console.log('[ws] connection closed, callId =', callId || '(none)');

      const call = await loadCall(callId);
      if (!call || FINAL_STATUSES.includes(call.status)) return;

      // Socket dropped without an "end" frame: record it and stamp endedAt.
      call.endedAt = call.endedAt || new Date();
      call.auditEvents.push({
        type: 'ws_closed',
        payload: { status: call.status, via: 'conversation-relay' },
        ts: new Date(),
      });
      await call.save().catch((err) => console.error('[ws] close save error:', err.message));
    });

    ws.on('error', (err) => console.error('[ws] socket error:', err.message));
  });

  console.log('[ws] Twilio ConversationRelay bridge ready at /ws/conversation');
  return wss;
}

