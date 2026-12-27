// Cal.com debug endpoints — tiny, read-only, no side effects on the DB.
import express from 'express';
import { getRescheduleSlots, getCalcomStatus, getEventTypes } from './services/calcom.js';

export const calcomRouter = express.Router();

// GET /api/calcom/status
// { configured, apiKeyPresent, eventTypeReschedule, eventTypeRescheduleId,
//   eventTypeNurse, eventTypeNurseId, timezone, username, apiVersions, lastError }
calcomRouter.get('/api/calcom/status', (_req, res) => {
  res.json({ ok: true, ...getCalcomStatus() });
});

// GET /api/calcom/event-types — the account's real event types
// (cal-api-version 2024-06-14), returned as the raw list from Cal.com.
calcomRouter.get('/api/calcom/event-types', async (_req, res) => {
  try {
    const result = await getEventTypes();
    res.json({
      ok: result.ok,
      mock: result.mock,
      status: result.status || 0,
      error: result.error || '',
      count: result.eventTypes?.length || 0,
      eventTypes: result.eventTypes || [], // raw list: id, slug, title, hidden, …
      raw: result.raw ?? null, // untouched Cal.com payload
      ...getCalcomStatus(),
    });
  } catch (err) {
    res.status(500).json({ ok: false, mock: false, error: err.message, eventTypes: [], raw: null });
  }
});

// GET /api/calcom/slots?limit=3
// Calls getRescheduleSlots() and returns the raw result: the mock flag (true when
// we had to fall back to deterministic mock slots) and any error string.
calcomRouter.get('/api/calcom/slots', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 3, 5));
    const slots = await getRescheduleSlots({ limit });
    const status = getCalcomStatus();
    const mock = slots.length > 0 && slots.every((s) => s.mock);

    res.json({
      ok: true,
      mock,
      // Why we are mocking: the last real API failure (empty when nothing failed).
      error: mock ? status.lastError : '',
      warning: slots.find((s) => s.warning)?.warning || '',
      limit,
      count: slots.length,
      slots, // full raw slots: { slotIso, label, mock, warning?, error? }
      ...status,
    });
  } catch (err) {
    res.status(500).json({ ok: false, mock: false, error: err.message });
  }
});
