import { logger } from '../../utils/logger.js';
import { extractHeaderFields } from './fields.js';
import { extractLineItems } from './table.js';
import { readPdfText } from './pdfText.js';
import { assessReadability, READABILITY_MESSAGES } from './readability.js';

const REQUIRED = ['poNumber', 'poDate', 'vendorName', 'documentTotal'];
const LABEL = { poNumber: 'PO number', poDate: 'PO date', vendorName: 'Vendor name', documentTotal: 'PO total' };

/**
 * Level 1 extraction: header fields from a digital PDF's text layer.
 * Never throws for a bad document; returns status:
 *   'extracted'  all four fields read
 *   'partial'    readable, some fields not found (left empty for the user)
 *   'unreadable' scan / garbled / not a PO / cannot open -> manual entry, no values
 */
export async function extractPoFromPdf(bytes) {
  const started = Date.now();
  let doc;
  try {
    doc = await readPdfText(bytes);
  } catch (err) {
    logger.warn('PDF text extraction failed', { error: err.message });
    return unreadable('parse_error', {});
  }

  const readability = assessReadability(doc);
  if (!readability.readable) return unreadable(readability.reason, readability.metrics);

  const { fields, conflicts } = extractHeaderFields(doc.pages);
  const table = extractLineItems(doc.pages);
  const lineItems = {
    // extracted: every row fully read; partial: some cells unreadable (left empty);
    // not_found: no recognisable table, so nothing is filled.
    status: !table.items.length ? 'not_found' : table.items.some((i) => i.issues.some((x) => x.field !== 'lineTotal' || !/does not match/.test(x.message))) ? 'partial' : 'extracted',
    columns: table.columns,
    items: table.items,
    warnings: table.warnings,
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
    return unreadable('not_a_po', readability.metrics, 'Text was found, but none of the PO fields could be identified. Please enter the details by hand.');
  }

  return {
    status: missing.length ? 'partial' : 'extracted',
    method: 'text_layer',
    message: missing.length
      ? `Read ${found.length} of 4 fields from the PDF. Check them and fill in the rest.`
      : 'All header fields were read from the PDF. Please check them before saving.',
    fields: Object.fromEntries(found.map((f) => [f, fields[f]])),
    lineItems,
    missing,
    warnings,
    readability: readability.metrics,
    durationMs: Date.now() - started,
  };
}

function unreadable(reason, metrics, message) {
  return {
    status: 'unreadable',
    method: 'none',
    reason,
    message: message ?? READABILITY_MESSAGES[reason],
    fields: {},
    lineItems: { status: 'not_found', columns: [], items: [], warnings: [], calculatedTotalPaise: 0 },
    missing: [...REQUIRED],
    warnings: [],
    readability: metrics,
  };
}
