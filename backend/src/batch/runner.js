import { config, isTwilioConfigured } from '../config.js';
import { emit, waitForEvent } from '../services/eventBus.js';
import {
  startSimulatedCall,
  handlePatientTurn,
  finalizeCall,
} from '../ai/callOrchestrator.js';
import { getScriptedPatientTurns, GENERIC_CLOSING_TURN } from './script.js';
import { twilioClient } from '../twilioClient.js';

import { resolveModel } from '../services/tenantDb.js';

const Patient = resolveModel('Patient');
const Call = resolveModel('Call');
const Batch = resolveModel('Batch');

const REAL_CALL_TIMEOUT_MS = 180000; // 3 minutes per real call

const controls = new Map(); // batchId -> { running, pause, stop }

export function getControl(batchId) {
  const key = String(batchId);
  if (!controls.has(key)) controls.set(key, { running: false, pause: false, stop: false });
  return controls.get(key);
}

export function isRunning(batchId) {
  return getControl(batchId).running === true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const batchTopic = (batchId) => `batch:${batchId}`;

function progressEvent(batch) {
  return {
    type: 'batch_progress',
    completed: batch.completed,
    total: batch.total,
    escalated: batch.escalated,
    failed: batch.failed,
    skipped: batch.skipped,
  };
}

function doneEvent(batch, status) {
  return {
    type: 'batch_done',
    batchId: String(batch._id),
    completed: batch.completed,
    escalated: batch.escalated,
    failed: batch.failed,
    skipped: batch.skipped,
    status,
  };
}

export async function startBatchRunner(batchId, mode = 'simulate') {
  const batch = await Batch.findById(batchId);
  if (!batch) throw new Error('Batch not found');

  if (isRunning(batchId)) throw new Error('Batch is already running');

  const queued = await Call.countDocuments({ batchId: batch._id, status: 'queued' });
  if (queued === 0) throw new Error('No queued calls left in this batch');

  const ctl = getControl(batchId);
  ctl.running = true;
  ctl.pause = false;
  ctl.stop = false;

  batch.status = 'running';
  batch.mode = mode;
  batch.startedAt = new Date();
  batch.endedAt = null;
  await batch.save();

  emit(batchTopic(batchId), { type: 'batch_started', batchId: String(batch._id), total: batch.total });

  runBatch(batch, mode, ctl).catch(async (err) => {
    console.error('[batch] runner crashed:', err);
    ctl.running = false;
    ctl.pause = false;
    ctl.stop = false;
    await Batch.findByIdAndUpdate(batchId, {
      status: 'stopped',
      endedAt: new Date(),
      currentCallId: null,
    }).catch(() => {});
    const fresh = await Batch.findById(batchId).catch(() => null);
    if (fresh) emit(batchTopic(batchId), doneEvent(fresh, 'stopped'));
  });

  return batch;
}

// Simulate mode: scripted patient turns, no Twilio at all.
// Hard cap of 6 patient turns per call so a batch can never stall.
const MAX_SIMULATED_TURNS = 6;
const SLOT_PICK_TURN = 'Pehla slot theek hai';

// True when Nomi has just offered reschedule slots and is waiting for a choice.
function awaitingSlotChoice(call) {
  if (!call || call.scenarioKey !== 'clinic_prep') return false;
  if (call.booking) return false;
  const lastNomi =
    [...(call.transcript || [])].reverse().find((t) => t.speaker === 'nomi')?.text || '';
  return /slot|reschedul|appointment|tomorrow|\b[0-9]{1,2}(:[0-9]{2})?\s?(am|pm)\b|baje/i.test(
    lastNomi
  );
}

async function runSimulatedCall(call, patient, patientName) {
  await startSimulatedCall({
    callId: String(call._id),
    name: patient?.name,
    phone: patient?.phone,
    caregiverName: patient?.caregiverName,
    caregiverPhone: patient?.caregiverPhone,
    scenarioKey: call.scenarioKey,
    reason: call.reason,
    language: call.language,
  });

  const turns = getScriptedPatientTurns(call, patientName);
  let last = null;
  let sent = 0;

  for (const turn of turns) {
    if (sent >= MAX_SIMULATED_TURNS) break;
    last = await handlePatientTurn(String(call._id), turn);
    sent += 1;
    if (last.done) break;
  }

  // clinic_prep: when Nomi offers reschedule slots the patient must pick one so
  // the mock booking (and the front-desk notification) can complete.
  if (!last?.done && sent < MAX_SIMULATED_TURNS) {
    const fresh = await Call.findById(call._id);
    if (awaitingSlotChoice(fresh)) {
      last = await handlePatientTurn(String(call._id), SLOT_PICK_TURN);
      sent += 1;
    }
  }

  if (!last?.done && sent < MAX_SIMULATED_TURNS) {
    last = await handlePatientTurn(String(call._id), GENERIC_CLOSING_TURN);
    sent += 1;
  }

  // Last resort: rules close the call so a batch can never stall.
  if (!last?.done) {
    await finalizeCall(String(call._id), { outcome: 'timeout' });
  }

  return Call.findById(call._id);
}

// Real mode: dial through Twilio and wait for the call to finish.
async function runRealCall(batch, call, patient) {
  if (!isTwilioConfigured()) {
    throw new Error('Twilio is not configured (missing account SID, auth token or phone number)');
  }

  const twilioCall = await twilioClient.calls.create({
    to: patient.phone,
    from: config.twilio.phoneNumber,
    url: `${config.baseUrl}/twilio/outbound?callId=${call._id}`,
    statusCallback: `${config.baseUrl}/twilio/status?callId=${call._id}`,
    statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
  });

  call.twilioCallSid = twilioCall.sid;
  call.status = 'ringing';
  call.startedAt = new Date();
  call.auditEvents.push({
    type: 'twilio_call_created',
    payload: { sid: twilioCall.sid, to: patient.phone },
    ts: new Date(),
  });
  await call.save();

  emit(batchTopic(String(batch._id)), {
    type: 'batch_row',
    callId: String(call._id),
    patientName: patient?.name || 'Patient',
    status: 'ringing',
    result: `dialing ${patient.phone}`,
  });

  // Wait for the end / escalation handled event bus, then keep going.
  const evt = await waitForEvent(
    `call:${call._id}`,
    (e) => e.type === 'end',
    REAL_CALL_TIMEOUT_MS
  );

  if (!evt) {
    await Call.findByIdAndUpdate(call._id, {
      $push: {
        auditEvents: {
          type: 'real_call_timeout',
          payload: { timeoutMs: REAL_CALL_TIMEOUT_MS },
          ts: new Date(),
        },
      },
    }).catch(() => {});
    await finalizeCall(String(call._id), { outcome: 'timeout' });
  }

  return Call.findById(call._id);
}

async function runBatch(batch, mode, ctl) {
  const batchId = String(batch._id);
  const topic = batchTopic(batchId);

  const calls = await Call.find({ batchId: batch._id, status: 'queued' }).sort({
    createdAt: 1,
    _id: 1,
  });

  for (let i = 0; i < calls.length; i++) {
    if (ctl.stop || ctl.pause) break;

    const call = calls[i];
    const patient = await Patient.findById(call.patientId);
    const patientName = patient?.name || 'Patient';

    batch.currentCallId = call._id;
    await batch.save();

    emit(topic, {
      type: 'batch_row',
      callId: String(call._id),
      patientName,
      status: 'calling',
      result: 'dialing…',
    });

    let finalCall = null;
    try {
      finalCall =
        mode === 'real'
          ? await runRealCall(batch, call, patient)
          : await runSimulatedCall(call, patient, patientName);
    } catch (err) {
      console.error(`[batch ${batchId}] call ${call._id} failed:`, err.message);
      finalCall = await Call.findByIdAndUpdate(
        call._id,
        {
          status: 'failed',
          outcome: 'failed',
          endedAt: new Date(),
          $push: {
            auditEvents: {
              type: 'batch_error',
              payload: { message: err.message },
              ts: new Date(),
            },
          },
        },
        { new: true }
      ).catch(() => null);
    }

    const status = finalCall?.status || 'failed';
    if (status === 'escalated') batch.escalated += 1;
    else if (status === 'completed') batch.completed += 1;
    else batch.failed += 1;

    batch.currentCallId = null;
    await batch.save();

    emit(topic, {
      type: 'batch_row',
      callId: String(call._id),
      patientName,
      status,
      outcome: finalCall?.outcome || '',
      result: finalCall?.summary || finalCall?.outcome || '',
    });
    emit(topic, progressEvent(batch));

    const isLast = i === calls.length - 1;
    if (!isLast && !ctl.stop && !ctl.pause) {
      await sleep(Math.max(0, Number(batch.gapSeconds ?? 3)) * 1000);
    }
  }

  let finalStatus = 'done';
  if (ctl.stop) finalStatus = 'stopped';
  else if (ctl.pause) finalStatus = 'paused';

  batch.status = finalStatus;
  batch.currentCallId = null;
  if (finalStatus !== 'paused') batch.endedAt = new Date();
  await batch.save();

  ctl.running = false;
  ctl.pause = false;
  ctl.stop = false;

  emit(topic, progressEvent(batch));
  if (finalStatus !== 'paused') emit(topic, doneEvent(batch, finalStatus));

  console.log(
    `[batch ${batchId}] ${finalStatus} — completed=${batch.completed} escalated=${batch.escalated} failed=${batch.failed} skipped=${batch.skipped}`
  );
}

