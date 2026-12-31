// Bring-Your-Own-Database (BYODB) routing layer.
//
// PHI models (Patient, Call, Batch, Escalation, WebhookLog) follow the clinic's
// storage mode; everything else (Scenario/agents, ClinicSettings) always lives in
// the default Nomi database.
//
// The rest of the app keeps importing a model-shaped object — `resolveModel()`
// returns a proxy that resolves the real Mongoose model on every call, so no call
// site has to know which database is active.
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';
import { ClinicSettings } from '../models/ClinicSettings.js';
import { registerPatientModel, patientSchema } from '../models/Patient.js';
import { registerCallModel, callSchema } from '../models/Call.js';
import { registerBatchModel, batchSchema } from '../models/Batch.js';
import { registerEscalationModel, escalationSchema } from '../models/Escalation.js';
import { registerWebhookLogModel, webhookLogSchema } from '../models/WebhookLog.js';
import { decryptSecret, maskUri } from '../utils/secrets.js';

export const DEFAULT_CLINIC_KEY = 'demo-clinic';

// The five collections that hold patient data and may live in the clinic's DB.
const TENANT_MODELS = {
  Patient: { schema: patientSchema, register: registerPatientModel },
  Call: { schema: callSchema, register: registerCallModel },
  Batch: { schema: batchSchema, register: registerBatchModel },
  Escalation: { schema: escalationSchema, register: registerEscalationModel },
  WebhookLog: { schema: webhookLogSchema, register: registerWebhookLogModel },
};

// ── per-request clinic context ────────────────────────────────────────────────
const als = new AsyncLocalStorage();

export function runWithClinicKey(clinicKey, fn) {
  return als.run({ clinicKey: clinicKey || DEFAULT_CLINIC_KEY }, fn);
}

export function currentClinicKey() {
  return als.getStore()?.clinicKey || DEFAULT_CLINIC_KEY;
}

// ── connection caches ─────────────────────────────────────────────────────────
const hashUri = (uri) => crypto.createHash('sha256').update(String(uri)).digest('hex');

// uriHash -> Connection (pooled, reused across switches)
const tenantConnections = new Map();
// clinicKey -> { mode, conn (null = default), error }
const routeCache = new Map();

// Registers the five PHI schemas on a tenant connection (idempotent — each
// register*Model() reuses an existing registration).
export function registerTenantModels(conn) {
  for (const { register } of Object.values(TENANT_MODELS)) register(conn);
  return conn;
}

async function connectTenant(uri) {
  const key = hashUri(uri);
  const cached = tenantConnections.get(key);
  if (cached && cached.readyState === 1) return cached;

  const conn = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await conn.asPromise();
    registerTenantModels(conn);
    tenantConnections.set(key, conn);
    return conn;
  } catch (err) {
    await conn.close().catch(() => {});
    throw err;
  }
}

// Never let a driver error message leak a connection string.
function safeError(err) {
  const msg = String(err?.message || err || 'Connection failed');
  return msg.replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, (m) => maskUri(m)).slice(0, 300);
}

// ── settings ──────────────────────────────────────────────────────────────────
export async function getSettings(clinicKey = DEFAULT_CLINIC_KEY) {
  const key = String(clinicKey || DEFAULT_CLINIC_KEY);
  const existing = await ClinicSettings.findOne({ clinicKey: key });
  if (existing) return existing;
  try {
    return await ClinicSettings.create({ clinicKey: key });
  } catch {
    // Concurrent create — the unique index rejected one of them.
    return (await ClinicSettings.findOne({ clinicKey: key })) || ClinicSettings.hydrate({ clinicKey: key });
  }
}

// ── connection test (used by the Settings page) ───────────────────────────────
export async function testConnection(uri) {
  const raw = String(uri || '').trim();
  if (!/^mongodb(\+srv)?:\/\//i.test(raw)) {
    return { ok: false, error: 'URI must start with mongodb:// or mongodb+srv://' };
  }
  let conn;
  try {
    conn = mongoose.createConnection(raw, { serverSelectionTimeoutMS: 8000 });
    await conn.asPromise();
    await conn.db.admin().ping();
    return { ok: true, error: '' };
  } catch (err) {
    return { ok: false, error: safeError(err) };
  } finally {
    if (conn) await conn.close().catch(() => {});
  }
}

// ── routing ───────────────────────────────────────────────────────────────────
// Resolves the clinic's storage mode into a live connection. Any failure falls
// back to the default database (so calls never crash) and is recorded on the
// settings document.
export async function refreshRoute(clinicKey = DEFAULT_CLINIC_KEY) {
  const key = String(clinicKey || DEFAULT_CLINIC_KEY);
  const settings = await getSettings(key);

  if (settings.mode !== 'clinic' || !settings.clinicMongoUriEnc) {
    const route = { mode: 'default', conn: null, error: '', fallback: false };
    routeCache.set(key, route);
    return route;
  }

  try {
    const uri = decryptSecret(settings.clinicMongoUriEnc);
    const conn = await connectTenant(uri);
    const route = { mode: 'clinic', conn, error: '', fallback: false };
    routeCache.set(key, route);
    return route;
  } catch (err) {
    const message = safeError(err);
    console.error(
      `[tenant] clinic database unavailable for "${key}" — falling back to the default DB: ${message}`
    );
    const route = { mode: 'default', conn: null, error: message, fallback: true };
    routeCache.set(key, route);
    await ClinicSettings.updateOne(
      { clinicKey: key },
      {
        $set: {
          lastTestStatus: 'failed',
          lastTestError: message,
          lastTestedAt: new Date(),
          updatedAt: new Date(),
        },
      }
    ).catch(() => {});
    return route;
  }
}

// Async lookup used by routers/services that want the connection itself.
export async function getConnection(clinicKey = DEFAULT_CLINIC_KEY) {
  const key = String(clinicKey || DEFAULT_CLINIC_KEY);
  const cached = routeCache.get(key);
  const route = cached || (await refreshRoute(key));
  return route.conn || mongoose.connection;
}

// Sync lookup used by the model facade (route cache is warmed at boot and after
// every settings change, so this never needs to await).
//
// Runtime guard: if a clinic connection that *was* live has dropped, we fall back
// to the default database for this operation (and log + record it once) instead
// of letting the call crash. As soon as the clinic connection is ready again the
// traffic returns to it automatically.
export function connectionFor(clinicKey = currentClinicKey()) {
  const key = String(clinicKey || DEFAULT_CLINIC_KEY);
  const route = routeCache.get(key);
  if (!route || !route.conn) return mongoose.connection;

  if (route.conn.readyState === 1) {
    if (route.degraded) {
      route.degraded = false;
      route.fallback = false;
    }
    return route.conn;
  }

  markRuntimeFailure(key, route);
  return mongoose.connection;
}

const RUNTIME_FAILURE_MSG =
  'clinic database connection lost — using the default DB until it is reachable again';

function markRuntimeFailure(key, route) {
  if (route.degraded) return;
  route.degraded = true;
  route.fallback = true;
  route.error = RUNTIME_FAILURE_MSG;
  console.error(`[tenant] ${key}: ${RUNTIME_FAILURE_MSG}`);
  ClinicSettings.updateOne(
    { clinicKey: key },
    {
      $set: {
        lastTestStatus: 'failed',
        lastTestError: RUNTIME_FAILURE_MSG,
        lastTestedAt: new Date(),
        updatedAt: new Date(),
      },
    }
  ).catch(() => {});
}


export async function getModel(name, clinicKey = currentClinicKey()) {
  const spec = TENANT_MODELS[name];
  if (!spec) throw new Error(`Not a tenant model: ${name}`);
  const conn = await getConnection(clinicKey);
  return spec.register(conn);
}

// Model-shaped proxy: every property access resolves against the connection that
// is active for this clinic *right now*, so switching storage mode takes effect
// without reloading any module.
export function resolveModel(name, clinicKey) {
  const spec = TENANT_MODELS[name];
  if (!spec) throw new Error(`Not a tenant model: ${name}`);

  const bound = () => {
    const conn = connectionFor(clinicKey || currentClinicKey());
    return spec.register(conn);
  };

  return new Proxy(
    {},
    {
      get(_target, prop) {
        const model = bound();
        const value = model[prop];
        return typeof value === 'function' ? value.bind(model) : value;
      },
      has(_target, prop) {
        return prop in bound();
      },
    }
  );
}

// ── lifecycle ─────────────────────────────────────────────────────────────────
export async function initTenantRouting() {
  await getSettings(DEFAULT_CLINIC_KEY);
  const all = await ClinicSettings.find({}).lean();
  for (const s of all) await refreshRoute(s.clinicKey);
  const info = await storageInfo(DEFAULT_CLINIC_KEY);
  console.log(
    `[tenant] PHI storage: ${
      info.mode === 'clinic' ? `clinic database (${info.uriMasked})` : 'default Nomi database'
    }`
  );
  return info;
}

export function forgetRoute(clinicKey = DEFAULT_CLINIC_KEY) {
  routeCache.delete(String(clinicKey || DEFAULT_CLINIC_KEY));
}

export async function storageInfo(clinicKey = DEFAULT_CLINIC_KEY) {
  const key = String(clinicKey || DEFAULT_CLINIC_KEY);
  const settings = await getSettings(key);
  const hasUri = Boolean(settings.clinicMongoUriEnc);

  let uriMasked = '';
  if (hasUri) {
    try {
      uriMasked = maskUri(decryptSecret(settings.clinicMongoUriEnc));
    } catch {
      uriMasked = '(stored credential unreadable — re-save the URI)';
    }
  }

  const route = routeCache.get(key);
  return {
    clinicKey: key,
    mode: settings.mode,
    hasUri,
    uriMasked,
    lastTestStatus: settings.lastTestStatus || '',
    lastTestError: settings.lastTestError || '',
    lastTestedAt: settings.lastTestedAt || null,
    // What requests are actually using right now (clinic conn vs default conn).
    activeConnection: route ? (route.conn ? 'clinic' : 'default') : 'unknown',
    fallbackActive: Boolean(route && route.fallback),
  };
}

