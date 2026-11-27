// Label-anchored field parsers. A value is only returned when it is found next to
// a recognised label AND passes format validation; otherwise the field stays
// empty for manual entry. If two labelled candidates disagree, the field is left
// empty too, because guessing would put a wrong value in front of the user.
import { parseDateToIso } from '../../utils/dates.js';
import { toPaise } from '../../utils/money.js';

const SEP = String.raw`\s*[:\-–]?\s*`;

// Ordered by priority (first match wins within a field).
const LABELS = {
  poNumber: [
    String.raw`purchase\s*order\s*(?:no\.?|number|num\.?|#)`,
    String.raw`p\.?\s*o\.?\s*(?:no\.?|number|num\.?|#)`,
    String.raw`order\s*(?:no\.?|number|#)`,
  ],
  poDate: [String.raw`(?:p\.?\s*o\.?|purchase\s*order|order)\s*date`, String.raw`date\s*of\s*(?:po|order)`, String.raw`dated?`],
  vendorName: [String.raw`vendor\s*name`, String.raw`supplier\s*name`, String.raw`vendor`, String.raw`supplier`],
  documentTotal: [
    String.raw`grand\s*total`,
    String.raw`(?:p\.?\s*o\.?|order)\s*total`,
    String.raw`total\s*(?:amount|value|payable)`,
    String.raw`net\s*(?:total|amount|payable)`,
    String.raw`total`,
  ],
};

// Labels of OTHER boxes that sit next to a field label in boxed layouts
// ("SUPPLIER | DELIVER TO"): never a value.
const OTHER_LABELS = /^(deliver(y)?(\s*(to|address|at))?|ship\s*to|bill\s*to|invoice\s*to|consignee|buyer|currency|payment(\s*terms)?|gstin|address|contact|phone|email|po\s*date|order\s*date|date)\s*:?\s*$/i;
const isLabelOnly = (text) =>
  OTHER_LABELS.test(text.trim()) || Object.values(LABELS).flat().some((l) => new RegExp(String.raw`^(?:${l})\s*[:#.]?\s*$`, 'i').test(text.trim()));

const VALIDATORS = {
  poNumber: (raw) => {
    const v = raw.replace(/\s+/g, '').replace(/[.,;]+$/, '');
    return /^[A-Za-z0-9][A-Za-z0-9\-/_.]{2,40}$/.test(v) && /\d/.test(v) ? { value: v } : null;
  },
  poDate: (raw) => {
    const m = raw.match(/\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\s-]+[A-Za-z]{3,9}\.?[\s-,]+\d{4}/);
    const iso = m && parseDateToIso(m[0]);
    return iso ? { value: iso, raw: m[0] } : null;
  },
  vendorName: (raw) => {
    const v = raw.replace(/^[:\-–\s]+/, '').trim();
    // Must contain letters and must not itself be another label.
    if (!/[A-Za-z]{2}/.test(v) || v.length > 200 || /^(address|gstin|date|po\b)/i.test(v)) return null;
    if (/^[A-Za-z .]{2,30}\s*:/.test(v)) return null; // another "Label : value" cell, not a name
    return { value: v };
  },
  documentTotal: (raw) => {
    const m = raw.match(/(?:₹|rs\.?|inr)?\s*[\d,]+(?:\.\d{1,2})?(?:\s*\/-)?/i);
    if (!m) return null;
    const paise = toPaise(m[0].replace(/\/-$/, '').trim());
    return paise && paise > 0 ? { value: paise, raw: m[0].trim() } : null;
  },
};

/**
 * @param {{ rows: { y: number, segments: { x: number, text: string }[] }[] }[]} pages
 * @returns {{ fields: object, conflicts: string[] }}
 */
export function extractHeaderFields(pages) {
  const candidates = { poNumber: [], poDate: [], vendorName: [], documentTotal: [] };

  for (const page of pages) {
    page.rows.forEach((row, ri) => {
      row.segments.forEach((seg, si) => {
        for (const [field, labels] of Object.entries(LABELS)) {
          labels.some((label, priority) => {
            // "Sub Total" must not be read as the PO total.
            if (field === 'documentTotal' && /sub\s*-?\s*total/i.test(seg.text)) return false;
            // (?![a-z]) rather than \b: labels may end in '#' or '.', where \b does not apply.
            const re = new RegExp(String.raw`^(?:${label})(?![a-z])${SEP}(.*)$`, 'i');
            const m = seg.text.match(re);
            if (!m) return false;
            // Where the value can be: after the label in the same segment; else the
            // next segment on the row (label and value drawn as separate pieces);
            // else the cell directly below (boxed header grids). The first
            // position whose text passes the field's validator wins.
            const options = m[1].trim()
              ? [[m[1].trim(), seg.text]]
              : [row.segments[si + 1], page.rows[ri + 1]?.segments.find((s) => Math.abs(s.x - seg.x) < 25)]
                  .filter((s) => s && !isLabelOnly(s.text))
                  .map((s) => [s.text.replace(/^[:\-–\s]+/, ''), `${seg.text} ${s.text}`]);
            for (const [raw, source] of options) {
              const parsed = VALIDATORS[field](raw);
              if (parsed) {
                candidates[field].push({ ...parsed, priority, source });
                return true;
              }
            }
            return false;
          });
        }
      });
    });
  }

  const fields = {};
  const conflicts = [];
  for (const [field, list] of Object.entries(candidates)) {
    if (!list.length) continue;
    const best = Math.min(...list.map((c) => c.priority));
    const top = list.filter((c) => c.priority === best);
    const distinct = new Set(top.map((c) => String(c.value)));
    if (distinct.size > 1) {
      conflicts.push(field);
      continue;
    }
    const { value, raw, source } = top[0];
    fields[field] = { value, raw: raw ?? String(value), source };
  }
  return { fields, conflicts };
}
