import express from 'express';
import { config, logConfigSummary } from './config.js';
import { connectDB } from './db.js';
import { seedScenarios } from './scenarios/index.js';
import { Scenario } from './models/Scenario.js';
import { callsRouter } from './callsRouter.js';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: false })); // <-- needed for Twilio webhooks
app.use(callsRouter);                             // <-- mount Twilio + call routes

app.get('/health', (_req, res) => {
  res.json({ ok: true, ts: new Date().toISOString() });
});

app.get('/api/scenarios', async (_req, res) => {
  try {
    const scenarios = await Scenario.find({ active: true }).lean();
    res.json(scenarios);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function main() {
  logConfigSummary();
  await connectDB();
  await seedScenarios();
  app.listen(config.port, () => {
    console.log(`[server] listening on http://localhost:${config.port}`);
  });
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});