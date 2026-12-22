import express from 'express';
import { config } from './config.js';
import { twilioClient } from './twilioClient.js';
import { Patient } from './models/Patient.js';
import { Call } from './models/Call.js';

export const callsRouter = express.Router();

// 1. Trigger a test outbound call
callsRouter.post('/api/calls/start', async (req, res) => {
  try {
    const { phone, name = 'Test Patient', scenarioKey = 'post_surgery' } = req.body;
    if (!phone) return res.status(400).json({ error: 'phone is required' });

    if (!config.twilio.accountSid || !config.twilio.phoneNumber) {
      return res.status(500).json({ error: 'Twilio env vars not set in .env' });
    }

    const patient = await Patient.create({
      name,
      phone,
      consentGiven: true,
      verified: true,
    });

    const callDoc = await Call.create({
      patientId: patient._id,
      scenarioKey,
      status: 'queued',
    });

    const twilioCall = await twilioClient.calls.create({
      to: phone,
      from: config.twilio.phoneNumber,
      url: `${config.baseUrl}/twilio/outbound?callId=${callDoc._id}`,
      statusCallback: `${config.baseUrl}/twilio/status?callId=${callDoc._id}`,
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
    });

    callDoc.twilioCallSid = twilioCall.sid;
    callDoc.status = 'ringing';
    callDoc.startedAt = new Date();
    await callDoc.save();

    console.log('[twilio] call started:', twilioCall.sid, 'to', phone);
    res.json({ ok: true, callId: callDoc._id, twilioSid: twilioCall.sid });
  } catch (err) {
    console.error('[twilio] start error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 2. Twilio fetches TwiML from here when the phone is answered
callsRouter.post('/twilio/outbound', (req, res) => {
  console.log('[twilio] outbound answered, callId =', req.query.callId);
  res.type('text/xml');
  res.send(`
    <Response>
      <Say language="en-IN">Hi, this is Nomi. This is a test call. Goodbye.</Say>
      <Hangup/>
    </Response>
  `);
});

// 3. Twilio status callback
callsRouter.post('/twilio/status', async (req, res) => {
  const { callId } = req.query;
  const { CallStatus } = req.body;
  console.log('[twilio] status:', CallStatus, 'callId =', callId);

  if (callId && CallStatus === 'completed') {
    await Call.findByIdAndUpdate(callId, {
      status: 'completed',
      endedAt: new Date(),
      outcome: 'test_completed',
    }).catch(() => {});
  }
  res.sendStatus(200);
});