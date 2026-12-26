// Shared SMS transport. Real Twilio when configured, otherwise a MOCK log line.
import { config, isTwilioConfigured } from '../config.js';
import { twilioClient } from '../twilioClient.js';

export async function sendSms({ to, body }) {
  if (!to) {
    console.log(`\n[SMS MOCK] -> (no recipient)\n${body}\n`);
    return { ok: true, mock: true, smsSid: `MOCK_SM_${Date.now()}` };
  }

  if (!isTwilioConfigured()) {
    const sid = `MOCK_SM_${Date.now()}`;
    console.log(`\n[SMS MOCK] -> ${to}\n${body}\n`);
    return { ok: true, mock: true, smsSid: sid };
  }

  try {
    const msg = await twilioClient.messages.create({
      to,
      from: config.twilio.phoneNumber,
      body,
    });
    console.log(`[SMS SENT] -> ${to} (${msg.sid})`);
    return { ok: true, mock: false, smsSid: msg.sid };
  } catch (err) {
    console.error('[SMS ERROR]', err.message);
    return { ok: false, mock: false, error: err.message };
  }
}
