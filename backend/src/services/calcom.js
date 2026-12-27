// Cal.com v2 wrapper for event types / reschedule slots / bookings.
//
// Event types are addressed by NUMERIC ID (preferred — e.g. CALCOM_EVENT_TYPE_RESCHEDULE=297906).
// A slug is still accepted as a legacy fallback. With no CALCOM_API_KEY everything is
// mocked deterministically so demos never break, and any real API failure is logged,
// remembered in `lastError`, and falls back to a clearly-flagged mock.
import { config } from '../config.js';

// Cal.com v2 pins a different API version per resource.
export const API_VERSIONS = {
  eventTypes: '2024-06-14',
  slots: '2024-09-04',
  bookings: '2024-08-13',
};

const TIMEZONE = config.calcom.timezone || 'Asia/Kolkata';
const BOOKING_FALLBACK_EMAIL = 'patient@example.com';

// Last real-API failure (never swallowed): surfaced by GET /api/calcom/status and
// in the mock fallback payload so the UI/logs can say WHY we are mocking.
let lastError = '';

function numericId(value) {
  const s = String(value ?? '').trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

// Accepts the raw config value (numeric id or slug) and the logical names used by
// older callers ('reschedule' | 'nurse').
export function resolveEventType(value) {
  const byKind = {
    reschedule: config.calcom.eventTypeReschedule,
    nurse: config.calcom.eventTypeNurse,
  };
  const rawValue =
    value === undefined || value === null || value === ''
      ? byKind.reschedule
      : (byKind[value] ?? value);
  const raw = String(rawValue ?? '').trim();
  const id = numericId(raw);
  return { raw, id: id || null, slug: id ? '' : raw };
}

export function getCalcomStatus() {
  const apiKeyPresent = Boolean(config.calcom.apiKey);
  const reschedule = resolveEventType('reschedule');
  const nurse = resolveEventType('nurse');
  return {
    configured: apiKeyPresent,
    apiKeyPresent,
    eventTypeReschedule: reschedule.raw,
    eventTypeRescheduleId: reschedule.id, // numeric id, or null when a slug is configured
    eventTypeNurse: nurse.raw,
    eventTypeNurseId: nurse.id,
    timezone: TIMEZONE,
    username: config.calcom.username || '',
    attendeeEmail: resolveAttendeeEmail(),
    apiVersions: API_VERSIONS,
    lastError,
  };
}

// Attendee email for bookings: the patient's own address when known, otherwise the
// configured CALCOM_ATTENDEE_EMAIL, otherwise the documented placeholder.
// (Cal.com rejects undeliverable domains such as example.com with HTTP 400.)
export function resolveAttendeeEmail(patientEmail = '') {
  return (
    String(patientEmail || '').trim() ||
    String(config.calcom.attendeeEmail || '').trim() ||
    BOOKING_FALLBACK_EMAIL
  );
}

export function clearCalcomLastError() {
  lastError = '';
}

const MOCK_SLOT_TIMES = [
  { hour: 9, minute: 0, label: 'Tomorrow 9:00 AM' },
  { hour: 11, minute: 30, label: 'Tomorrow 11:30 AM' },
  { hour: 15, minute: 0, label: 'Tomorrow 3:00 PM' },
];

function dateInTimeZone(date, timeZone) {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function offsetInTimeZone(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    }).formatToParts(date);
    const raw = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+05:30';
    return raw.replace('GMT', '') || '+00:00';
  } catch {
    return '+05:30';
  }
}

function pad(n) {
  return String(n).padStart(2, '0');
}

// Deterministic mock slots: tomorrow 09:00 / 11:30 / 15:00 in the configured TZ.
export function mockSlots(limit = 3) {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const ymd = dateInTimeZone(tomorrow, TIMEZONE);
  const offset = offsetInTimeZone(tomorrow, TIMEZONE);

  return MOCK_SLOT_TIMES.slice(0, Math.max(1, Math.min(limit, MOCK_SLOT_TIMES.length))).map((s) => ({
    slotIso: `${ymd}T${pad(s.hour)}:${pad(s.minute)}:00${offset}`,
    label: s.label,
    mock: true,
  }));
}

export function labelForSlot(slotIso) {
  try {
    return new Date(slotIso).toLocaleString('en-IN', {
      timeZone: TIMEZONE,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return String(slotIso);
  }
}

// One fetch helper: always sends Authorization + the endpoint's cal-api-version.
async function calFetch(path, { apiVersion = API_VERSIONS.bookings, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://api.cal.com${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.calcom.apiKey}`,
        'cal-api-version': apiVersion,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    // Keep the raw body text: it is what we log when the real API rejects us.
    const bodyText = await res.text().catch(() => '');
    let data = {};
    if (bodyText) {
      try {
        data = JSON.parse(bodyText);
      } catch {
        data = {};
      }
    }
    return { ok: res.ok, status: res.status, data, bodyText };
  } finally {
    clearTimeout(timer);
  }
}

// Records + logs a real API failure. Never swallowed: a scoped log line, the
// generic "[calcom] real API failed:" line, and `lastError` for the status API.
function fail(scope, status, bodyText, err) {
  const body = bodyText || (err && err.message) || '';
  console.error(`[calcom] ${scope} error`, status || 'network_error', body);
  console.error('[calcom] real API failed:', status || 'network_error', body);
  lastError = `${scope}: ${
    status
      ? `HTTP ${status} ${String(body || '').slice(0, 200)}`.trim()
      : err?.message || 'request failed'
  }`;
  return lastError;
}

// Mock slots + the reason we fell back to them (kept on every slot).
function mockFallback(limit, warning) {
  return mockSlots(limit).map((s) => ({
    ...s,
    mock: true,
    warning,
    ...(lastError ? { error: lastError } : {}),
  }));
}

// Cal.com v2 returns { status:'success', data: { '2026-12-28': [{ start: '...' }] } }.
// Parsed defensively: arrays of strings/objects, alternate keys, bare day maps.
export function flattenSlots(payload) {
  const out = [];
  const source = payload?.data ?? payload;
  const days = Array.isArray(source) ? source : Object.values(source || {});

  for (const entries of days) {
    const list = Array.isArray(entries) ? entries : entries ? [entries] : [];
    for (const entry of list) {
      const raw = typeof entry === 'string' ? entry : (entry?.start ?? entry?.time ?? entry?.slot);
      if (!raw) continue;
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) continue;
      out.push({
        // Keep Cal.com's own start string (it carries the correct offset).
        slotIso: String(raw),
        label: labelForSlot(parsed.toISOString()),
        mock: false,
      });
    }
  }

  return out;
}


// Returns [{ slotIso, label, mock }]. Never throws: on any API problem the failure
// is logged, remembered as lastError, and we fall back to deterministic mock slots.
export async function getRescheduleSlots({ limit = 3, eventType = 'reschedule' } = {}) {
  const wanted = Math.max(1, Number(limit) || 3);

  // No key configured: mock by design, nothing failed.
  if (!config.calcom.apiKey) return mockSlots(wanted);

  const { id: eventTypeId, slug } = resolveEventType(eventType);
  const start = new Date();
  const end = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);

  // One rule: an id when we have one, otherwise the legacy slug + owner username.
  const query = new URLSearchParams({
    start: start.toISOString(),
    end: end.toISOString(),
    timeZone: TIMEZONE,
  });

  if (eventTypeId) {
    query.set('eventTypeId', String(eventTypeId));
  } else if (slug) {
    query.set('eventTypeSlug', slug);
    if (config.calcom.username) query.set('username', config.calcom.username);
  } else {
    lastError =
      'slots: no event type configured (set CALCOM_EVENT_TYPE_RESCHEDULE to a numeric id)';
    console.error('[calcom] slots error', 'config', lastError);
    return mockFallback(wanted, 'Cal.com event type not configured; showing mock slots');
  }

  let status = 0;
  let bodyText = '';

  try {
    const res = await calFetch(`/v2/slots?${query.toString()}`, {
      apiVersion: API_VERSIONS.slots,
      method: 'GET',
    });
    status = res.status;
    bodyText = res.bodyText;

    if (!res.ok) {
      fail('slots', status, bodyText);
      return mockFallback(wanted, `Cal.com API error ${status}; showing mock slots`);
    }

    const slots = flattenSlots(res.data);
    if (!slots.length) {
      fail('slots', status, bodyText || '(no slots in response)');
      return mockFallback(wanted, 'Cal.com returned no slots; showing mock slots');
    }

    // Real success — clear any previous failure.
    lastError = '';
    slots.sort((a, b) => new Date(a.slotIso) - new Date(b.slotIso));
    return slots.slice(0, wanted);
  } catch (err) {
    fail('slots', status, bodyText, err);
    return mockFallback(wanted, `Cal.com unavailable (${err.message}); showing mock slots`);
  }
}

// GET /v2/event-types (cal-api-version 2024-06-14) — the account's real event
// types (ids + slugs + titles), used to configure the numeric ids above.
export async function getEventTypes() {
  if (!config.calcom.apiKey) {
    return {
      ok: false,
      mock: true,
      status: 0,
      error: 'CALCOM_API_KEY is not configured',
      eventTypes: [],
      raw: null,
    };
  }

  let status = 0;
  let bodyText = '';

  try {
    const res = await calFetch('/v2/event-types', {
      apiVersion: API_VERSIONS.eventTypes,
      method: 'GET',
    });
    status = res.status;
    bodyText = res.bodyText;

    if (!res.ok) {
      fail('event-types', status, bodyText);
      return { ok: false, mock: false, status, error: lastError, eventTypes: [], raw: null };
    }

    lastError = '';
    const list = Array.isArray(res.data?.data)
      ? res.data.data
      : Array.isArray(res.data)
        ? res.data
        : [];
    return { ok: true, mock: false, status, eventTypes: list, raw: res.data };
  } catch (err) {
    fail('event-types', status, bodyText, err);
    return { ok: false, mock: false, status, error: lastError, eventTypes: [], raw: null };
  }
}


function mockBooking({ slotIso, eventType, patientName, warning = '', error = '' }) {
  const id = `MOCK_BOOKING_${Date.now()}`;
  return {
    ok: true,
    mock: true,
    id,
    uid: id,
    slotIso,
    eventType,
    patientName: patientName || '',
    label: labelForSlot(slotIso),
    // Never a real URL — the UI/email label it as a mock instead of linking it.
    link: `https://cal.com/mock/booking/${id}`,
    ...(warning ? { warning } : {}),
    ...(error ? { error } : {}),
  };
}

export async function createBooking({
  eventType,
  slotIso,
  patientName = '',
  patientEmail = '',
  patientPhone = '',
  notes = '',
  mockOnly = false,
} = {}) {
  const resolved = resolveEventType(eventType);
  const slot = slotIso || mockSlots(1)[0].slotIso;
  const typeLabel = resolved.raw || 'reschedule';

  // No key (or explicit mock): deterministic mock booking, nothing failed.
  if (!config.calcom.apiKey || mockOnly) {
    const booking = mockBooking({ slotIso: slot, eventType: typeLabel, patientName });
    console.log(
      `\n[CALCOM MOCK] booking ${booking.id} · ${typeLabel} · ${booking.slotIso} (${booking.label}) for ${
        patientName || 'patient'
      }\n`
    );
    return booking;
  }

  if (!resolved.id && !resolved.slug) {
    lastError = 'booking: no event type configured (set CALCOM_EVENT_TYPE_RESCHEDULE to a numeric id)';
    console.error('[calcom] booking error', 'config', lastError);
    const fallback = mockBooking({
      slotIso: slot,
      eventType: typeLabel,
      patientName,
      warning: 'Cal.com event type not configured; mock booking created',
      error: lastError,
    });
    return fallback;
  }

  // v2 payload: numeric eventTypeId (preferred) or slug + owner username.
  const body = {
    ...(resolved.id
      ? { eventTypeId: resolved.id }
      : { eventTypeSlug: resolved.slug, ...(config.calcom.username ? { username: config.calcom.username } : {}) }),
    start: slot,
    attendee: {
      name: patientName || 'Patient',
      email: resolveAttendeeEmail(patientEmail),
      timeZone: TIMEZONE,
      language: 'en',
      ...(patientPhone ? { phoneNumber: patientPhone } : {}),
    },
    metadata: {
      source: 'nomi-care',
      patientPhone: patientPhone || '',
      ...(notes ? { notes } : {}),
    },
  };

  let status = 0;
  let bodyText = '';

  try {
    const res = await calFetch('/v2/bookings', {
      apiVersion: API_VERSIONS.bookings,
      method: 'POST',
      body: JSON.stringify(body),
    });
    status = res.status;
    bodyText = res.bodyText;

    if (!res.ok) {
      fail('booking', status, bodyText);
      const fallback = mockBooking({
        slotIso: slot,
        eventType: typeLabel,
        patientName,
        warning: `Cal.com API error ${status}; mock booking created`,
        error: lastError,
      });
      console.warn(`[calcom] booking fell back to MOCK ${fallback.id} (HTTP ${status})`);
      return fallback;
    }

    // { status:'success', data: { id, uid, start, end, meetingUrl?, location? … } }
    const payload = res.data?.data ?? res.data ?? {};
    const id = String(payload.id ?? payload.uid ?? `CAL_BOOKING_${Date.now()}`);
    const uid = String(payload.uid ?? payload.id ?? id);
    const locationValue =
      typeof payload.location === 'string' ? payload.location : payload.location?.value || '';
    const link =
      payload.meetingUrl ||
      payload.meeting_url ||
      payload.url ||
      locationValue ||
      `https://cal.com/booking/${uid}`;

    lastError = '';
    return {
      ok: true,
      mock: false,
      id,
      uid,
      url: link,
      link,
      slotIso: slot,
      eventType: typeLabel,
      eventTypeId: resolved.id,
      label: labelForSlot(slot),
      attendeeEmail: body.attendee.email,
    };
  } catch (err) {
    fail('booking', status, bodyText, err);
    const fallback = mockBooking({
      slotIso: slot,
      eventType: typeLabel,
      patientName,
      warning: `Cal.com unavailable (${err.message}); mock booking created`,
      error: lastError,
    });
    console.warn(`[calcom] booking fell back to MOCK ${fallback.id} (${err.message})`);
    return fallback;
  }
}

