// Display helpers. Money arrives as integer paise; dates as ISO YYYY-MM-DD.

export function formatInr(paise) {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—';
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = String(Math.trunc(abs / 100));
  const ps = String(abs % 100).padStart(2, '0');
  const grouped = rupees.length > 3 ? `${rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${rupees.slice(-3)}` : rupees;
  return `${neg ? '-' : ''}₹${grouped}.${ps}`;
}

/** paise -> "124500.00" for an editable input. */
export function paiseToInput(paise) {
  if (paise === null || paise === undefined) return '';
  return `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}

/** "2026-11-15" -> "15-11-2026" */
export function formatDate(iso) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

export function formatDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatQty(q) {
  return Number(q).toLocaleString('en-IN', { maximumFractionDigits: 3 });
}
