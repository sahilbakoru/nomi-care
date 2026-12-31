// Patient ingestion: Google Sheets CSV → Patient + Call rows.
//
//   normalizeGoogleSheetUrl(url)  → canonical CSV export URL
//   fetchSheetCsv(url)            → CSV text (15s timeout, clear HTTP errors)
//   parseCsvText(csvText)         → row objects (normalized headers + __variables)
//   buildPatientAndCallFromRow()  → { patient, call, skipped, reason }
//
// Consent is enforced here: a row without consent never becomes a queued call.
import { Scenario } from '../models/Scenario.js';
import { parseCsv } from '../batch/csv.js';
import { normalizePhone } from '../utils/phone.js';
import { findOrCreatePatientByPhone } from './patientMemory.js';

import { resolveModel } from './tenantDb.js';

const Call = resolveModel('Call');

// Columns that have a first-class meaning. Everything else lands in __variables.
export const STANDARD_COLUMNS = [
  'name',
  'phone',
  'email',
  'scenario',
  'reason',
  'procedure',
  'test_name',
  'caregiver_name',
  'caregiver_phone',
  'language',
  'consent',
];

const SHEET_ID_RE = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/;

// Accepts any docs.google.com/spreadsheets URL (edit / view / pubhtml / export)
// and returns the CSV export URL. Already-CSV URLs pass through untouched.
export function normalizeGoogleSheetUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) throw new Error('sheetUrl is required');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('sheetUrl is not a valid URL');
  }
  if (!/(^|\.)docs\.google\.com$/i.test(parsed.hostname)) {
    throw new Error('sheetUrl must be a docs.google.com/spreadsheets link');
  }

  // Already an export/CSV link → use as-is.
  const format = parsed.searchParams.get('format');
  const output = parsed.searchParams.get('output');
  if (format === 'csv' || output === 'csv' || /\/export$/i.test(parsed.pathname)) {
    if (!parsed.searchParams.has('format') && /\/export$/i.test(parsed.pathname)) {
      parsed.searchParams.set('format', 'csv');
    }
    return parsed.toString();
  }

  const match = parsed.pathname.match(SHEET_ID_RE);
  // "Publish to web" links look like /spreadsheets/d/e/2PACX-…/pubhtml and have
  // their own CSV endpoint: /spreadsheets/d/e/<token>/pub?output=csv
  const published = parsed.pathname.match(/\/spreadsheets\/d\/e\/([a-zA-Z0-9-_]+)/);
  if (published && !match) {
    return `https://docs.google.com/spreadsheets/d/e/${published[1]}/pub?output=csv`;
  }
  if (!match) throw new Error('Could not find a spreadsheet id in that URL');

  const id = match[1];
  const gid = parsed.searchParams.get('gid');
  // A published sheet keeps its gid when we can see one.
  const isPub = parsed.pathname.includes('pubhtml') || parsed.pathname.includes('/pub');
  if (isPub && gid) return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`;
  return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv`;
}

export async function fetchSheetCsv(sheetUrl) {
  const url = normalizeGoogleSheetUrl(sheetUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`Failed to fetch sheet: HTTP ${res.status}`);
    const text = await res.text();
    if (/^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
      throw new Error(
        'Google returned an HTML page instead of CSV — share the sheet with "Anyone with the link" (viewer) or publish it to the web.'
      );
    }
    return text;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Failed to fetch sheet: timed out after 15s');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeHeader(h) {
  return String(h ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

// CSV text → array of row objects. First row = headers (trimmed, lowercased,
// spaces → underscores). Non-standard columns are also collected in __variables.
export function parseCsvText(csvText) {
  const rows = parseCsv(csvText);
  if (!rows.length) return [];

  const headers = rows[0].map(normalizeHeader);
  const dataRows = rows.slice(1);

  return dataRows
    .map((cells) => {
      const row = {};
      const extra = {};
      headers.forEach((header, i) => {
        if (!header) return;
        const value = String(cells[i] ?? '').trim();
        row[header] = value;
        if (!STANDARD_COLUMNS.includes(header) && value) extra[header] = value;
      });
      // Friendly header aliases (Patient Name / Mobile / Contact …).
      if (!row.name) row.name = row.patient_name || row.patient || row.full_name || '';
      if (!row.phone) {
        row.phone =
          row.phone_number || row.mobile || row.mobile_number || row.contact || row.whatsapp || '';
      }
      row.__variables = extra;
      return row;
    })
    .filter((row) =>
      Object.entries(row).some(([key, value]) => key !== '__variables' && String(value ?? '').trim())
    );
}

// "yes" / "true" / "1" → true; "no" / "false" / "0" → false; missing → default.
export function parseConsent(value, { defaultValue = false } = {}) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  const v = String(value).trim().toLowerCase();
  if (['yes', 'true', '1', 'y'].includes(v)) return true;
  if (['no', 'false', '0', 'n'].includes(v)) return false;
  return defaultValue;
}

// Builds (or reuses) the Patient for one row and queues its Call.
//
// Returns { patient, call, skipped, reason, scenarioKey }:
//   skipped=false               → call.status='queued'
//   skipped=true, skipped_no_consent → consent missing, call is recorded but never dialled
//   skipped=true, unknown_scenario   → call recorded as failed so the clinic sees why
export async function buildPatientAndCallFromRow(
  row = {},
  { clinicKey = 'demo-clinic', source = 'csv', batchId = null, defaultScenario = 'post_surgery', consentDefault = false } = {}
) {
  const name = String(row.name ?? '').trim() || 'Unknown';
  const phone = normalizePhone(row.phone) || 'not-provided';
  const scenarioKey = String(row.scenario || row.scenarioKey || defaultScenario || 'post_surgery').trim();
  const language = String(row.language || '').trim();
  const consentGiven = parseConsent(row.consent, { defaultValue: consentDefault });

  // Extra columns (surgery_date, ward, doctor, …) + the two first-class ones.
  const variables = {
    ...(row.__variables && typeof row.__variables === 'object' ? row.__variables : {}),
    ...(row.procedure ? { procedure: String(row.procedure) } : {}),
    ...(row.test_name ? { test_name: String(row.test_name) } : {}),
  };

  const patient = await findOrCreatePatientByPhone({
    name,
    phone,
    language: language || 'en-IN',
    caregiverName: row.caregiver_name || row.caregiverName || '',
    caregiverPhone: row.caregiver_phone || row.caregiverPhone || '',
    consentGiven,
    verified: true,
  });

  // Enrich the patient record (email / source / clinic / variables).
  let dirty = false;
  const email = String(row.email ?? '').trim();
  if (email && patient.email !== email) {
    patient.email = email;
    dirty = true;
  }
  if (patient.source !== source) {
    patient.source = source;
    dirty = true;
  }
  if (patient.clinicKey !== clinicKey) {
    patient.clinicKey = clinicKey;
    dirty = true;
  }
  const mergedVars = { ...(patient.variables || {}), ...variables };
  if (Object.keys(mergedVars).length && JSON.stringify(mergedVars) !== JSON.stringify(patient.variables || {})) {
    patient.variables = mergedVars;
    dirty = true;
  }
  if (dirty) await patient.save();

  const scenarioExists = await Scenario.exists({ key: scenarioKey, active: true });
  const auditEvents = [{ type: 'ingested', payload: { source, row }, ts: new Date() }];

  let status = 'queued';
  let skipReason = '';

  if (!scenarioExists) {
    status = 'failed';
    skipReason = `Unknown scenario: ${scenarioKey}`;
    auditEvents.push({ type: 'import_failed', payload: { reason: skipReason, row, source }, ts: new Date() });
  } else if (!consentGiven) {
    status = 'skipped_no_consent';
    skipReason = 'Consent not given';
    auditEvents.push({
      type: 'skipped_no_consent',
      payload: { reason: skipReason, source, row },
      ts: new Date(),
    });
  }

  const call = await Call.create({
    batchId: batchId || null,
    patientId: patient._id,
    scenarioKey,
    status,
    reason: String(row.reason ?? '').trim(),
    language: language || patient.preferredLanguage || 'en-IN',
    variables,
    outcome: skipReason ? status : '',
    auditEvents,
  });

  return {
    patient,
    call,
    skipped: status !== 'queued',
    reason: skipReason,
    scenarioKey,
  };
}

