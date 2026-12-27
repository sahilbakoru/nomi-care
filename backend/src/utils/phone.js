// Lightweight phone helpers — no external libraries.
//
// normalizePhone() is deliberately forgiving: it turns anything a human might
// type ("+91 98000 00001", "(98000)-00001", "0091 9800000001", "9800000001")
// into one E.164-like key so the same person maps to one Patient record.

export function normalizePhone(raw) {
  let value = String(raw ?? '').trim();
  if (!value) return '';

  // Strip spaces, dashes, parentheses and dots: "+91 98000-00001" -> "+919800000001"
  value = value.replace(/[\s\-().]/g, '');

  // International access code: 0091... -> +91...
  if (value.startsWith('00')) value = `+${value.slice(2)}`;

  // Indian local forms: 10 digits, or 11 digits with a trunk 0 -> +91
  if (/^\d{10}$/.test(value)) value = `+91${value}`;
  else if (/^0\d{10}$/.test(value)) value = `+91${value.slice(1)}`;

  return value;
}

// Two numbers are the same person when their normalized forms match.
export function samePhone(a, b) {
  const na = normalizePhone(a);
  const nb = normalizePhone(b);
  return Boolean(na) && na === nb;
}
