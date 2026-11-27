// Money is stored as integer paise (1 rupee = 100 paise). Parsing works on the
// decimal string itself, so no floating-point arithmetic touches a stored value.

const MONEY_RE = /^(\d+)(?:\.(\d{1,2}))?$/;

// Commas are only accepted as thousands separators: Indian (1,24,500) or Western
// (124,500). "120,5" (a decimal comma) is rejected instead of becoming 1205.
const GROUPED_INDIAN = /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/;
const GROUPED_WESTERN = /^\d{1,3}(,\d{3})+(\.\d+)?$/;
export function hasValidGrouping(numeric) {
  return !numeric.includes(',') || GROUPED_INDIAN.test(numeric) || GROUPED_WESTERN.test(numeric);
}

/**
 * Parse "₹1,24,500.00", "Rs. 124500", "INR 1,24,500", "124,500" or a number into integer paise.
 * Returns null when the input is not a valid non-negative amount.
 */
export function toPaise(input) {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    input = input.toFixed(2); // a JSON number such as 120.5 -> "120.50"
  }
  const stripped = String(input)
    .trim()
    .replace(/^(?:₹|rs\.?|inr)\s*/i, '')
    .replace(/\s/g, '');
  if (!hasValidGrouping(stripped)) return null;
  const cleaned = stripped.replace(/,/g, '');
  const m = MONEY_RE.exec(cleaned);
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(paise) ? paise : null;
}

/** Integer paise -> "124500.00" (exact, string-based). */
export function paiseToDecimalString(paise) {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * quantity x unit price in paise, rounded half-up to the nearest paisa.
 * Quantity may have up to 3 decimals (e.g. 12.5 kg); it is scaled to an integer first.
 */
export function lineTotalPaise(quantity, unitPricePaise) {
  const milli = Math.round(quantity * 1000);
  return Math.round((milli * unitPricePaise) / 1000);
}

export const isIntegerPaise = (v) => Number.isSafeInteger(v) && v >= 0;
