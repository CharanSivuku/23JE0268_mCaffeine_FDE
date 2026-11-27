// Display-only mirror of the server's money parsing (the server recomputes everything).
// Commas only as thousands separators (Indian 1,24,500 or Western 124,500).
export const hasValidGrouping = (n) =>
  !n.includes(',') || /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/.test(n) || /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(n);

export function toPaise(input) {
  if (input === null || input === undefined) return null;
  const stripped = String(input).trim().replace(/^(?:₹|rs\.?|inr)\s*/i, '').replace(/\s/g, '');
  if (!hasValidGrouping(stripped)) return null;
  const cleaned = stripped.replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

export function lineTotalPaise(quantity, unitPricePaise) {
  const raw = String(quantity ?? '').trim();
  if (!hasValidGrouping(raw)) return null;
  const q = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(q) || q <= 0 || unitPricePaise === null) return null;
  return Math.round((Math.round(q * 1000) * unitPricePaise) / 1000);
}
