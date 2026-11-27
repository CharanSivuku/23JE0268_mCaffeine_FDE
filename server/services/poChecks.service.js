// Business checks for a PO. They run on the server before submit (and on demand
// for the form), whatever the browser sent. Tolerance is ₹1 (100 paise).
import { lineTotalPaise } from '../utils/money.js';

export const TOLERANCE_PAISE = 100;

/**
 * @param {object} header  { poNumber, poDate, vendorName, documentTotalPaise }
 * @param {object[]} lineItems  [{ quantity, unitPricePaise, lineTotalPaise }]
 * @returns {{ ok: boolean, errors: {field: string, message: string}[], warnings: string[],
 *            calculatedTotalPaise: number, totalsMatch: boolean | null, lineItemsChecked: boolean }}
 */
export function runPoChecks(header, lineItems = []) {
  const errors = [];
  const warnings = [];
  const err = (field, message) => errors.push({ field, message });

  // 1. Required fields
  if (!header.poNumber) err('poNumber', 'PO number is required.');
  if (!header.poDate) err('poDate', 'PO date is required.');
  if (!header.vendorName) err('vendorName', 'Vendor name is required.');
  if (header.documentTotalPaise === null || header.documentTotalPaise === undefined) {
    err('documentTotal', 'PO total is required.');
  } else if (header.documentTotalPaise <= 0) {
    err('documentTotal', 'PO total must be more than zero.');
  }

  // 2 + 3. Valid numbers and line maths
  let calculatedTotalPaise = 0;
  lineItems.forEach((li, i) => {
    const p = `lineItems.${i}`;
    const qtyOk = typeof li.quantity === 'number' && li.quantity > 0;
    const priceOk = Number.isSafeInteger(li.unitPricePaise) && li.unitPricePaise > 0;
    if (!qtyOk) err(`${p}.quantity`, `Line ${i + 1}: quantity must be positive.`);
    if (!priceOk) err(`${p}.unitPrice`, `Line ${i + 1}: unit price must be positive.`);
    if (qtyOk && priceOk) {
      const expected = lineTotalPaise(li.quantity, li.unitPricePaise);
      if (Math.abs(expected - li.lineTotalPaise) > TOLERANCE_PAISE) {
        err(`${p}.lineTotal`, `Line ${i + 1}: quantity × unit price is ${formatInr(expected)}, but the line total says ${formatInr(li.lineTotalPaise)}.`);
      }
    }
    calculatedTotalPaise += Number.isSafeInteger(li.lineTotalPaise) ? li.lineTotalPaise : 0;
  });

  // 4. PO maths
  let totalsMatch = null;
  let differencePaise = null; // document total minus sum of line totals
  const lineItemsChecked = lineItems.length > 0;
  if (!lineItemsChecked) {
    warnings.push('Line items not checked: this PO has no line items.');
  } else if (Number.isSafeInteger(header.documentTotalPaise)) {
    differencePaise = header.documentTotalPaise - calculatedTotalPaise;
    totalsMatch = Math.abs(differencePaise) <= TOLERANCE_PAISE;
    if (!totalsMatch) {
      err(
        'documentTotal',
        `Line items add up to ${formatInr(calculatedTotalPaise)}, but the PO total says ${formatInr(header.documentTotalPaise)}: a difference of ${formatInr(Math.abs(differencePaise))}.`,
      );
    }
  }

  return { ok: errors.length === 0, errors, warnings, calculatedTotalPaise, totalsMatch, differencePaise, lineItemsChecked, tolerancePaise: TOLERANCE_PAISE };
}

// ₹1,24,500.00 (Indian digit grouping), from integer paise.
export function formatInr(paise) {
  if (!Number.isSafeInteger(paise)) return '—';
  const rupees = Math.trunc(Math.abs(paise) / 100);
  const ps = String(Math.abs(paise) % 100).padStart(2, '0');
  const s = String(rupees);
  const grouped = s.length > 3 ? `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${s.slice(-3)}` : s;
  return `${paise < 0 ? '-' : ''}₹${grouped}.${ps}`;
}
