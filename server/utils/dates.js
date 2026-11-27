// Calendar dates are kept as ISO strings (YYYY-MM-DD). Input is day-month-year.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function isRealDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/**
 * Accepts 2026-11-15, 15-11-2026, 15/11/2026, 15.11.2026, 15 Nov 2026, 15-Nov-2026.
 * Returns "YYYY-MM-DD", or null when the value is not a real date.
 */
export function parseDateToIso(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim();
  let m;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    return isRealDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) {
    const [d, mo, y] = [+m[1], +m[2], +m[3]];
    return isRealDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  if ((m = /^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-,]+(\d{4})$/.exec(s))) {
    const name = m[2].toLowerCase();
    const mo = MONTHS[name] ?? MONTHS[name.slice(0, 3)];
    const [d, y] = [+m[1], +m[3]];
    return mo && isRealDate(y, mo, d) ? iso(y, mo, d) : null;
  }
  return null;
}
