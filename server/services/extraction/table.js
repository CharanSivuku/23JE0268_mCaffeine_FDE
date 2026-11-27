// Level 2: line-item table extraction from the text layer.
//
// 1. Find the table header row by its column labels (SKU / Item Code, Description /
//    Particulars, Qty / Quantity, Unit Price / Rate, Amount / Line Total / Value, Sr.).
// 2. Assign every text piece of the following rows to the column under whose
//    header it sits (overlap first, nearest centre as fallback).
// 3. A row with numbers in the qty/price/amount columns starts a new item. A row
//    with text ONLY in the description column, directly below an item, is a
//    wrapped description line. Anything else (notes, page headers, footers) is
//    ignored. A totals row ("PO TOTAL", "Grand Total", "Sub Total"…) ends the table.
// 4. Each cell is parsed strictly. Unreadable cells become null with an issue;
//    nothing is guessed or "corrected", even when the row's maths does not add up.
import { lineTotalPaise, toPaise } from '../../utils/money.js';

const COLUMN_LABELS = [
  ['serial', /^(sr\.?\s*(no\.?)?|s\.?\s*no\.?|sl\.?\s*(no\.?)?|#)$/i],
  ['sku', /^(sku|item\s*code|product\s*code|code|part\s*(no\.?|#)|article(\s*no\.?)?|hsn\s*\/?\s*sku)$/i],
  ['description', /^(description|item\s*description|particulars|product(\s*name)?|item(\s*name)?|material|goods)$/i],
  ['quantity', /^(qty\.?|quantity|qnty|units?|nos\.?)$/i],
  ['unitPrice', /^(unit\s*price|price|rate|unit\s*rate|price\s*\/\s*unit|unit\s*cost|rate\s*\(.*\))$/i],
  ['lineTotal', /^(amount|line\s*total|total|value|net\s*amount|total\s*amount|amount\s*\(.*\))$/i],
];
const TOTAL_ROW = /^(po\s*total|p\.o\.\s*total|grand\s*total|sub\s*-?\s*total|total(\s*(amount|value|payable))?|net\s*(total|amount|payable)|order\s*total)\b/i;
const END_ROW = /^(terms|authori[sz]ed|signature|declaration|for\s+pep)/i; // notes/remarks do NOT end the table
const SKU_SHAPE = /^[A-Za-z0-9][A-Za-z0-9\-/._]{1,31}$/;

function classifyHeaderCell(text) {
  const t = text.replace(/[:.]+$/, '').trim();
  return COLUMN_LABELS.find(([, re]) => re.test(t))?.[0] ?? null;
}

/** A header row has a quantity column, a money column and an item column. */
function detectHeader(row) {
  const cols = [];
  for (const p of row.pieces) {
    const key = classifyHeaderCell(p.text);
    if (key && !cols.some((c) => c.key === key)) cols.push({ key, x0: p.x, x1: p.end });
  }
  const has = (k) => cols.some((c) => c.key === k);
  const ok = has('quantity') && (has('unitPrice') || has('lineTotal')) && (has('description') || has('sku'));
  return ok ? cols.sort((a, b) => a.x0 - b.x0) : null;
}

function assignColumn(piece, cols) {
  const center = (piece.x + piece.end) / 2;
  let best = null;
  let bestOverlap = 0;
  for (const c of cols) {
    const overlap = Math.min(piece.end, c.x1) - Math.max(piece.x, c.x0);
    if (overlap > bestOverlap) [best, bestOverlap] = [c, overlap];
  }
  if (best) return best.key;
  return cols.reduce((a, c) => (Math.abs((c.x0 + c.x1) / 2 - center) < Math.abs((a.x0 + a.x1) / 2 - center) ? c : a)).key;
}

function cellsOf(row, cols) {
  const cells = {};
  for (const p of row.pieces) {
    const key = assignColumn(p, cols);
    cells[key] = cells[key] ? `${cells[key]} ${p.text}` : p.text;
  }
  return cells;
}

// Quantity: a plain number, optionally with thousands separators and a unit ("500 pcs").
function parseQuantity(text) {
  const m = /^(\d{1,3}(?:,\d{2,3})*|\d+)(?:\.(\d{1,3}))?(?:\s*[A-Za-z.]{1,6})?$/.exec(text.trim());
  if (!m) return null;
  const n = Number(`${m[1].replace(/,/g, '')}${m[2] ? `.${m[2]}` : ''}`);
  return n > 0 ? n : null;
}
const parseMoney = (text) => {
  const p = toPaise(text.replace(/\s*\/-\s*$/, '').trim());
  return p !== null && p > 0 ? p : null;
};
const looksNumeric = (t) => /\d/.test(t ?? '') && /^[\s₹A-Za-z.,\d/-]*$/.test(t) && /^\s*(₹|rs\.?|inr)?\s*[\d,]/i.test(t ?? '');

/**
 * @returns {{ found: boolean, columns: string[], items: object[], warnings: string[], ended: string|null }}
 */
export function extractLineItems(pages) {
  const items = [];
  const warnings = [];
  let cols = null;
  let ended = null;
  let lastItemRow = null; // { pageIndex, y, gap } of the last item row, for wrap detection

  pages.forEach((page, pageIndex) => {
    if (ended) return;
    let inTable = false;
    for (const row of page.rows) {
      if (ended) break;
      const header = detectHeader(row);
      if (header) {
        // First header, or the header repeated on a continuation page.
        cols = header;
        inTable = true;
        lastItemRow = null;
        continue;
      }
      if (!cols) continue;
      const firstText = row.pieces[0]?.text ?? '';
      if (TOTAL_ROW.test(firstText) || row.pieces.some((p) => TOTAL_ROW.test(p.text) && /:\s*$|total\s*:/i.test(p.text))) {
        ended = 'total_row';
        break;
      }
      if (END_ROW.test(firstText)) {
        ended = 'footer';
        break;
      }
      const cells = cellsOf(row, cols);
      const numericCols = ['quantity', 'unitPrice', 'lineTotal'].filter((k) => looksNumeric(cells[k]));

      if (numericCols.length >= 2 || (numericCols.length === 1 && (cells.sku || cells.description))) {
        if (!inTable) inTable = true; // continuation page without a repeated header
        items.push(buildItem(cells, items.length + 1, cols));
        lastItemRow = { pageIndex, y: row.y };
        continue;
      }

      // A wrapped description line sits entirely in the description column and starts
      // at (or right of) its left edge; a note that starts under the SKU column does not.
      const descCol = cols.find((c) => c.key === 'description');
      const onlyDescription =
        Object.keys(cells).every((k) => k === 'description') && descCol && row.pieces.every((p) => p.x >= descCol.x0 - 6);
      const prev = items.at(-1);
      const closeBelow = lastItemRow && lastItemRow.pageIndex === pageIndex && lastItemRow.y - row.y > 0 && lastItemRow.y - row.y <= 18;
      if (onlyDescription && prev && closeBelow) {
        // Wrapped description: append, keep reading wraps below this line too.
        prev.description = prev.description ? `${prev.description} ${cells.description}` : cells.description;
        prev.raw.description = prev.description;
        lastItemRow = { pageIndex, y: row.y };
        continue;
      }
      if (inTable && items.length) {
        warnings.push(`Ignored text inside the table: "${row.pieces.map((p) => p.text).join(' ').slice(0, 80)}"`);
      }
    }
  });

  if (cols && !items.length) warnings.push('A line-item table header was found, but no item rows could be read.');
  return { found: Boolean(cols), columns: cols ? cols.map((c) => c.key) : [], items, warnings, ended };
}

function buildItem(cells, lineNo, cols) {
  const issues = [];
  const raw = {
    sku: cells.sku ?? null,
    description: cells.description ?? null,
    quantity: cells.quantity ?? null,
    unitPrice: cells.unitPrice ?? null,
    lineTotal: cells.lineTotal ?? null,
  };
  const has = (k) => cols.some((c) => c.key === k);

  let sku = null;
  if (raw.sku) {
    if (SKU_SHAPE.test(raw.sku)) sku = raw.sku;
    else issues.push({ field: 'sku', message: `SKU "${raw.sku}" does not look like a code` });
  }
  const quantity = raw.quantity ? parseQuantity(raw.quantity) : null;
  if (quantity === null) issues.push({ field: 'quantity', message: raw.quantity ? `Quantity "${raw.quantity}" could not be read` : 'Quantity missing' });
  const unitPricePaise = raw.unitPrice ? parseMoney(raw.unitPrice) : null;
  if (unitPricePaise === null) {
    issues.push({ field: 'unitPrice', message: raw.unitPrice ? `Unit price "${raw.unitPrice}" could not be read` : has('unitPrice') ? 'Unit price missing' : 'No unit price column' });
  }
  const lineTotal = raw.lineTotal ? parseMoney(raw.lineTotal) : null;
  if (lineTotal === null) {
    issues.push({ field: 'lineTotal', message: raw.lineTotal ? `Line total "${raw.lineTotal}" could not be read` : has('lineTotal') ? 'Line total missing' : 'No line total column' });
  }
  if (quantity !== null && unitPricePaise !== null && lineTotal !== null && Math.abs(lineTotalPaise(quantity, unitPricePaise) - lineTotal) > 100) {
    // Reported, not corrected: the user decides which number is wrong.
    issues.push({ field: 'lineTotal', message: 'Quantity × unit price does not match the printed line total' });
  }
  return {
    lineNo,
    sku,
    description: raw.description,
    quantity,
    unitPricePaise,
    lineTotalPaise: lineTotal,
    raw,
    issues,
  };
}
