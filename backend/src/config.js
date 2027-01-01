import 'dotenv/config';

function req(key) {
  const v = process.env[key];
  if (!v) throw new Error(`Missing required env var: ${key}`);
  return v;
}

function opt(key, def = '') {
  return process.env[key] ?? def;
}

export const config = {
  port: Number(opt('PORT', '3000')),
  baseUrl: opt('BASE_URL', 'http://localhost:3000'),
  mongoUri: req('MONGODB_URI'),
  deepseek: {
    apiKey: opt('DEEPSEEK_API_KEY'),
    baseUrl: opt('DEEPSEEK_BASE_URL', 'https://api.deepseek.com'),
    model: opt('DEEPSEEK_MODEL', 'deepseek-chat'),
  },
  twilio: {
    accountSid: opt('TWILIO_ACCOUNT_SID'),
    authToken: opt('TWILIO_AUTH_TOKEN'),
    apiKey: opt('TWILIO_API_KEY'),
    apiSecret: opt('TWILIO_API_SECRET'),
    phoneNumber: opt('TWILIO_PHONE_NUMBER'),
    trialMode: opt('TWILIO_TRIAL_MODE', 'true') === 'true',
    verifiedNumbers: opt('VERIFIED_NUMBERS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    demoCaregiverPhone: opt('DEMO_CAREGIVER_PHONE'),
  },
  safety: {
    allowOffHours: opt('ALLOW_OFF_HOURS', 'false') === 'true',
  },
  app: {
    // Shared secret used to sign nurse magic links (HMAC-SHA256).
    secret: opt('APP_SECRET', 'nomi-dev-secret-change-me'),
  },
  notify: {
    nurseEmail: opt('NURSE_EMAIL', 'nurse@clinic.local'),
    resendApiKey: opt('RESEND_API_KEY'),
    emailFrom: opt('EMAIL_FROM', 'Nomi Care <alerts@nomi-care.local>'),
    slackWebhookUrl: opt('SLACK_WEBHOOK_URL'),
    onCallDoctorPhone: opt('ON_CALL_DOCTOR_PHONE'),
  },
  calcom: {
    apiKey: opt('CALCOM_API_KEY'),
    eventTypeReschedule: opt('CALCOM_EVENT_TYPE_RESCHEDULE', 'reschedule'),
    eventTypeNurse: opt('CALCOM_EVENT_TYPE_NURSE', 'nurse-followup'),
    timezone: opt('CALCOM_TIMEZONE', 'Asia/Kolkata'),
    // Cal.com v2 needs the event-type owner when addressing by slug:
    // GET /v2/slots?eventTypeSlug=…&username=… (or eventTypeId instead).
    username: opt('CALCOM_USERNAME'),
    // Attendee email used for bookings when the patient has none on file.
    // Cal.com rejects undeliverable domains (e.g. patient@example.com), so set
    // this to a mailbox you can receive test confirmations at.
    attendeeEmail: opt('CALCOM_ATTENDEE_EMAIL'),
  },
};

// Channel capability flags — when false the matching service logs a MOCK line
// instead of calling the provider, so the whole flow works with zero API keys.
config.emailEnabled = Boolean(config.notify.resendApiKey);
config.slackEnabled = Boolean(config.notify.slackWebhookUrl);
config.calcomEnabled = Boolean(config.calcom.apiKey);

// A Twilio number is only usable when it looks like a real E.164 number.
// Placeholders such as "+1..." in .env must NOT switch the app into real-call mode.
const E164 = /^\+[1-9]\d{6,14}$/;
const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;

export function isTwilioConfigured() {
  const t = config.twilio;
  return (
    ACCOUNT_SID.test(t.accountSid || '') &&
    (t.authToken || '').length >= 20 &&
    E164.test(t.phoneNumber || '')
  );
}

export function isDeepSeekConfigured() {
  return Boolean(config.deepseek.apiKey && config.deepseek.apiKey.length > 10);
}

export function logConfigSummary() {
  const s = (v) => (v ? 'set' : 'not set');
  console.log('[config] PORT =', config.port);
  console.log('[config] BASE_URL =', config.baseUrl);
  console.log('[config] MONGODB_URI = set');
  console.log(
    '[config] DEEPSEEK_API_KEY =',
    s(config.deepseek.apiKey),
    `(model=${config.deepseek.model})`
  );
  console.log('[config] TWILIO_ACCOUNT_SID =', s(config.twilio.accountSid), '(M2+)');
  console.log('[config] TWILIO_PHONE_NUMBER =', s(config.twilio.phoneNumber), '(M2+)');
  console.log('[config] TWILIO_TRIAL_MODE =', config.twilio.trialMode);
  console.log('[config] VERIFIED_NUMBERS =', config.twilio.verifiedNumbers.length, 'entries');
  console.log(
    '[config] twilioConfigured =',
    isTwilioConfigured(),
    isTwilioConfigured() ? '(real calls enabled)' : '(simulator / mock SMS mode)'
  );
  console.log(
    '[config] channels: email =',
    config.emailEnabled ? 'resend' : 'mock',
    '| slack =',
    config.slackEnabled ? 'webhook' : 'mock',
    '| calcom =',
    config.calcomEnabled ? 'api' : 'mock',
    '| nurse =',
    config.notify.nurseEmail
  );
  console.log(
    '[config] CALCOM_API_KEY =',
    s(config.calcom.apiKey),
    `(reschedule=${config.calcom.eventTypeReschedule}, nurse=${config.calcom.eventTypeNurse}, tz=${config.calcom.timezone})`
  );

  // Resend can only send from a domain you have verified (resend.com/domains).
  // Free-mail senders (gmail.com, …) and placeholder domains always fail with
  // HTTP 403 "domain is not verified", so say that up front instead of silently
  // losing the alert.
  if (config.notify.resendApiKey) {
    const from = String(config.notify.emailFrom || '');
    const domain = (from.match(/@([^>\s]+)/) || [])[1] || '';
    const sandbox = /resend\.dev$/i.test(domain);
    const rejected = /(^|\.)(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|aol|proton)\./i.test(domain) ||
      /\.local$/i.test(domain) || !domain;
    console.log(`[config] EMAIL_FROM = ${from} · NURSE_EMAIL = ${config.notify.nurseEmail}`);
    if (rejected) {
      console.log(
        `[config] ⚠ EMAIL: Resend will reject "${domain || '(no sender)'}" (HTTP 403, domain not verified).`
      );
      console.log(
        '[config]   Use EMAIL_FROM="Nomi Care <onboarding@resend.dev>" (sandbox — delivers only to your own Resend account address)'
      );
      console.log('[config]   or verify a domain at resend.com/domains and send from it.');
    } else if (sandbox) {
      console.log(
        '[config] EMAIL: using the Resend sandbox sender — it only delivers to your own Resend account address.'
      );
    }
  }
}