// Signed, stateless magic links for the Nurse Action Page (no login, no session).
// token = base64url(payload) + "." + base64url(HMAC-SHA256(payload, APP_SECRET))
import crypto from 'node:crypto';
import { config } from '../config.js';

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function sign(payloadB64) {
  return crypto
    .createHmac('sha256', config.app.secret)
    .update(payloadB64)
    .digest('base64url');
}

export function signToken({ callId, role = 'nurse', exp } = {}) {
  if (!callId) throw new Error('callId is required to sign a token');
  const expiresAt =
    Number.isFinite(Number(exp)) && Number(exp) > 0
      ? Math.floor(Number(exp))
      : Math.floor(Date.now() / 1000) + DEFAULT_TTL_SECONDS;

  const payload = { callId: String(callId), role, exp: expiresAt };
  const payloadB64 = b64url(JSON.stringify(payload));
  return `${payloadB64}.${sign(payloadB64)}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = String(token).split('.');
  if (parts.length !== 2) return null;

  const [payloadB64, signature] = parts;
  if (!payloadB64 || !signature) return null;

  const expected = sign(payloadB64);

  // timingSafeEqual throws on length mismatch, so compare buffers of equal size.
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  let payload = null;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || !payload.callId) return null;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) < nowSeconds) return null;

  return payload;
}

export function buildActionUrl(callId) {
  const token = signToken({ callId, role: 'nurse' });
  return `${String(config.baseUrl).replace(/\/+$/, '')}/action.html?token=${token}`;
}

export function buildActionToken(callId) {
  return signToken({ callId, role: 'nurse' });
}
