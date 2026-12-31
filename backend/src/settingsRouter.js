// Storage settings — the Bring Your Own Database (BYODB) toggle.
//
//   GET  /api/settings/storage        → current mode + masked URI + test status
//   POST /api/settings/storage/test   → try a connection (body.uri or the stored one)
//   POST /api/settings/storage/save   → { mode: "default"|"clinic", uri? }
//   POST /api/settings/storage/reset  → back to the default DB, forget the URI
//
// The raw MongoDB URI is never returned by any endpoint and never logged.
import express from 'express';
import { encryptSecret, decryptSecret, maskUri } from './utils/secrets.js';
import {
  DEFAULT_CLINIC_KEY,
  getSettings,
  initTenantRouting,
  refreshRoute,
  storageInfo,
  testConnection,
} from './services/tenantDb.js';

export const settingsRouter = express.Router();

const MODES = ['default', 'clinic'];

const clinicKeyOf = (req) =>
  String(req.body?.clinicKey || req.query?.clinicKey || DEFAULT_CLINIC_KEY);

// Public shape — never includes the URI or its credentials.
async function payload(clinicKey) {
  const info = await storageInfo(clinicKey);
  return { ok: true, ...info };
}

async function recordTest(settings, result) {
  settings.lastTestedAt = new Date();
  settings.lastTestStatus = result.ok ? 'ok' : 'failed';
  settings.lastTestError = result.ok ? '' : String(result.error || 'Connection failed').slice(0, 300);
  settings.updatedAt = new Date();
  await settings.save();
}

// ── GET /api/settings/storage ────────────────────────────────────────────────
settingsRouter.get('/api/settings/storage', async (req, res) => {
  try {
    res.json(await payload(clinicKeyOf(req)));
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/settings/storage/test ──────────────────────────────────────────
settingsRouter.post('/api/settings/storage/test', async (req, res) => {
  try {
    const clinicKey = clinicKeyOf(req);
    const settings = await getSettings(clinicKey);

    let uri = String(req.body?.uri || '').trim();
    if (!uri && settings.clinicMongoUriEnc) {
      try {
        uri = decryptSecret(settings.clinicMongoUriEnc);
      } catch {
        uri = '';
      }
    }
    if (!uri) {
      return res.status(400).json({ ok: false, error: 'Paste a MongoDB connection string first.' });
    }

    const result = await testConnection(uri);
    await recordTest(settings, result);
    console.log(
      `[storage] connection test → ${result.ok ? 'ok' : `failed (${result.error})`} · ${maskUri(uri)}`
    );

    res.status(result.ok ? 200 : 400).json({
      ...(await payload(clinicKey)),
      ...result,
      // Which host was tested — masked, the raw URI never leaves the server.
      testedUriMasked: maskUri(uri),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/settings/storage/save ──────────────────────────────────────────
settingsRouter.post('/api/settings/storage/save', async (req, res) => {
  try {
    const clinicKey = clinicKeyOf(req);
    const mode = String(req.body?.mode || '').trim();
    if (!MODES.includes(mode)) {
      return res.status(400).json({ ok: false, error: 'mode must be "default" or "clinic"' });
    }

    const settings = await getSettings(clinicKey);
    const providedUri = String(req.body?.uri || '').trim();

    if (mode === 'clinic') {
      // A previously stored URI can be reused when the field is left empty.
      let uri = providedUri;
      if (!uri && settings.clinicMongoUriEnc) {
        try {
          uri = decryptSecret(settings.clinicMongoUriEnc);
        } catch {
          uri = '';
        }
      }
      if (!uri) {
        return res
          .status(400)
          .json({ ok: false, error: 'A MongoDB connection string is required for Clinic DB mode.' });
      }

      const result = await testConnection(uri);
      await recordTest(settings, result);
      if (!result.ok) {
        console.error(`[storage] save blocked — connection test failed: ${result.error}`);
        const info = await payload(clinicKey);
        return res.status(400).json({
          ...info,
          ok: false,
          error: `Connection failed: ${result.error}`,
        });
      }

      settings.mode = 'clinic';
      settings.clinicMongoUriEnc = encryptSecret(uri);
      await settings.save();
      const route = await refreshRoute(clinicKey);
      console.log(
        `[storage] mode=clinic saved · uri=${(await storageInfo(clinicKey)).uriMasked} · live=${
          route.conn ? 'clinic' : 'default(fallback)'
        }`
      );
      return res.json(await payload(clinicKey));
    }

    // Default mode: keep the encrypted URI around for a quick switch back.
    settings.mode = 'default';
    await settings.save();
    await refreshRoute(clinicKey);
    console.log('[storage] mode=default saved (PHI goes to the default Nomi database)');
    res.json(await payload(clinicKey));
  } catch (err) {
    console.error('[storage] save error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── POST /api/settings/storage/reset ─────────────────────────────────────────
settingsRouter.post('/api/settings/storage/reset', async (req, res) => {
  try {
    const clinicKey = clinicKeyOf(req);
    const settings = await getSettings(clinicKey);
    settings.mode = 'default';
    settings.clinicMongoUriEnc = '';
    settings.lastTestedAt = null;
    settings.lastTestStatus = '';
    settings.lastTestError = '';
    settings.updatedAt = new Date();
    await settings.save();
    await initTenantRouting();
    console.log('[storage] reset → default database');
    res.json(await payload(clinicKey));
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// (ClinicSettings itself is only touched through services/tenantDb.js.)
