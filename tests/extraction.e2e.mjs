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

console.log('\n== sample_4_garbled.pdf (manual fallback)');
const s4 = await intake(c1, sample('sample_4_garbled.pdf'), 'sample_4_garbled.pdf');
const e4 = s4.data.extraction;
expect('unreadable (garbled_text), no values returned', e4.status === 'unreadable' && e4.reason === 'garbled_text' && Object.keys(e4.fields).length === 0, JSON.stringify(e4));
expect('message tells the user to enter details by hand', /by hand/.test(e4.message));
r = await call(c1, 'POST', '/purchase-orders', { poNumber: `${RUN}-S4`, poDate: '18-11-2026', vendorName: 'Manual Vendor', documentTotal: '45000', lineItems: [{ sku: 'X', quantity: 3000, unitPrice: '15' }] });
const po4 = r.data.purchaseOrder;
r = await call(c1, 'POST', `/purchase-orders/${po4.id}/pdf/confirm`, { key: s4.key, fileName: 'sample_4_garbled.pdf' });
expect('original PDF kept and attached', r.status === 200, S(r));
d = (await call(c1, 'GET', `/purchase-orders/${po4.id}`)).data.purchaseOrder;
expect('stored as manual entry, reason garbled_text', d.extractionMethod === 'manual' && d.extraction.status === 'unreadable' && d.extraction.reason === 'garbled_text');
expect('unreadable PO is still openable and submittable when complete', (await call(c1, 'GET', `/purchase-orders/${po4.id}/pdf`)).status === 200 && (await call(c1, 'POST', `/purchase-orders/${po4.id}/submit`)).status === 200);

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

console.log(`\n${pass} passed, ${fail} failed. Test PO prefix: ${RUN}`);
process.exitCode = fail ? 1 : 0;
