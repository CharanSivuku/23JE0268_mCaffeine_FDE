// Display-only mirror of the server's money parsing (the server recomputes everything).
export function toPaise(input) {
  if (input === null || input === undefined) return null;
  const cleaned = String(input).trim().replace(/^(?:₹|rs\.?|inr)\s*/i, '').replace(/[,\s]/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

export function lineTotalPaise(quantity, unitPricePaise) {
  const q = Number(String(quantity ?? '').replace(/,/g, ''));
  if (!Number.isFinite(q) || q <= 0 || unitPricePaise === null) return null;
  return Math.round((Math.round(q * 1000) * unitPricePaise) / 1000);
}
