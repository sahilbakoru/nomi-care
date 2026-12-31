import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  config,
  logConfigSummary,
  isTwilioConfigured,
  isDeepSeekConfigured,
} from './config.js';
import { connectDB } from './db.js';
import { seedScenarios } from './scenarios/index.js';
import { Scenario } from './models/Scenario.js';
import { callsRouter } from './callsRouter.js';
import { simulatorRouter } from './simulatorRouter.js';
import { batchesRouter } from './batchesRouter.js';
import { patientsRouter } from './patientsRouter.js';
import { calcomRouter } from './calcomRouter.js';
import { agentsRouter } from './agentsRouter.js';
import { ingestionRouter } from './ingestionRouter.js';
import { settingsRouter } from './settingsRouter.js';
import { sseRouter } from './sseRouter.js';
import { actionRouter } from './actionRouter.js';
import { getCalcomStatus } from './services/calcom.js';
import {
  DEFAULT_CLINIC_KEY,
  initTenantRouting,
  runWithClinicKey,
  storageInfo,
} from './services/tenantDb.js';
import { attachWebSocketServer } from './wsServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');

const app = express();

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false }));
// CSV uploads may be posted as raw text/csv (no JSON wrapper).
app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }));

app.use(express.static(publicDir));

// Every request runs inside a clinic context so PHI models resolve to the right
// database (BYODB). Single-clinic installs always use the default clinic key.
app.use((req, _res, next) => {
  const key =
    req.get('x-clinic-key') ||
    (req.query && req.query.clinicKey) ||
    (req.body && req.body.clinicKey) ||
    DEFAULT_CLINIC_KEY;
  runWithClinicKey(String(key), next);
});

app.get('/', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));

app.get('/health', async (_req, res) => {
  const calcom = getCalcomStatus();
  let storage = { mode: 'default', activeConnection: 'default', fallbackActive: false };
  try {
    const info = await storageInfo(DEFAULT_CLINIC_KEY);
    storage = {
      mode: info.mode,
      activeConnection: info.activeConnection,
      fallbackActive: info.fallbackActive,
    };
  } catch {
    /* health must never fail because of storage lookups */
  }
  res.json({
    ok: true,
    ts: new Date().toISOString(),
    storage,
    twilioConfigured: isTwilioConfigured(),
    twilioTrialMode: config.twilio.trialMode,
    deepseekConfigured: isDeepSeekConfigured(),
    simulatorReady: true,
    channels: {
      email: config.emailEnabled,
      slack: config.slackEnabled,
      calcom: config.calcomEnabled,
    },
    // Cal.com config + the last real-API failure (empty string when healthy).
    calcom: {
      configured: calcom.configured,
      apiKeyPresent: calcom.apiKeyPresent,
      lastError: calcom.lastError,
    },
  });
});

// Every active agent: built-in templates first, then clinic agents (newest first).
// The simulator + batch dropdowns read this list, so custom agents show up there.
app.get('/api/scenarios', async (_req, res) => {
  try {
    const scenarios = await Scenario.find({ active: true }).lean();
    scenarios.sort((a, b) => {
      if (Boolean(a.isTemplate) !== Boolean(b.isTemplate)) return a.isTemplate ? -1 : 1;
      return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
    });
    res.json(scenarios);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.use(callsRouter);
app.use(simulatorRouter);
app.use(batchesRouter);
app.use(patientsRouter);
app.use(calcomRouter);
app.use(agentsRouter);
app.use(ingestionRouter);
app.use(settingsRouter);
app.use(actionRouter);
app.use(sseRouter);

app.use((err, _req, res, _next) => {
  console.error('[express] unhandled error:', err.message);
  res.status(500).json({ ok: false, error: err.message });
});

async function main() {
  logConfigSummary();
  await connectDB();
  // Warm the BYODB route cache (clinic DB when configured, default DB otherwise).
  await initTenantRouting();
  await seedScenarios();

  const server = http.createServer(app);
  attachWebSocketServer(server, app);

  server.listen(config.port, () => {
    console.log(`[server] listening on http://localhost:${config.port}`);
    console.log(
      `[server] Twilio: ${
        isTwilioConfigured()
          ? 'connected (real calls available)'
          : 'not configured (simulator + mock SMS)'
      }`
    );
  });
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
