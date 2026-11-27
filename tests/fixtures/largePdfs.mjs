// Near-limit PDFs for runtime checks (time/memory) of extraction.
import { makePdf } from './makePdf.mjs';

/** Text-heavy: a long PO whose table runs over many pages, just under 5 MB. */
export function bigTablePdf(targetBytes = 4.8 * 1024 * 1024) {
  const header = [[50, 800, 'SKU'], [110, 800, 'Description'], [350, 800, 'Qty'], [410, 800, 'Unit Price'], [500, 800, 'Amount']];
  const pages = [];
  let n = 0;
  let size = 0;
  while (size < targetBytes) {
    const lines = pages.length === 0
      ? [[240, 830, 'PURCHASE ORDER', 14], [50, 815, 'PO Number : PO-BIG-1'], [350, 815, 'PO Date : 15-11-2026'], [50, 805, 'Vendor : Bulk Supplies'], ...header.map(([x, , t]) => [x, 790, t])]
      : [...header]; // a fresh copy per page
    for (let y = 770; y > 40; y -= 14) {
      n++;
      lines.push([50, y, `SK-${n}`], [110, y, `Bulk item number ${n} assorted pack`], [350, y, '10'], [410, y, '1.00'], [500, y, '10.00']);
    }
    pages.push(lines);
    size = makePdf(pages, { pages: true }).length;
  }
  pages.at(-1).push([300, 25, `PO TOTAL : ${(n * 10).toLocaleString('en-IN')}.00`]);
  return { pdf: makePdf(pages, { pages: true }), items: n, pageCount: pages.length };
}

/** A one-page PO padded with ~4.9 MB of binary data (like an embedded scan image). */
export function paddedPdf() {
  return makePdf(
    [[240, 800, 'PURCHASE ORDER', 14], [50, 770, 'PO Number : PO-PAD-1'], [350, 770, 'PO Date : 15-11-2026'], [50, 755, 'Vendor : ABC Industries'],
      [50, 700, 'SKU'], [110, 700, 'Description'], [350, 700, 'Qty'], [410, 700, 'Unit Price'], [500, 700, 'Amount'],
      [50, 680, 'MC-001'], [110, 680, 'Body Wash 200ml'], [350, 680, '500'], [410, 680, '120.00'], [500, 680, '60,000.00'],
      [300, 640, 'PO TOTAL : 60,000.00']],
    { padBytes: Math.floor(4.9 * 1024 * 1024) },
  );
}
