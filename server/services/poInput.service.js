import { parseDateToIso } from '../utils/dates.js';
import { hasValidGrouping, lineTotalPaise, toPaise } from '../utils/money.js';
import { badRequest } from '../utils/httpError.js';

export const MAX_LINE_ITEMS = 200;

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());

function parseQuantity(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' && !hasValidGrouping(String(v).trim())) return null; // "1,5" is not 15
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6) return null; // > 3 decimals
  return n;
}

/**
 * Turns a request body into PO fields. Only whitelisted fields are read, so a
 * client can never set status, createdBy, decidedBy or similar by sending them.
 * Throws 400 with per-field messages when a provided value cannot be understood.
 *
 * @param {object} body
 * @param {{ partial: boolean }} opts  partial=true for PATCH (absent fields stay unchanged)
 * @returns {{ header: object, lineItems: object[] | undefined }}
 */
export function parsePoInput(body, { partial }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('Send the PO as a JSON object.');
  }
  const errors = {};
  const header = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  if (has('poNumber') || !partial) {
    const v = str(body.poNumber);
    if (!v) errors.poNumber = 'PO number is required.';
    else if (v.length > 64) errors.poNumber = 'PO number is too long (max 64 characters).';
    else header.poNumber = v;
  }

  if (has('poDate')) {
    const raw = str(body.poDate);
    if (!raw) header.poDate = null;
    else {
      const parsed = parseDateToIso(raw);
      if (!parsed) errors.poDate = 'Enter a valid date (DD-MM-YYYY).';
      else header.poDate = parsed;
    }
  }

  if (has('vendorName')) {
    const v = str(body.vendorName);
    if (v.length > 200) errors.vendorName = 'Vendor name is too long (max 200 characters).';
    else header.vendorName = v || null;
  }

  if (has('documentTotal')) {
    const raw = body.documentTotal;
    if (raw === null || str(raw) === '') header.documentTotalPaise = null;
    else {
      const p = toPaise(raw);
      if (p === null) errors.documentTotal = 'Enter the PO total as an amount, e.g. 124500.00.';
      else header.documentTotalPaise = p;
    }
  }

  let lineItems;
  if (has('lineItems')) {
    if (!Array.isArray(body.lineItems)) {
      errors.lineItems = 'Line items must be a list.';
    } else if (body.lineItems.length > MAX_LINE_ITEMS) {
      errors.lineItems = `A PO can have at most ${MAX_LINE_ITEMS} line items.`;
    } else {
      lineItems = body.lineItems.map((li, i) => {
        const prefix = `lineItems.${i}`;
        const item = { lineNo: i + 1, sku: str(li?.sku) || null, description: str(li?.description) || null };
        if (item.sku && item.sku.length > 64) errors[`${prefix}.sku`] = 'SKU is too long (max 64).';
        if (item.description && item.description.length > 500) errors[`${prefix}.description`] = 'Description is too long.';

        item.quantity = parseQuantity(li?.quantity);
        if (item.quantity === null) errors[`${prefix}.quantity`] = 'Quantity must be a positive number (max 3 decimals).';

        item.unitPricePaise = toPaise(li?.unitPrice);
        if (item.unitPricePaise === null || item.unitPricePaise <= 0) {
          errors[`${prefix}.unitPrice`] = 'Unit price must be a positive amount.';
        }

        if (li?.lineTotal === undefined || li?.lineTotal === null || str(li.lineTotal) === '') {
          // Not given (manual entry): use quantity x unit price.
          item.lineTotalPaise =
            item.quantity !== null && item.unitPricePaise ? lineTotalPaise(item.quantity, item.unitPricePaise) : null;
        } else {
          item.lineTotalPaise = toPaise(li.lineTotal);
          if (item.lineTotalPaise === null) errors[`${prefix}.lineTotal`] = 'Line total must be an amount.';
        }
        return item;
      });
    }
  }

  if (Object.keys(errors).length) {
    throw badRequest('Some fields are invalid.', { fields: errors });
  }
  return { header, lineItems };
}
