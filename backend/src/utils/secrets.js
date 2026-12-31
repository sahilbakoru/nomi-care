// At-rest encryption for BYODB (Bring Your Own Database) connection strings.
//
// AES-256-GCM with a key derived from APP_SECRET (scrypt, fixed salt). The
// ciphertext is stored base64-encoded as `iv || authTag || encrypted`.
//
// Rules: the raw URI never leaves this module unmasked — logs and API responses
// only ever see maskUri() output.
import crypto from 'node:crypto';
import { config } from '../config.js';

const KEY = crypto.scryptSync(
  String(config.app.secret || 'nomi-dev-secret-change-me'),
  'nomi-care-byodb-v1',
  32
);

const IV_LEN = 12;
const TAG_LEN = 16;

export function encryptSecret(plain) {
  const value = String(plain ?? '');
  if (!value) return '';
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

export function decryptSecret(enc) {
  const raw = String(enc ?? '');
  if (!raw) return '';
  const buf = Buffer.from(raw, 'base64');
  if (buf.length <= IV_LEN + TAG_LEN) throw new Error('Stored credential is malformed');
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const data = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// "mongodb+srv://user:pass@cluster0.x.mongodb.net/clinic?retryWrites=true"
//   -> "mongodb+srv://***@cluster0.x.mongodb.net/clinic"
// Scheme + host + db only: credentials, ports and query options (which can carry
// auth tokens) are dropped. Safe for the UI and logs.
export function maskUri(uri) {
  const raw = String(uri ?? '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    const db = u.pathname.replace(/^\//, '');
    const creds = u.username || u.password ? '***@' : '';
    const port = u.port ? `:${u.port}` : '';
    return `${u.protocol}//${creds}${u.hostname}${port}${db ? `/${db}` : ''}`;
  } catch {
    const scheme = raw.split('://')[0] || 'mongodb';
    return `${scheme}://***`;
  }
}
