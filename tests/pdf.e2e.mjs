// End-to-end checks for PDF upload, validation, replacement and signed access.
// Usage: node --env-file=.env tests/pdf.e2e.mjs [BASE_URL]
// The API must run against a *_test database AND a *-test bucket (see GET /api/health).
// Start it with: MONGODB_DB_NAME=pep_brands_fde_test SUPABASE_BUCKET=po-pdfs-test PDF_SIGNED_URL_TTL=5 npm run dev:api
import { createHash } from 'node:crypto';

const BASE = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://localhost:3001';
const PW = process.env.SEED_PASSWORD;
const RUN = `ZZTEST-PDF-${Date.now().toString(36).toUpperCase()}`;
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  -> ${extra}` : ''}`); };
const S = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 180)}`;

const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
if (!health.database?.name?.endsWith('_test') || !health.storage?.bucket?.endsWith('-test') || !health.storage?.configured) {
  console.error(`Refusing to run: need a *_test database and a configured *-test bucket, got ${JSON.stringify({ db: health.database?.name, storage: health.storage })}`);
  process.exit(2);
}
console.log(`Target ${BASE} (db ${health.database.name}, bucket ${health.storage.bucket})`);

async function call(cookie, method, path, body) {
  const res = await fetch(`${BASE}/api${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
}
async function login(u) {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: u, password: PW }) });
  if (r.status !== 200) throw new Error(`login ${u}: ${r.status}`);
  return r.headers.get('set-cookie').split(';')[0];
}

// Fixtures, generated in memory
const minimalPdf = (label) => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n% ${label}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);
const pdfA = minimalPdf('version A');
const pdfB = minimalPdf('version B');
const pngDisguised = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2048, 7)]);
const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024 + 10, 0x20)]);
const sha = (b) => createHash('sha256').update(b).digest('hex');

const put = (url, bytes, type = 'application/pdf') => fetch(url, { method: 'PUT', headers: { 'Content-Type': type, 'x-upsert': 'false' }, body: bytes });
async function upload(cookie, poId, bytes, { declaredSize = bytes.length, name = 'po.pdf', putType = 'application/pdf' } = {}) {
  const u = await call(cookie, 'POST', `/purchase-orders/${poId}/pdf/upload-url`, { fileName: name, contentType: 'application/pdf', size: declaredSize });
  if (u.status !== 200) return { step: 'upload-url', ...u };
  const p = await put(u.data.uploadUrl, bytes, putType);
  if (!p.ok) return { step: 'put', status: p.status, data: await p.json().catch(() => null), key: u.data.key };
  const c = await call(cookie, 'POST', `/purchase-orders/${poId}/pdf/confirm`, { key: u.data.key, fileName: name });
  return { step: 'confirm', key: u.data.key, ...c };
}

const [c1, c2, a1, l1] = await Promise.all(['creator1', 'creator2', 'approver1', 'lead1'].map(login));
const body = { poNumber: `${RUN}-1`, poDate: '15-11-2026', vendorName: 'ABC Industries', documentTotal: '60000', lineItems: [{ sku: 'MC-001', quantity: 500, unitPrice: '120' }] };
const po = (await call(c1, 'POST', '/purchase-orders', body)).data.purchaseOrder;

console.log('\n== upload request checks (before any bytes move)');
expect('no session -> 401', (await call(null, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, {})).status === 401);
let r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'x.png', contentType: 'image/png', size: 100 });
expect('declared non-PDF type -> 400', r.status === 400, S(r));
r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'big.pdf', contentType: 'application/pdf', size: 6 * 1024 * 1024 });
expect('declared 6 MB -> 413', r.status === 413, S(r));
r = await call(a1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'a.pdf', contentType: 'application/pdf', size: 100 });
expect('approver uploads to a PO -> 403', r.status === 403, S(r));
r = await call(c2, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'a.pdf', contentType: 'application/pdf', size: 100 });
expect("creator2 uploads to creator1's PO -> 404", r.status === 404, S(r));
r = await call(l1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'a.pdf', contentType: 'application/pdf', size: 100 });
expect("lead1 uploads to creator1's draft -> 404", r.status === 404, S(r));
expect('upload-url key is server-generated (not the filename)', /^pending\/[a-f0-9]{24}\/[0-9a-f-]{36}\.pdf$/.test((await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: '../../etc/passwd.pdf', contentType: 'application/pdf', size: 100 })).data?.key ?? ''));

console.log('\n== actual bytes are checked');
r = await upload(c1, po.id, pngDisguised, { name: 'scan.pdf' });
expect('PNG renamed .pdf, sent as application/pdf -> 400 at confirm', r.step === 'confirm' && r.status === 400 && /not a valid PDF/.test(r.data?.error), `${r.step} ${S(r)}`);
const again = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/confirm`, { key: r.key, fileName: 'scan.pdf' });
expect('rejected object was deleted from storage', again.status === 400 && /did not finish/.test(again.data?.error), S(again));
r = await upload(c1, po.id, pdfA, { putType: 'text/plain' });
expect('PUT with text/plain -> refused by bucket MIME rule', r.step === 'put' && r.status >= 400, `${r.step} ${r.status}`);
r = await upload(c1, po.id, big, { declaredSize: 1000, name: 'big.pdf' });
expect('real 5 MB+ file (declared small) -> refused', (r.step === 'put' && r.status >= 400) || (r.step === 'confirm' && r.status === 413), `${r.step} ${S(r)}`);
console.log(`      (refused at: ${r.step === 'put' ? 'storage bucket size limit' : 'server byte check'})`);
r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/confirm`, { key: `pending/${po.id}/../../pos/x.pdf`, fileName: 'x.pdf' });
expect('forged/traversal key at confirm -> 400', r.status === 400, S(r));
r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/confirm`, { key: `pending/000000000000000000000000/11111111-1111-4111-8111-111111111111.pdf` });
expect("another PO's key at confirm -> 400", r.status === 400, S(r));

console.log('\n== valid upload and signed access');
r = await upload(c1, po.id, pdfA, { name: 'PO-A.pdf' });
expect('valid PDF -> attached', r.step === 'confirm' && r.status === 200 && r.data.sourceFile.sha256 === sha(pdfA), `${r.step} ${S(r)}`);
let detail = (await call(c1, 'GET', `/purchase-orders/${po.id}`)).data.purchaseOrder;
expect('detail shows file metadata, not the storage key', detail.sourceFile?.fileName === 'PO-A.pdf' && !JSON.stringify(detail).includes('pos/'));
expect('history has ATTACH_PDF', detail.history.at(-1).action === 'ATTACH_PDF');
r = await call(c1, 'GET', `/purchase-orders/${po.id}/pdf`);
expect('owner gets a signed URL', r.status === 200 && r.data.url.includes('/object/sign/') && r.data.expiresIn > 0, S(r));
const signedA = r.data.url;
let dl = await fetch(signedA);
let bytes = Buffer.from(await dl.arrayBuffer());
expect('signed URL serves the exact file as application/pdf', dl.status === 200 && dl.headers.get('content-type').startsWith('application/pdf') && sha(bytes) === sha(pdfA), `${dl.status} ${dl.headers.get('content-type')}`);
const storageKey = decodeURIComponent(new URL(signedA).pathname.split(`/object/sign/${health.storage.bucket}/`)[1]);
const origin = new URL(signedA).origin;
let raw = await fetch(`${origin}/storage/v1/object/public/${health.storage.bucket}/${storageKey}`);
expect('public URL without token is refused (private bucket)', raw.status >= 400, raw.status);
raw = await fetch(signedA.replace(/token=[^&]+/, 'token=forged'));
expect('tampered token is refused', raw.status >= 400, raw.status);
expect('no session -> 401 for PDF link', (await call(null, 'GET', `/purchase-orders/${po.id}/pdf`)).status === 401);
r = await call(c2, 'GET', `/purchase-orders/${po.id}/pdf`);
expect("creator2 asks for creator1's PDF -> 404", r.status === 404, S(r));
r = await call(a1, 'GET', `/purchase-orders/${po.id}/pdf`);
expect("approver asks for a DRAFT's PDF -> 404", r.status === 404, S(r));

console.log('\n== replacement (DRAFT) keeps the old version');
r = await upload(c1, po.id, pdfB, { name: 'PO-B.pdf' });
expect('replace while DRAFT -> 200', r.status === 200 && r.data.sourceFile.sha256 === sha(pdfB), S(r));
detail = (await call(c1, 'GET', `/purchase-orders/${po.id}`)).data.purchaseOrder;
expect('current file is B, 1 earlier version kept', detail.sourceFile.fileName === 'PO-B.pdf' && detail.replacedFileCount === 1);
expect('history says Replaced', /Replaced PO-A\.pdf with PO-B\.pdf/.test(detail.history.at(-1).remark ?? ''));
dl = await fetch((await call(c1, 'GET', `/purchase-orders/${po.id}/pdf`)).data.url);
expect('new signed URL serves B', sha(Buffer.from(await dl.arrayBuffer())) === sha(pdfB));

console.log('\n== status locks');
await call(c1, 'POST', `/purchase-orders/${po.id}/submit`);
r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'c.pdf', contentType: 'application/pdf', size: 100 });
expect('replace while SUBMITTED -> 409', r.status === 409, S(r));
r = await call(a1, 'GET', `/purchase-orders/${po.id}/pdf`);
expect('approver can open PDF of a SUBMITTED PO', r.status === 200);
await call(a1, 'POST', `/purchase-orders/${po.id}/reject`, { reason: 'Wrong scan attached' });
r = await upload(c1, po.id, pdfA, { name: 'PO-A-fixed.pdf' });
expect('replace while REJECTED -> 200', r.status === 200, S(r));
await call(c1, 'POST', `/purchase-orders/${po.id}/submit`);
await call(a1, 'POST', `/purchase-orders/${po.id}/approve`);
r = await call(c1, 'POST', `/purchase-orders/${po.id}/pdf/upload-url`, { fileName: 'c.pdf', contentType: 'application/pdf', size: 100 });
expect('replace while APPROVED -> 409', r.status === 409, S(r));
r = await call(c1, 'GET', `/purchase-orders/${po.id}/pdf`);
expect('approved PO PDF still opens for creator', r.status === 200);
expect('approved PO PDF opens for approver', (await call(a1, 'GET', `/purchase-orders/${po.id}/pdf`)).status === 200);
r = await call(c2, 'GET', `/purchase-orders/${po.id}/pdf`);
expect('other creator still 404 after approval', r.status === 404);

console.log('\n== signed URL expiry');
const short = (await call(c1, 'GET', `/purchase-orders/${po.id}/pdf`)).data;
console.log(`      waiting ${short.expiresIn + 3}s for a ${short.expiresIn}s link to expire…`);
await new Promise((res) => setTimeout(res, (short.expiresIn + 3) * 1000));
dl = await fetch(short.url);
expect('expired signed URL is refused', dl.status >= 400, dl.status);

console.log(`\n${pass} passed, ${fail} failed. Test PO prefix: ${RUN}`);
process.exitCode = fail ? 1 : 0;
