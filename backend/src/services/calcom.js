// Cal.com v2 wrapper for reschedule slots / bookings.
// With no CALCOM_API_KEY everything is mocked deterministically so demos never break.
import { config } from '../config.js';

const CAL_API_VERSION = '2024-08-13';
const TIMEZONE = config.calcom.timezone || 'Asia/Kolkata';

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

async function calFetch(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://api.cal.com${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.calcom.apiKey}`,
        'cal-api-version': CAL_API_VERSION,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

// Returns [{ slotIso, label, mock }]. Never throws: on any API problem we log the
// error and fall back to deterministic mock slots (flagged with warning).
export async function getRescheduleSlots({ limit = 3 } = {}) {
  const wanted = Math.max(1, Number(limit) || 3);

  if (!config.calcom.apiKey) return mockSlots(wanted);

  const start = new Date();
  const end = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);

  try {
    const query = new URLSearchParams({
      eventTypeSlug: config.calcom.eventTypeReschedule,
      start: start.toISOString(),
      end: end.toISOString(),
      timeZone: TIMEZONE,
    });
    const { ok, status, data } = await calFetch(`/v2/slots?${query.toString()}`, { method: 'GET' });
    if (!ok) throw new Error(data?.message || `Cal.com slots error ${status}`);

    // v2 shape: { status:'success', data: { '2026-12-27': [{ start: '...' }, ...] } }
    const days = data?.data && typeof data.data === 'object' ? data.data : {};
    const slots = [];
    for (const entries of Object.values(days)) {
      const list = Array.isArray(entries) ? entries : [];
      for (const entry of list) {
        const iso = typeof entry === 'string' ? entry : entry?.start || entry?.time || entry?.slot;
        if (!iso) continue;
        const parsed = new Date(iso);
        if (Number.isNaN(parsed.getTime())) continue;
        slots.push({
          slotIso: parsed.toISOString(),
          label: labelForSlot(parsed.toISOString()),
          mock: false,
        });
      }
    }
    if (!slots.length) throw new Error('Cal.com returned no slots');

    slots.sort((a, b) => new Date(a.slotIso) - new Date(b.slotIso));
    return slots.slice(0, wanted);
  } catch (err) {
    console.error('[calcom] slots error:', err.message, '-> falling back to mock slots');
    return mockSlots(wanted).map((s) => ({
      ...s,
      warning: `Cal.com unavailable (${err.message}); showing mock slots`,
    }));
  }
}

function mockBooking({ slotIso, eventType, patientName }) {
  const id = `MOCK_BOOKING_${Date.now()}`;
  return {
    ok: true,
    mock: true,
    id,
    slotIso,
    eventType,
    patientName: patientName || '',
    label: labelForSlot(slotIso),
    link: `https://cal.com/mock/booking/${id}`,
  };
}

export async function createBooking({
  eventType,
  slotIso,
  patientName = '',
  patientPhone = '',
  notes = '',
  mockOnly = false,
} = {}) {
  const type = eventType || config.calcom.eventTypeReschedule;
  const slot = slotIso || mockSlots(1)[0].slotIso;

  if (!config.calcom.apiKey || mockOnly) {
    const booking = mockBooking({ slotIso: slot, eventType: type, patientName });
    console.log(
      `\n[CALCOM MOCK] booking ${booking.id} · ${type} · ${booking.slotIso} (${booking.label}) for ${
        patientName || 'patient'
      }\n`
    );
    return booking;
  }

  try {
    const { ok, status, data } = await calFetch('/v2/bookings', {
      method: 'POST',
      body: JSON.stringify({
        eventTypeSlug: type,
        start: slot,
        timeZone: TIMEZONE,
        attendee: {
          name: patientName || 'Patient',
          email: config.notify.nurseEmail,
          phoneNumber: patientPhone || undefined,
          timeZone: TIMEZONE,
        },
        metadata: { notes: notes || '', source: 'nomi-care' },
      }),
    });

    if (!ok) {
      const error = data?.message || data?.error || `Cal.com booking error ${status}`;
      console.error('[calcom] booking failed:', error);
      return { ok: false, mock: false, error, slotIso: slot, eventType: type };
    }

    const payload = data?.data || {};
    const id = String(payload.id || payload.uid || `CAL_BOOKING_${Date.now()}`);
    return {
      ok: true,
      mock: false,
      id,
      slotIso: slot,
      eventType: type,
      label: labelForSlot(slot),
      link: payload.meetingUrl || payload.location || `https://cal.com/booking/${payload.uid || id}`,
    };
  } catch (err) {
    console.error('[calcom] booking error:', err.message);
    return { ok: false, mock: false, error: err.message, slotIso: slot, eventType: type };
  }
}

