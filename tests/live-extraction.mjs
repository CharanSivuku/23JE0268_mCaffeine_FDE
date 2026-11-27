// Live check of upload + extraction on a deployed environment (e.g. production).
// Footprint: logs in as creator1 (updates lastLoginAt), uploads files to the
// creator's intake area for extraction (which also writes extraction-cache entries
// keyed by file hash). It creates NO purchase order. At the end it deletes exactly
// the storage objects and cache entries it created, and checks nothing is left.
// Usage: node --env-file=.env tests/live-extraction.mjs https://pep-brands-fde.vercel.app
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { makePdf } from './fixtures/makePdf.mjs';
import { bigTablePdf, paddedPdf } from './fixtures/largePdfs.mjs';

const BASE = process.argv[2];
if (!BASE) throw new Error('Pass the deployment URL');
const PW = process.env.SEED_PASSWORD;
const SB = process.env.SUPABASE_URL.replace(/\/+$/, '');
const SBKEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const created = [];
const hashes = new Set();
const retries = [];

// Network-level failures (dropped connections) are retried, and every retry is
// reported. Only safe operations are retried: signing an upload URL, uploading to
// the same one-time URL (an "already exists" answer means the first try landed),
// and extraction (read-only).
async function withRetry(label, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const cause = `${err.message}${err.cause ? ` (${err.cause.code ?? ''} ${err.cause.message ?? ''})` : ''}`;
      retries.push(`${new Date().toISOString()} ${label} attempt ${attempt}: ${cause}`);
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  -> ${extra}` : ''}`); };

const health = await (await fetch(`${BASE}/api/health`)).json();
const bucket = health.storage?.bucket;
console.log(`Target ${BASE}: db=${health.database?.name} bucket=${bucket} storage=${health.storage?.configured}`);

const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'creator1', password: PW }) });
const cookie = login.headers.get('set-cookie')?.split(';')[0];
expect('login on the deployment (bcrypt native module works there)', login.status === 200, login.status);
const user = (await login.json()).user;

async function api(method, path, body) {
  const t = Date.now();
  const res = await withRetry(`${method} ${path}`, () =>
    fetch(`${BASE}/api${path}`, { method, headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text.slice(0, 200); }
  return { status: res.status, data, ms: Date.now() - t, vercelId: res.headers.get('x-vercel-id'), bytes: text.length };
}

async function run(name, bytes) {
  hashes.add(createHash('sha256').update(bytes).digest('hex'));
  const u = await api('POST', '/pdf-intake/upload-url', { fileName: name, contentType: 'application/pdf', size: bytes.length });
  if (u.status !== 200) return { step: 'upload-url', ...u };
  created.push(u.data.key);
  const tPut = Date.now();
  let first = true;
  const put = await withRetry(`PUT ${name}`, async () => {
    const res = await fetch(u.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: bytes });
    if (!first && !res.ok && /exists|duplicate/i.test(await res.clone().text())) return { ok: true, status: 200 };
    first = false;
    return res;
  });
  const putMs = Date.now() - tPut;
  if (!put.ok) return { step: 'put', status: put.status, putMs };
  const x = await api('POST', '/pdf-intake/extract', { key: u.data.key });
  return { step: 'extract', putMs, ...x };
}
const vals = (e) => Object.fromEntries(Object.entries(e.fields).map(([k, v]) => [k, v.value]));
const line = (r) => `upload ${r.putMs} ms, extract request ${r.ms} ms (parse ${r.data?.extraction?.durationMs ?? '-'} ms), response ${(r.bytes / 1024).toFixed(1)} KB, ${r.vercelId}`;
const sample = (n) => readFileSync(new URL(`./fixtures/samples/${n}`, import.meta.url));

try {
console.log('\n== provided samples, extracted by the deployed function');
let r = await run('sample_1_digital.pdf', sample('sample_1_digital.pdf'));
let e = r.data?.extraction;
console.log('      ' + line(r));
expect('sample 1: header PO-2026-001 / 2026-11-15 / ABC Industries / ₹2,54,200', r.status === 200 && JSON.stringify(vals(e)) === JSON.stringify({ poNumber: 'PO-2026-001', poDate: '2026-11-15', vendorName: 'ABC Industries', documentTotal: 25420000 }), JSON.stringify(r.data).slice(0, 300));
expect('sample 1: 5 rows in order, wrapped description joined, sum ₹2,54,200', e?.lineItems.items.map((i) => i.sku).join() === 'MC-001,MC-014,HY-203,MC-027,HY-118' && e.lineItems.items[3].description === 'Coffee Body Scrub with Arabica Extract and Walnut Shell 250g' && e.lineItems.calculatedTotalPaise === 25420000);
r = await run('sample_2_mismatch.pdf', sample('sample_2_mismatch.pdf'));
e = r.data?.extraction;
console.log('      ' + line(r));
expect('sample 2: PO-2026-003, 3 rows = ₹1,24,500 vs printed ₹1,42,500 (₹18,000 apart, nothing adjusted)', r.status === 200 && e.fields.poNumber.value === 'PO-2026-003' && e.lineItems.items.length === 3 && e.lineItems.calculatedTotalPaise === 12450000 && e.fields.documentTotal.value === 14250000);
r = await run('sample_3_resent.pdf', sample('sample_3_resent.pdf'));
e = r.data?.extraction;
console.log('      ' + line(r));
expect('sample 3: PO-2026-001, "15 Nov 2026" -> 2026-11-15, 5 rows', r.status === 200 && e.fields.poNumber.value === 'PO-2026-001' && e.fields.poDate.value === '2026-11-15' && e.lineItems.items.length === 5);
console.log('\n== OCR fallback on the deployed function');
r = await run('sample_4_garbled.pdf', sample('sample_4_garbled.pdf'));
e = r.data?.extraction;
console.log('      first read (cold OCR): ' + line(r) + (e?.ocr ? `, OCR ${e.ocr.durationMs} ms, confidence ${e.ocr.confidence}%` : ''));
expect('sample 4: read by OCR because the text layer is garbled', r.status === 200 && e.method === 'ocr' && e.textLayer?.reason === 'garbled_text', JSON.stringify(r.data).slice(0, 300));
expect('sample 4: PO-2026-005 / 2026-11-22 / Green Leaf Naturals / Rs. 1,91,400.00', JSON.stringify(vals(e)) === JSON.stringify({ poNumber: 'PO-2026-005', poDate: '2026-11-22', vendorName: 'Green Leaf Naturals', documentTotal: 19140000 }), JSON.stringify(vals(e)));
expect('sample 4: 4 rows exact, sum = Grand Total', e.lineItems.items.map((i) => `${i.sku}:${i.description}:${i.quantity}:${i.unitPricePaise}:${i.lineTotalPaise}`).join('|') === 'HY-305:Niacinamide Face Toner 150ml:600:8800:5280000|HY-311:Ceramide Moisturiser 50g:450:13200:5940000|MC-042:Coffee Lip Balm 4.5g:1200:2850:3420000|HY-320:Hyaluronic Sheet Mask 25ml:1000:4500:4500000' && e.lineItems.calculatedTotalPaise === 19140000, JSON.stringify(e.lineItems.items.map((i) => [i.sku, i.quantity, i.unitPricePaise, i.lineTotalPaise])));
expect('sample 4: OCR confidence reported and >= 80%', e.ocr.confidence >= 80, e.ocr.confidence);
const again = await run('sample_4_garbled.pdf', sample('sample_4_garbled.pdf'));
console.log('      same file again (cache): ' + line(again));
expect('same scan again: identical result from the server cache (no second OCR)', again.status === 200 && JSON.stringify(again.data.extraction.fields) === JSON.stringify(e.fields) && again.data.extraction.durationMs === e.durationMs);
const w = 600, h = 850, noise = new Uint8Array(w * h);
let seed = 11;
for (let i = 0; i < noise.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; noise[i] = seed % 256; }
r = await run('bad-scan.pdf', makePdf([], { image: { width: w, height: h, gray: noise } }));
e = r.data?.extraction;
console.log('      unreadable scan: ' + line(r) + (e?.ocr ? `, OCR outcome ${e.ocr.outcome}` : ''));
expect('unreadable scan: OCR tried, result rejected, manual entry, nothing filled', r.status === 200 && e.status === 'unreadable' && e.ocr.attempted && Object.keys(e.fields).length === 0 && e.lineItems.items.length === 0 && /by hand/.test(e.message), JSON.stringify(e).slice(0, 300));

console.log('\n== limits on the serverless function');
const big = bigTablePdf();
r = await run('big-table.pdf', big.pdf);
e = r.data?.extraction;
console.log(`      ${(big.pdf.length / 1048576).toFixed(2)} MB, ${big.pageCount} pages: ` + line(r));
expect('4.8 MB / 421-page PDF: parsed, header read, oversized table reported, response small', r.status === 200 && e.fields.poNumber.value === 'PO-BIG-1' && e.lineItems.status === 'too_many' && e.lineItems.rowCount === big.items && r.bytes < 100 * 1024, `${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
const pad = paddedPdf();
r = await run('padded.pdf', pad);
console.log(`      ${(pad.length / 1048576).toFixed(2)} MB: ` + line(r));
expect('4.9 MB image-like PDF: downloaded and parsed by the function', r.status === 200 && r.data.extraction.lineItems.items.length === 1);
const over = Buffer.concat([pad, Buffer.alloc(300 * 1024, 0x20)]);
r = await api('POST', '/pdf-intake/upload-url', { fileName: 'over.pdf', contentType: 'application/pdf', size: over.length });
expect(`${(over.length / 1048576).toFixed(2)} MB declared -> 413 from the function`, r.status === 413, r.status);
const tooBigLie = await api('POST', '/pdf-intake/upload-url', { fileName: 'lie.pdf', contentType: 'application/pdf', size: 1000 });
created.push(tooBigLie.data.key);
const putLie = await withRetry('PUT oversized', () => fetch(tooBigLie.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: over }));
expect('5 MB+ file declared as small -> refused by the bucket (never reaches the function)', putLie.status >= 400, putLie.status);
r = await run('fake.pdf', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(800, 1)]));
expect('PNG renamed .pdf -> 400 from the deployed function', r.step === 'extract' && r.status === 400, `${r.step} ${r.status}`);

} catch (err) {
  fail++;
  console.log(`CRASH  ${err.message}${err.cause ? ` (${err.cause.code ?? ''} ${err.cause.message ?? ''})` : ''}`);
} finally {
console.log('\n== cleanup (only objects created by this run)');
const headers = { apikey: SBKEY, ...(SBKEY.startsWith('eyJ') ? { Authorization: `Bearer ${SBKEY}` } : {}), 'Content-Type': 'application/json' };
const own = created.filter((k) => k.startsWith(`pending/u/${user.id}/`));
const del = await fetch(`${SB}/storage/v1/object/${bucket}`, { method: 'DELETE', headers, body: JSON.stringify({ prefixes: own }) });
const deleted = del.ok ? (await del.json()).length : 0;
console.log(`      created ${created.length} keys, deleted ${deleted} objects (some were never stored: refused uploads, or already removed by the server)`);
const left = await (await fetch(`${SB}/storage/v1/object/list/${bucket}`, { method: 'POST', headers, body: JSON.stringify({ prefix: `pending/u/${user.id}`, limit: 1000 }) })).json();
expect('nothing left in the intake folder of the production bucket', Array.isArray(left) && left.length === 0, JSON.stringify(left).slice(0, 200));
const conn = await mongoose.createConnection(process.env.MONGODB_URI, { dbName: health.database.name }).asPromise();
const cache = conn.db.collection('extractioncaches');
const removed = await cache.deleteMany({ sha256: { $in: [...hashes] } });
console.log(`      removed ${removed.deletedCount} extraction-cache entries for the ${hashes.size} files used`);
expect('no extraction-cache entries left for this run', (await cache.countDocuments({ sha256: { $in: [...hashes] } })) === 0);
await conn.close();
}
if (retries.length) console.log(`\nNetwork retries (${retries.length}):\n  ${retries.join('\n  ')}`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
