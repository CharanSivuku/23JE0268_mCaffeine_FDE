// Decides whether a text layer can be trusted BEFORE any field is parsed.
// "Some text came out" is not enough: scans have no (or almost no) text, and
// broken font encodings produce plenty of characters that mean nothing.

// Characters a normal Indian PO is written with.
const EXPECTED = /[A-Za-z0-9\s.,:;/#\-()&@%₹'"+*_|=\[\]]/u;
const SUSPICIOUS = /[�-\u0000-\u0008\u000E-\u001F]/u; // replacement char, private use, control
const PO_WORDS = ['purchase', 'order', 'po', 'p.o', 'vendor', 'supplier', 'date', 'total', 'qty', 'quantity', 'price', 'amount', 'rate', 'sku', 'description', 'item', 'gst', 'gstin'];

export const THRESHOLDS = {
  minCharsPerPage: 40, // fewer visible characters than this per page = scan / image-only
  minExpectedRatio: 0.9, // share of characters from the normal set
  minWordShape: 0.6, // share of alphabetic words that look like words (contain a vowel, not one char repeated)
  minKeywords: 2, // PO vocabulary words that must appear
};

export function assessReadability({ text, pageCount }) {
  const visible = [...text].filter((c) => !/\s/.test(c));
  const chars = visible.length;
  const expected = visible.filter((c) => EXPECTED.test(c)).length;
  const suspicious = visible.filter((c) => SUSPICIOUS.test(c)).length;
  const words = text.toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const wordLike = words.filter((w) => /[aeiouy]/.test(w) && !/^(.)\1+$/.test(w)).length;
  const tokens = new Set(text.toLowerCase().split(/[^a-z.]+/).map((t) => t.replace(/\.$/, '')));
  const keywordHits = PO_WORDS.filter((k) => tokens.has(k)).length;

  const metrics = {
    pageCount,
    chars,
    charsPerPage: pageCount ? Math.round(chars / pageCount) : 0,
    expectedRatio: chars ? +(expected / chars).toFixed(3) : 0,
    suspiciousChars: suspicious,
    wordShapeRatio: words.length ? +(wordLike / words.length).toFixed(3) : 0,
    keywordHits,
  };

  let reason = null;
  if (metrics.charsPerPage < THRESHOLDS.minCharsPerPage) reason = 'no_text_layer';
  else if (metrics.expectedRatio < THRESHOLDS.minExpectedRatio || suspicious > chars * 0.02) reason = 'garbled_text';
  else if (words.length >= 5 && metrics.wordShapeRatio < THRESHOLDS.minWordShape) reason = 'garbled_text';
  else if (keywordHits < THRESHOLDS.minKeywords) reason = 'not_a_po';

  return { readable: reason === null, reason, metrics };
}

export const READABILITY_MESSAGES = {
  no_text_layer: 'This PDF has no usable text layer (it looks like a scan or an image). Please enter the details by hand.',
  garbled_text: 'The text inside this PDF is garbled, so it cannot be read reliably. Please enter the details by hand.',
  not_a_po: 'This PDF has text, but it does not look like a purchase order. Please check the file or enter the details by hand.',
  parse_error: 'This PDF could not be opened for reading. Please enter the details by hand.',
};
