// Tiny RFC4180-ish CSV reader (handles quoted fields and CRLF).
export const CSV_COLUMNS = [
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

export function parseCsv(text = '') {
  const src = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    field = '';
    if (row.some((c) => c.trim() !== '')) rows.push(row.map((c) => c.trim()));
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) endRow();

  return rows;
}

// Returns patient rows. A header row (name,phone,scenario,...) is optional.
export function parsePatientRows(text = '') {
  const rows = parseCsv(text);
  if (!rows.length) return [];

  const header = rows[0].map((h) => h.toLowerCase());
  const hasHeader = header.includes('name') || header.includes('phone');
  const columns = hasHeader ? header : CSV_COLUMNS;
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const idx = new Map(columns.map((c, i) => [c, i]));

  return dataRows
    .map((r) => {
      const get = (key) => {
        const i = idx.get(key);
        if (i === undefined) return '';
        return String(r[i] ?? '').trim();
      };

      // Anything that is not a first-class column becomes a {{variable}} for the
      // agent (surgery_date, ward, doctor, …). procedure / test_name are promoted
      // to first-class fields and kept in the same bag.
      const extra = {};
      columns.forEach((col, i) => {
        const header = String(col || '').trim();
        if (!header || CSV_COLUMNS.includes(header)) return;
        const value = String(r[i] ?? '').trim();
        if (value) extra[header] = value;
      });
      const procedure = get('procedure');
      const testName = get('test_name');
      if (procedure) extra.procedure = procedure;
      if (testName) extra.test_name = testName;

      return {
        name: get('name'),
        phone: get('phone'),
        email: get('email'),
        scenarioKey: get('scenario') || 'post_surgery',
        reason: get('reason'),
        procedure,
        testName,
        caregiverName: get('caregiver_name'),
        caregiverPhone: get('caregiver_phone'),
        language: get('language') || 'en-IN',
        consent: get('consent'),
        variables: extra,
      };
    })
    .filter((r) => r.name || r.phone);
}
