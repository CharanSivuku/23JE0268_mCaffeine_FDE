// Reads a PDF's text layer with unpdf (a serverless build of Mozilla's pdf.js)
// and rebuilds it into rows and column segments using the item coordinates.
// Plain concatenated text would merge "PO Number : X" and "PO Date : Y" that sit
// on the same row, so we keep the layout.
import { getDocumentProxy } from 'unpdf';

const ROW_TOLERANCE = 3; // points: items within this vertical distance share a row
const COLUMN_GAP = 15; // points: a horizontal gap wider than this starts a new segment

/**
 * @returns {Promise<{ pageCount: number, pages: { rows: { y: number, segments: { x: number, text: string }[] }[] }[], text: string }>}
 */
export async function readPdfText(bytes) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const pages = [];
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      pages.push({ rows: toRows(content.items) });
    }
  } finally {
    await (typeof pdf.destroy === "function" ? pdf.destroy() : pdf.cleanup?.());
  }
  return { pageCount: pages.length, pages, text: pagesToText(pages) };
}

export const pagesToText = (pages) =>
  pages.flatMap((pg) => pg.rows.map((r) => r.segments.map((s) => s.text).join('   '))).join('\n');

function toRows(items) {
  return buildRows(
    items
      .filter((it) => typeof it.str === 'string' && it.str.length)
      .map((it) => ({ x: it.transform[4], y: it.transform[5], w: it.width ?? 0, str: it.str })),
  );
}

/**
 * Shared by the text layer and OCR: positioned words { x, y, w, str } (PDF points,
 * y upwards) -> rows of pieces and column segments.
 */
export function buildRows(pieces, { rowTolerance = ROW_TOLERANCE } = {}) {

  // Group by y (top to bottom), tolerating small baseline differences.
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const piece of pieces) {
    const row = rows.find((r) => Math.abs(r.y - piece.y) <= rowTolerance);
    if (row) row.items.push(piece);
    else rows.push({ y: piece.y, items: [piece] });
  }

  return rows
    .map((row) => {
      row.items.sort((a, b) => a.x - b.x);
      const segments = [];
      let cur = null;
      for (const it of row.items) {
        // Whitespace-only items are ignored: some generators pad between columns
        // with one wide space, which would otherwise glue two columns together.
        // Spacing is re-derived from the gaps between real text instead.
        if (!it.str.trim()) continue;
        const gap = cur ? it.x - cur.end : Infinity;
        if (!cur || gap > COLUMN_GAP) {
          cur = { x: it.x, end: it.x + it.w, text: it.str };
          segments.push(cur);
        } else {
          cur.text += gap > 1 && !cur.text.endsWith(' ') && !it.str.startsWith(' ') ? ` ${it.str}` : it.str;
          cur.end = Math.max(cur.end, it.x + it.w);
        }
      }
      return {
        y: row.y,
        // Individual text pieces (whitespace dropped), for column-by-column table parsing.
        pieces: row.items
          .filter((it) => it.str.trim())
          .map((it) => ({ x: it.x, end: it.x + it.w, text: it.str.replace(/\s+/g, ' ').trim() })),
        segments: segments
          .map((s) => ({ x: s.x, end: s.end, text: s.text.replace(/\s+/g, ' ').trim() }))
          .filter((s) => s.text),
      };
    })
    .filter((r) => r.segments.length);
}
