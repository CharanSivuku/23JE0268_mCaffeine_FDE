// End-to-end: PDF-first PO creation over HTTP with the four provided samples.
// The API must run against a *_test database and a *-test bucket.
// Usage: node --env-file=.env tests/extraction.e2e.mjs [BASE_URL]
import { readFileSync } from 'node:fs';

const BASE = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://localhost:3001';
const SAMPLES = new URL('./fixtures/samples/', import.meta.url);
const PW = process.env.SEED_PASSWORD;
const RUN = `ZZTEST-EX-${Date.now().toString(36).toUpperCase()}`;
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  -> ${extra}` : ''}`); };
const S = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`;

const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
if (!health.database?.name?.endsWith('_test') || !health.storage?.bucket?.endsWith('-test') || !health.storage?.configured) {
  console.error('Refusing to run: need a *_test database and a configured *-test bucket.', JSON.stringify(health));
  process.exit(2);
}
console.log(`Target ${BASE} (db ${health.database.name}, bucket ${health.storage.bucket})`);

async function call(cookie, method, path, body) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
}
const login = async (u) => (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: u, password: PW }) })).headers.get('set-cookie').split(';')[0];

async function intake(cookie, bytes, name) {
  const u = await call(cookie, 'POST', '/pdf-intake/upload-url', { fileName: name, contentType: 'application/pdf', size: bytes.length });
  if (u.status !== 200) return { step: 'upload-url', ...u };
  const put = await fetch(u.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: bytes });
  if (!put.ok) return { step: 'put', status: put.status };
  const x = await call(cookie, 'POST', '/pdf-intake/extract', { key: u.data.key });
  return { step: 'extract', key: u.data.key, ...x };
}
const sample = (n) => readFileSync(new URL(n, SAMPLES));
const vals = (ex) => Object.fromEntries(Object.entries(ex.fields).map(([k, v]) => [k, v.value]));
// Turn extracted fields into the form payload a user would save.
const payload = (ex, extra = {}) => ({
  poNumber: ex.fields.poNumber?.value, poDate: ex.fields.poDate?.value, vendorName: ex.fields.vendorName?.value,
  documentTotal: ex.fields.documentTotal ? (ex.fields.documentTotal.value / 100).toFixed(2) : undefined, ...extra,
});

// What the form sends for extracted rows: empty string where the PDF had nothing readable.
const rowsPayload = (items) => items.map((i) => ({
  sku: i.sku ?? '', description: i.description ?? '',
  quantity: i.quantity == null ? '' : String(i.quantity),
  unitPrice: i.unitPricePaise == null ? '' : (i.unitPricePaise / 100).toFixed(2),
  lineTotal: i.lineTotalPaise == null ? '' : (i.lineTotalPaise / 100).toFixed(2),
}));

const [c1, c2, a1] = await Promise.all(['creator1', 'creator2', 'approver1'].map(login));

console.log('\n== intake permissions and file checks');
expect('no session -> 401', (await call(null, 'POST', '/pdf-intake/upload-url', {})).status === 401);
let r = await call(a1, 'POST', '/pdf-intake/upload-url', { fileName: 'a.pdf', contentType: 'application/pdf', size: 100 });
expect('approver-only user -> 403', r.status === 403, S(r));
r = await intake(c1, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(500, 1)]), 'fake.pdf');
expect('PNG disguised as PDF -> 400 at extract', r.step === 'extract' && r.status === 400, `${r.step} ${S(r)}`);
const c1Key = (await call(c1, 'POST', '/pdf-intake/upload-url', { fileName: 'x.pdf', contentType: 'application/pdf', size: 100 })).data.key;
r = await call(c2, 'POST', '/pdf-intake/extract', { key: c1Key });
expect("creator2 cannot read creator1's intake upload -> 400", r.status === 400, S(r));

console.log('\n== sample_1_digital.pdf (values checked against the document)');
const s1 = await intake(c1, sample('sample_1_digital.pdf'), 'sample_1_digital.pdf');
expect('extracted via text layer', s1.status === 200 && s1.data.extraction.status === 'extracted' && s1.data.extraction.method === 'text_layer', S(s1));
const e1 = s1.data.extraction;
expect('PO-2026-001 / 2026-11-15 / ABC Industries / ₹2,54,200.00', JSON.stringify(vals(e1)) === JSON.stringify({ poNumber: 'PO-2026-001', poDate: '2026-11-15', vendorName: 'ABC Industries', documentTotal: 25420000 }), JSON.stringify(vals(e1)));
expect('raw printed values reported', e1.fields.documentTotal.raw === '₹2,54,200.00' && e1.fields.poDate.raw === '15-11-2026');
const num1 = `${RUN}-S1`;
r = await call(c1, 'POST', '/purchase-orders', payload(e1, { poNumber: num1 }));
const po1 = r.data.purchaseOrder;
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/pdf/confirm`, { key: s1.key, fileName: 'sample_1_digital.pdf' });
expect('intake PDF attached to the new PO', r.status === 200, S(r));
let d = (await call(c1, 'GET', `/purchase-orders/${po1.id}`)).data.purchaseOrder;
expect('stored extraction: text_layer, 4 fields read', d.extractionMethod === 'text_layer' && d.extraction.status === 'extracted' && d.extraction.fieldsRead.length === 4, JSON.stringify(d.extraction));
expect('PO number changed by hand is reported as edited', JSON.stringify(d.extraction.editedFields) === '["poNumber"]', JSON.stringify(d.extraction.editedFields));
expect('original PDF opens', (await call(c1, 'GET', `/purchase-orders/${po1.id}/pdf`)).status === 200);

console.log('\n== sample_3_resent.pdf (same PO number as sample 1)');
// Save sample 1 under its real number first, so sample 3 is a true re-send.
const s1b = await intake(c2, sample('sample_1_digital.pdf'), 'sample_1_digital.pdf');
const orig = await call(c2, 'POST', '/purchase-orders', payload(s1b.data.extraction, { poNumber: `${RUN}-PO-2026-001` }));
const s3 = await intake(c1, sample('sample_3_resent.pdf'), 'sample_3_resent.pdf');
const e3 = s3.data.extraction;
expect('extracted: PO-2026-001, date "15 Nov 2026" -> 2026-11-15', e3.status === 'extracted' && e3.fields.poNumber.value === 'PO-2026-001' && e3.fields.poDate.value === '2026-11-15' && e3.fields.poDate.raw === '15 Nov 2026', JSON.stringify(vals(e3)));
r = await call(c1, 'POST', '/purchase-orders/check', payload(e3, { poNumber: `${RUN}-PO-2026-001` }));
expect('form check flags the duplicate number (other creator\'s PO)', r.data.checks.errors.some((e) => e.field === 'poNumber' && /already exists/.test(e.message)), S(r));
r = await call(c1, 'POST', '/purchase-orders', payload(e3, { poNumber: `${RUN}-PO-2026-001` }));
expect('saving the re-sent PO -> 409, owner not revealed', r.status === 409 && /already exists/.test(r.data.error) && !JSON.stringify(r.data).includes('creator2'), S(r));

console.log('\n== sample_2_mismatch.pdf');
const s2 = await intake(c1, sample('sample_2_mismatch.pdf'), 'sample_2_mismatch.pdf');
const e2 = s2.data.extraction;
expect('"P.O. #" label, "20.11.2026", "INR 1,42,500.00" read correctly', JSON.stringify(vals(e2)) === JSON.stringify({ poNumber: 'PO-2026-003', poDate: '2026-11-20', vendorName: 'XYZ Cosmetics LLP', documentTotal: 14250000 }), JSON.stringify(vals(e2)));
const lines = [
  { sku: 'MC-001', description: 'Body Wash 200ml', quantity: 500, unitPrice: '120.00', lineTotal: '60,000.00' },
  { sku: 'MC-014', description: 'Coffee Face Scrub 100g', quantity: 300, unitPrice: '95.00', lineTotal: '28,500.00' },
  { sku: 'HY-203', description: 'Sunscreen SPF50 50ml', quantity: 200, unitPrice: '180.00', lineTotal: '36,000.00' },
];
r = await call(c1, 'POST', '/purchase-orders', payload(e2, { poNumber: `${RUN}-S2`, lineItems: lines }));
const po2 = r.data.purchaseOrder;
expect('lines add up to ₹1,24,500 vs printed ₹1,42,500 -> PO maths error', po2.checks.errors.some((e) => e.field === 'documentTotal' && /1,24,500\.00.*1,42,500\.00/.test(e.message)), JSON.stringify(po2.checks.errors));
r = await call(c1, 'POST', `/purchase-orders/${po2.id}/submit`);
expect('submit blocked by the server (400)', r.status === 400 && r.data.checks?.errors?.length > 0, S(r));

console.log('\n== sample_4_garbled.pdf (scanned): OCR fallback');
const { makePdf: mk } = await import('./fixtures/makePdf.mjs');
let t0 = Date.now();
const s4 = await intake(c1, sample('sample_4_garbled.pdf'), 'sample_4_garbled.pdf');
const e4 = s4.data.extraction;
const ocrMs = Date.now() - t0;
expect('read by OCR (text layer garbled), method "ocr"', e4.status === 'extracted' && e4.method === 'ocr', JSON.stringify(e4).slice(0, 300));
expect('PO-2026-005 / 22/11/2026 / Green Leaf Naturals / Rs. 1,91,400.00', JSON.stringify(vals(e4)) === JSON.stringify({ poNumber: 'PO-2026-005', poDate: '2026-11-22', vendorName: 'Green Leaf Naturals', documentTotal: 19140000 }), JSON.stringify(vals(e4)));
expect('4 rows in order, sum ₹1,91,400 = Grand Total', e4.lineItems.items.map((i) => `${i.sku}:${i.quantity}:${i.unitPricePaise}:${i.lineTotalPaise}`).join() === 'HY-305:600:8800:5280000,HY-311:450:13200:5940000,MC-042:1200:2850:3420000,HY-320:1000:4500:4500000' && e4.lineItems.calculatedTotalPaise === 19140000, JSON.stringify(e4.lineItems.items.map((i) => [i.sku, i.quantity, i.unitPricePaise, i.lineTotalPaise])));
expect('user is told the values came from OCR', /OCR/.test(e4.message) && e4.ocr.confidence >= 80);
r = await call(c1, 'POST', '/purchase-orders', payload(e4, { poNumber: `${RUN}-S4`, lineItems: rowsPayload(e4.lineItems.items) }));
const po4 = r.data.purchaseOrder;
expect('OCR values pass the same checks (totals match)', r.status === 201 && po4.checks.ok && po4.checks.totalsMatch === true, S(r));
t0 = Date.now();
r = await call(c1, 'POST', `/purchase-orders/${po4.id}/pdf/confirm`, { key: s4.key, fileName: 'sample_4_garbled.pdf' });
const attachMs = Date.now() - t0;
expect('scan attached; second extraction served from the server cache', r.status === 200, S(r));
console.log(`      intake with OCR ${ocrMs} ms, attach ${attachMs} ms`);
d = (await call(c1, 'GET', `/purchase-orders/${po4.id}`)).data.purchaseOrder;
expect('stored: extractionMethod "ocr", confidence recorded, rows unchanged', d.extractionMethod === 'ocr' && d.extraction.method === 'ocr' && d.extraction.ocrConfidence >= 80 && d.extraction.lineItemsRead === 4 && d.extraction.lineItemsEdited === false, JSON.stringify(d.extraction));
expect('submit allowed', (await call(c1, 'POST', `/purchase-orders/${po4.id}/submit`)).status === 200);

console.log('\n== unreadable scan: manual fallback');
const w = 600, h = 850, noise = new Uint8Array(w * h);
let seed = 11;
for (let i = 0; i < noise.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; noise[i] = seed % 256; }
const sN = await intake(c1, mk([], { image: { width: w, height: h, gray: noise } }), 'bad-scan.pdf');
const eN = sN.data.extraction;
expect('OCR result unreliable -> unreadable, nothing filled', eN.status === 'unreadable' && Object.keys(eN.fields).length === 0 && eN.lineItems.items.length === 0 && eN.ocr.attempted, JSON.stringify(eN).slice(0, 300));
expect('message says OCR was tried and to enter details by hand', /OCR was tried/.test(eN.message) && /by hand/.test(eN.message), eN.message);
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-SN`, poDate: '18-11-2026', vendorName: 'Manual Vendor', documentTotal: '45000', lineItems: [{ sku: 'X', quantity: 3000, unitPrice: '15' }] });
const poN = r.data.purchaseOrder;
r = await call(c1, 'POST', `/purchase-orders/${poN.id}/pdf/confirm`, { key: sN.key, fileName: 'bad-scan.pdf' });
expect('original scan kept and attached', r.status === 200, S(r));
d = (await call(c1, 'GET', `/purchase-orders/${poN.id}`)).data.purchaseOrder;
expect('stored as manual entry', d.extractionMethod === 'manual' && d.extraction.status === 'unreadable');
expect('manual PO still openable and submittable when complete', (await call(c1, 'GET', `/purchase-orders/${poN.id}/pdf`)).status === 200 && (await call(c1, 'POST', `/purchase-orders/${poN.id}/submit`)).status === 200);

console.log('\n== validation on save and submit');
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-V1`, lineItems: [{ quantity: 0, unitPrice: '10' }] });
expect('quantity 0 -> 400 with field error', r.status === 400 && r.data.fields?.['lineItems.0.quantity'], S(r));
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-V2`, lineItems: [{ quantity: 2, unitPrice: '-5' }] });
expect('negative unit price -> 400 with field error', r.status === 400 && r.data.fields?.['lineItems.0.unitPrice'], S(r));
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-V3`, poDate: '15-11-2026', vendorName: 'V', documentTotal: '1000', lineItems: [{ quantity: 2, unitPrice: '100', lineTotal: '300' }] });
expect('line maths (2 x 100 != 300) flagged', r.data.purchaseOrder.checks.errors.some((e) => e.field === 'lineItems.0.lineTotal'), S(r));
r = await call(c1, 'POST', `/purchase-orders/${r.data.purchaseOrder.id}/submit`);
expect('and submit refused (400)', r.status === 400, S(r));
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-V4` });
r = await call(c1, 'POST', `/purchase-orders/${r.data.purchaseOrder.id}/submit`);
expect('missing date/vendor/total -> submit refused listing each', r.status === 400 && ['poDate', 'vendorName', 'documentTotal'].every((f) => r.data.checks.errors.some((e) => e.field === f)), S(r));

// ---------------- Level 2: line items ----------------
const { makePdf } = await import('./fixtures/makePdf.mjs');


console.log('\n== L2 sample_1_digital.pdf');
const l1 = (await intake(c1, sample('sample_1_digital.pdf'), 'sample_1_digital.pdf')).data.extraction;
expect('5 line items in document order', l1.lineItems.items.map((i) => i.sku).join() === 'MC-001,MC-014,HY-203,MC-027,HY-118', l1.lineItems.items.map((i) => i.sku).join());
expect('wrapped description joined', l1.lineItems.items[3].description === 'Coffee Body Scrub with Arabica Extract and Walnut Shell 250g');
expect('calculated total ₹2,54,200 = document total', l1.lineItems.calculatedTotalPaise === 25420000 && l1.fields.documentTotal.value === 25420000);
let x = await call(c1, 'POST', '/purchase-orders', payload(l1, { poNumber: `${RUN}-L1`, lineItems: rowsPayload(l1.lineItems.items) }));
let po = x.data.purchaseOrder;
expect('saved PO: 5 lines, checks pass, totals match', x.status === 201 && po.lineItems.length === 5 && po.checks.ok && po.checks.totalsMatch === true && po.checks.calculatedTotalPaise === 25420000, S(x));
const sk1 = (await intake(c1, sample('sample_1_digital.pdf'), 's1.pdf')).key;
await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/confirm`, { key: sk1, fileName: 's1.pdf' });
d = (await call(c1, 'GET', `/purchase-orders/${po.id}`)).data.purchaseOrder;
expect('stored extraction: 5 rows read, not edited', d.extraction.lineItemsRead === 5 && d.extraction.lineItemsEdited === false && d.extraction.lineItemsStatus === 'extracted', JSON.stringify(d.extraction));
expect('submit allowed', (await call(c1, 'POST', `/purchase-orders/${po.id}/submit`)).status === 200);

console.log('\n== L2 sample_2_mismatch.pdf');
const l2 = (await intake(c1, sample('sample_2_mismatch.pdf'), 'sample_2_mismatch.pdf')).data.extraction;
expect('3 rows, calculated ₹1,24,500 vs document ₹1,42,500', l2.lineItems.items.length === 3 && l2.lineItems.calculatedTotalPaise === 12450000 && l2.fields.documentTotal.value === 14250000);
x = await call(c1, 'POST', '/purchase-orders', payload(l2, { poNumber: `${RUN}-L2`, lineItems: rowsPayload(l2.lineItems.items) }));
po = x.data.purchaseOrder;
const totErr = po.checks.errors.find((e) => e.field === 'documentTotal');
expect('mismatch error names the ₹18,000.00 difference', /difference of ₹18,000\.00/.test(totErr?.message ?? ''), totErr?.message);
expect('differencePaise = 1,800,000 (₹18,000)', po.checks.differencePaise === 1800000 && po.checks.totalsMatch === false);
expect('values saved exactly as extracted (nothing adjusted)', po.documentTotalPaise === 14250000 && po.lineItems.map((i) => i.lineTotalPaise).join() === '6000000,2850000,3600000');
x = await call(c1, 'POST', `/purchase-orders/${po.id}/submit`);
expect('submit refused by the server (400)', x.status === 400 && x.data.checks.errors.some((e) => e.field === 'documentTotal'), S(x));
// Client tampering: claim the totals match / send our own totals and check results.
x = await call(c1, 'PATCH', `/purchase-orders/${po.id}`, { lineItemsTotalPaise: 14250000, calculatedTotalPaise: 14250000, checks: { ok: true }, totalsMatch: true, status: 'SUBMITTED' });
expect('PATCH with forged totals/checks/status: ignored', x.status === 200 && x.data.purchaseOrder.lineItemsTotalPaise === 12450000 && x.data.purchaseOrder.status === 'DRAFT', S(x));
expect('submit still refused after forged PATCH', (await call(c1, 'POST', `/purchase-orders/${po.id}/submit`)).status === 400);

console.log('\n== L2 incomplete and incorrect rows');
const hdr = [[200, 800, 'PEP BRANDS PVT. LTD.', 14], [240, 770, 'PURCHASE ORDER', 14], [50, 740, `PO Number : ${RUN}-L3`], [350, 740, 'PO Date : 15-11-2026'], [50, 725, 'Vendor : ABC Industries'],
  [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount']];
const bad = makePdf([...hdr,
  [50, 660, 'MC-001'], [110, 660, 'Body Wash 200ml'], [350, 660, '500'], [500, 660, '60,000.00'],
  [50, 640, 'MC-014'], [110, 640, 'Face Scrub'], [350, 640, '10'], [410, 640, '95.00'], [500, 640, '9,500.00'],
  [300, 610, 'PO TOTAL : 69,500.00']]);
const l3 = (await intake(c1, bad, 'incomplete.pdf')).data.extraction;
const [r1, r2] = l3.lineItems.items;
expect('missing unit price -> null with issue, quantity and total kept', r1.unitPricePaise === null && r1.quantity === 500 && r1.lineTotalPaise === 6000000 && r1.issues.some((i) => i.field === 'unitPrice'), JSON.stringify(r1));
expect('wrong maths (10 x 95 != 9,500) kept as printed with issue', r2.lineTotalPaise === 950000 && r2.issues.some((i) => /does not match/.test(i.message)), JSON.stringify(r2));
expect('status partial', l3.lineItems.status === 'partial');
x = await call(c1, 'POST', '/purchase-orders', payload(l3, { lineItems: rowsPayload(l3.lineItems.items) }));
expect('saving with the empty unit price -> 400 pointing at line 1 unit price', x.status === 400 && x.data.fields?.['lineItems.0.unitPrice'], S(x));
const fixedRows = rowsPayload(l3.lineItems.items);
fixedRows[0].unitPrice = '120.00';
x = await call(c1, 'POST', '/purchase-orders', payload(l3, { lineItems: fixedRows }));
po = x.data.purchaseOrder;
expect('after filling it in: saved, but line 2 maths flagged', x.status === 201 && po.checks.errors.some((e) => e.field === 'lineItems.1.lineTotal'), S(x));
expect('submit refused while line 2 is wrong', (await call(c1, 'POST', `/purchase-orders/${po.id}/submit`)).status === 400);
fixedRows[1].lineTotal = '950.00';
fixedRows[0].lineTotal = '60000.00';
x = await call(c1, 'PATCH', `/purchase-orders/${po.id}`, { documentTotal: '60950', lineItems: fixedRows });
expect('corrected rows + total -> checks pass', x.data.purchaseOrder.checks.ok, S(x));
expect('submit allowed after correction', (await call(c1, 'POST', `/purchase-orders/${po.id}/submit`)).status === 200);

console.log('\n== incomplete rows cannot be saved via the API (create or PATCH, draft or not)');
const base = { poDate: '15-11-2026', vendorName: 'V', documentTotal: '1000' };
const good = { sku: 'A', description: 'Item', quantity: '10', unitPrice: '100.00' };
const cases = [
  ['quantity key missing', { sku: 'A', unitPrice: '100' }, 'quantity'],
  ['quantity null', { ...good, quantity: null }, 'quantity'],
  ['quantity ""', { ...good, quantity: '' }, 'quantity'],
  ['quantity "   "', { ...good, quantity: '   ' }, 'quantity'],
  ['quantity "0"', { ...good, quantity: '0' }, 'quantity'],
  ['quantity -5', { ...good, quantity: -5 }, 'quantity'],
  ['quantity "five"', { ...good, quantity: 'five' }, 'quantity'],
  ['unit price key missing', { sku: 'A', quantity: '10' }, 'unitPrice'],
  ['unit price null', { ...good, unitPrice: null }, 'unitPrice'],
  ['unit price ""', { ...good, unitPrice: '' }, 'unitPrice'],
  ['unit price "0.00"', { ...good, unitPrice: '0.00' }, 'unitPrice'],
  ['unit price "12O.00" (letter O)', { ...good, unitPrice: '12O.00' }, 'unitPrice'],
  ['unit price "120,5" (comma decimal)', { ...good, unitPrice: '120,5' }, 'unitPrice'],
  ['quantity "1,5" (comma decimal)', { ...good, quantity: '1,5' }, 'quantity'],
  ['description-only row', { description: 'Just a note' }, 'quantity'],
  ['entirely empty row {}', {}, 'quantity'],
];
for (const [name, rowBody, field] of cases) {
  const r = await call(c1, 'POST', '/purchase-orders', { ...base, poNumber: `${RUN}-INC-${cases.findIndex((c) => c[0] === name)}`, lineItems: [good, rowBody] });
  expect(`create: ${name} -> 400 at lineItems.1.${field}`, r.status === 400 && r.data?.fields?.[`lineItems.1.${field}`], S(r));
}
const ok = (await call(c1, 'POST', '/purchase-orders', { ...base, poNumber: `${RUN}-INC-OK`, lineItems: [good] })).data.purchaseOrder;
x = await call(c1, 'PATCH', `/purchase-orders/${ok.id}`, { lineItems: [good, { ...good, sku: 'B', unitPrice: '' }] });
expect('PATCH adding an incomplete row -> 400 at lineItems.1.unitPrice', x.status === 400 && x.data.fields?.['lineItems.1.unitPrice'], S(x));
d = (await call(c1, 'GET', `/purchase-orders/${ok.id}`)).data.purchaseOrder;
expect('stored PO unchanged (still 1 row, nothing partially saved or dropped)', d.lineItems.length === 1 && d.lineItems[0].sku === 'A');
x = await call(c1, 'POST', '/purchase-orders/check', { ...base, poNumber: `${RUN}-INC-CHK`, lineItems: [{ ...good, quantity: '' }] });
expect('live check endpoint reports the same field error', x.status === 400 && x.data.fields?.['lineItems.0.quantity'], S(x));

console.log('\n== ₹1 tolerance');
const tol = async (total, label) => (await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-T${label}`, poDate: '15-11-2026', vendorName: 'V', documentTotal: total, lineItems: [{ sku: 'A', quantity: 3, unitPrice: '333.33', lineTotal: '999.99' }] })).data.purchaseOrder.checks;
expect('lines ₹999.99 vs total ₹1,000.99 (diff ₹1.00) -> passes', (await tol('1000.99', 'a')).totalsMatch === true);
expect('lines ₹999.99 vs total ₹1,001.00 (diff ₹1.01) -> mismatch', (await tol('1001.00', 'b')).totalsMatch === false);

console.log(`\n${pass} passed, ${fail} failed. Test PO prefix: ${RUN}`);
process.exitCode = fail ? 1 : 0;
