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
};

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
}