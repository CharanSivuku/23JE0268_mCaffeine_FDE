import { logger } from '../../utils/logger.js';
import { extractHeaderFields } from './fields.js';
import { extractLineItems } from './table.js';
import { MAX_LINE_ITEMS } from '../poInput.service.js';

const MAX_WARNINGS = 20;
const capWarnings = (list) =>
  list.length > MAX_WARNINGS ? [...list.slice(0, MAX_WARNINGS), `…and ${list.length - MAX_WARNINGS} more similar notes.`] : list;
import { readPdfText } from './pdfText.js';
import { OCR_LIMITS, ocrPdf } from './ocr.js';
import { assessReadability, READABILITY_MESSAGES } from './readability.js';

const REQUIRED = ['poNumber', 'poDate', 'vendorName', 'documentTotal'];
const LABEL = { poNumber: 'PO number', poDate: 'PO date', vendorName: 'Vendor name', documentTotal: 'PO total' };

/** Bump when extraction logic changes, so cached results are not reused across versions. */
export const EXTRACTOR_VERSION = 'v3-ocr';

/**
 * Reads a PO from a PDF. Never throws for a bad document. Order:
 *   1. the PDF's own text layer (L1 header + L2 table);
 *   2. only if that is unusable (no text layer, garbled, nothing recognisable):
 *      OCR of the scanned page image, analysed by the SAME layout/readability/field/table code;
 *   3. otherwise 'unreadable' -> manual entry, nothing filled.
 * status: 'extracted' | 'partial' | 'unreadable'; method: 'text_layer' | 'ocr' | 'none'.
 */
export async function extractPoFromPdf(bytes, { ocr = true } = {}) {
  const started = Date.now();
  let doc;
  try {
    doc = await readPdfText(bytes);
  } catch (err) {
    logger.warn('PDF text extraction failed', { error: err.message });
    return unreadable('parse_error', {});
  }

  const fromText = analyse(doc, 'text_layer');
  if (fromText.ok) return { ...fromText.result, durationMs: Date.now() - started };

  // The text layer failed. OCR is the fallback, never the first choice.
  if (!ocr) return unreadable(fromText.reason, fromText.metrics, fromText.message);
  const scan = await ocrPdf(bytes);
  const ocrInfo = { attempted: scan.outcome !== 'disabled', outcome: scan.ok ? 'read' : scan.outcome, confidence: scan.confidence ?? null, durationMs: scan.durationMs };
  if (!scan.ok) return unreadable(fromText.reason, fromText.metrics, fromText.message, ocrInfo);

  if (scan.confidence < OCR_LIMITS.minConfidence) {
    return unreadable(fromText.reason, fromText.metrics, `${READABILITY_MESSAGES[fromText.reason] ?? fromText.message} OCR was tried, but the scan could not be read reliably (confidence ${scan.confidence}%).`, { ...ocrInfo, outcome: 'low_confidence' });
  }
  const fromOcr = analyse(scan.doc, 'ocr');
  if (!fromOcr.ok) {
    return unreadable(fromText.reason, fromText.metrics, `${READABILITY_MESSAGES[fromText.reason] ?? fromText.message} OCR was tried, but no PO details could be identified in the scan.`, { ...ocrInfo, outcome: 'unrecognised' });
  }
  const r = fromOcr.result;
  return {
    ...r,
    message: `${r.message} These values were read by OCR from a scanned image: check every value against the PDF.`,
    warnings: capWarnings([`Read by OCR (confidence ${scan.confidence}%). Scanned text can contain misread characters.`, ...r.warnings]),
    ocr: ocrInfo,
    textLayer: { reason: fromText.reason },
    durationMs: Date.now() - started,
  };
}

/** Readability + header + table analysis, shared by the text layer and OCR. */
function analyse(doc, method) {
  const readability = assessReadability(doc);
  if (!readability.readable) return { ok: false, reason: readability.reason, metrics: readability.metrics };

  const { fields, conflicts } = extractHeaderFields(doc.pages);
  const table = extractLineItems(doc.pages);
  if (table.items.length > MAX_LINE_ITEMS) {
    // More rows than a PO can hold: say so instead of returning a huge payload
    // (Vercel caps responses at 4.5 MB) or silently keeping only some rows.
    const count = table.items.length;
    table.items = [];
    table.warnings = [`The PDF lists ${count} line items, more than the ${MAX_LINE_ITEMS} a PO can hold here, so no rows were filled. Split the PO or enter the rows by hand.`];
    table.tooMany = count;
  }
  const lineItems = {
    // extracted: every row fully read; partial: some cells unreadable (left empty);
    // not_found: no recognisable table, so nothing is filled.
    status: table.tooMany ? 'too_many' : !table.items.length ? 'not_found' : table.items.some((i) => i.issues.some((x) => x.field !== 'lineTotal' || !/does not match/.test(x.message))) ? 'partial' : 'extracted',
    columns: table.columns,
    items: table.items,
    warnings: capWarnings(table.warnings),
    rowCount: table.tooMany ?? table.items.length,
    calculatedTotalPaise: table.items.reduce((sum, i) => sum + (i.lineTotalPaise ?? 0), 0),
  };
  const found = REQUIRED.filter((f) => fields[f]);
  const missing = REQUIRED.filter((f) => !fields[f]);
  const warnings = [
    ...missing.map((f) => `${LABEL[f]} was not found in the PDF. Please enter it.`),
    ...conflicts.map((f) => `${LABEL[f]} appears more than once with different values, so it was left empty. Please check the PDF.`),
  ];

  if (!found.length) {
    // Readable text but nothing we recognise: treat as unreliable, fill nothing.
    return { ok: false, reason: 'not_a_po', metrics: readability.metrics, message: 'Text was found, but none of the PO fields could be identified. Please enter the details by hand.' };
  }

  return {
    ok: true,
    result: {
      status: missing.length ? 'partial' : 'extracted',
      method,
      message: missing.length
        ? `Read ${found.length} of 4 fields from the PDF. Check them and fill in the rest.`
        : 'All header fields were read from the PDF. Please check them before saving.',
      fields: Object.fromEntries(found.map((f) => [f, fields[f]])),
      lineItems,
      missing,
      warnings: capWarnings(warnings),
      readability: readability.metrics,
    },
  };
}

function unreadable(reason, metrics, message, ocr = { attempted: false, outcome: 'not_needed' }) {
  return {
    status: 'unreadable',
    method: 'none',
    reason,
    ocr,
    message: message ?? READABILITY_MESSAGES[reason],
    fields: {},
    lineItems: { status: 'not_found', columns: [], items: [], warnings: [], calculatedTotalPaise: 0 },
    missing: [...REQUIRED],
    warnings: [],
    readability: metrics,
  };
}
