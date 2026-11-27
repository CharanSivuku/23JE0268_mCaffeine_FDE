// Live end-to-end check of the deployed app with the real test accounts:
// creator1 creates (from a PDF) and submits, approver1 rejects/approves, lead1's
// self-approval is refused, PDF access rules, validation failures, major routes.
// Footprint on the target: POs numbered ZZLIVE-<run> with their history and PDFs,
// extraction-cache entries, lastLoginAt of the users. Everything this run created
// is deleted at the end (pass --keep to leave it for inspection).
// Usage: node --env-file=.env tests/live-workflow.mjs https://pep-brands-fde.vercel.app
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';

const BASE = process.argv[2];
const KEEP = process.argv.includes('--keep');
const RUN = `ZZLIVE-${Date.now().toString(36).toUpperCase()}`;
const PW = process.env.SEED_PASSWORD;
let pass = 0, fail = 0;
const expect = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? `  -> ${extra}` : ''}`); };
const S = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 160)}`;
const sample = (n) => readFileSync(new URL(`./fixtures/samples/${n}`, import.meta.url));
const hashes = new Set();

async function call(cookie, method, path, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${BASE}/api${path}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, data: await res.json().catch(() => null) };
    } catch (err) {
      if (method !== 'GET' || attempt >= 3) throw err; // only reads are retried
      console.log(`      (retrying GET ${path} after: ${err.cause?.code ?? err.message})`);
    }
  }
}
async function login(u) {
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: u, password: PW }) });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], user: (await r.json().catch(() => ({}))).user };
}
async function intake(cookie, bytes, name) {
  hashes.add(createHash('sha256').update(bytes).digest('hex'));
  const u = await call(cookie, 'POST', '/pdf-intake/upload-url', { fileName: name, contentType: 'application/pdf', size: bytes.length });
  const put = await fetch(u.data.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: bytes });
  const x = await call(cookie, 'POST', '/pdf-intake/extract', { key: u.data.key });
  return { key: u.data.key, putOk: put.ok, ...x };
}
const fromExtraction = (e, poNumber) => ({
  poNumber, poDate: e.fields.poDate.value, vendorName: e.fields.vendorName.value, documentTotal: (e.fields.documentTotal.value / 100).toFixed(2),
  lineItems: e.lineItems.items.map((i) => ({ sku: i.sku, description: i.description, quantity: String(i.quantity), unitPrice: (i.unitPricePaise / 100).toFixed(2), lineTotal: (i.lineTotalPaise / 100).toFixed(2) })),
});

const created = [];
try {
  console.log(`Target ${BASE}  (run ${RUN})`);
  console.log('\n== health and auth');
  const h = await call(null, 'GET', '/health');
  expect('GET /api/health -> 200, database connected, storage configured', h.status === 200 && h.data.database.status === 'connected' && h.data.storage.configured, S(h));
  expect('GET /api/auth/me without session -> 401', (await call(null, 'GET', '/auth/me')).status === 401);
  expect('GET /api/purchase-orders without session -> 401', (await call(null, 'GET', '/purchase-orders?view=mine')).status === 401);
  const wrong = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'creator1', password: 'not-the-password' }) });
  expect('wrong password -> 401', wrong.status === 401);
  const [c1, c2, a1, l1] = await Promise.all(['creator1', 'creator2', 'approver1@pepbrands.example', 'lead1'].map(login));
  expect('all four test accounts log in (approver1 by email)', [c1, c2, a1, l1].every((x) => x.status === 200), [c1, c2, a1, l1].map((x) => x.status).join());
  const me = await call(l1.cookie, 'GET', '/auth/me');
  expect('GET /api/auth/me -> lead1 with CREATOR + APPROVER', me.status === 200 && me.data.user.roles.length === 2);

  console.log('\n== creator1: PO from a PDF, then submit');
  const s1 = await intake(c1.cookie, sample('sample_1_digital.pdf'), 'sample_1_digital.pdf');
  expect('PDF uploaded to storage and read (text layer, 5 lines, ₹2,54,200)', s1.putOk && s1.status === 200 && s1.data.extraction.method === 'text_layer' && s1.data.extraction.lineItems.items.length === 5 && s1.data.extraction.fields.documentTotal.value === 25420000, S(s1));
  let r = await call(c1.cookie, 'POST', '/purchase-orders', fromExtraction(s1.data.extraction, `${RUN}-A`));
  const poA = r.data?.purchaseOrder;
  if (poA) created.push(poA.id);
  expect('POST /api/purchase-orders -> 201 DRAFT, checks pass', r.status === 201 && poA.status === 'DRAFT' && poA.checks.ok, S(r));
  r = await call(c1.cookie, 'POST', `/purchase-orders/${poA.id}/pdf/confirm`, { key: s1.key, fileName: 'sample_1_digital.pdf' });
  expect('PDF attached to the PO', r.status === 200, S(r));
  r = await call(c1.cookie, 'POST', `/purchase-orders/${poA.id}/submit`);
  expect('POST /:id/submit -> SUBMITTED', r.status === 200 && r.data.purchaseOrder.status === 'SUBMITTED', S(r));
  expect('creator1 cannot edit the submitted PO -> 409', (await call(c1.cookie, 'PATCH', `/purchase-orders/${poA.id}`, { vendorName: 'x' })).status === 409);
  expect('creator1 cannot approve -> 403', (await call(c1.cookie, 'POST', `/purchase-orders/${poA.id}/approve`)).status === 403);

  console.log('\n== PDF access');
  r = await call(c1.cookie, 'GET', `/purchase-orders/${poA.id}/pdf`);
  const pdfRes = r.status === 200 ? await fetch(r.data.url) : null;
  const head = pdfRes ? Buffer.from(await pdfRes.arrayBuffer()).subarray(0, 5).toString() : '';
  expect('owner opens original PDF via signed URL (%PDF-, application/pdf)', r.status === 200 && pdfRes.status === 200 && head === '%PDF-' && pdfRes.headers.get('content-type').startsWith('application/pdf'), S(r));
  expect('approver1 can open it (PO submitted)', (await call(a1.cookie, 'GET', `/purchase-orders/${poA.id}/pdf`)).status === 200);
  expect('creator2 cannot open it -> 404', (await call(c2.cookie, 'GET', `/purchase-orders/${poA.id}/pdf`)).status === 404);
  expect('creator2 cannot open the PO -> 404', (await call(c2.cookie, 'GET', `/purchase-orders/${poA.id}`)).status === 404);
  expect('no session -> 401', (await call(null, 'GET', `/purchase-orders/${poA.id}/pdf`)).status === 401);
  const key = decodeURIComponent(new URL(r.data.url).pathname.split('/object/sign/')[1] ?? '');
  const pub = await fetch(`${new URL(r.data.url).origin}/storage/v1/object/public/${key}`);
  expect('public URL without a signed token is refused (private bucket)', pub.status >= 400, pub.status);

  console.log('\n== approver1: reject, creator1 resubmits, approver1 approves');
  r = await call(a1.cookie, 'GET', '/purchase-orders?view=pending');
  expect('GET ?view=pending lists the PO for approver1', r.status === 200 && r.data.items.some((p) => p.id === poA.id));
  expect('creator1 cannot open the approval queue -> 403', (await call(c1.cookie, 'GET', '/purchase-orders?view=pending')).status === 403);
  expect('reject without a reason -> 400', (await call(a1.cookie, 'POST', `/purchase-orders/${poA.id}/reject`, { reason: '  ' })).status === 400);
  r = await call(a1.cookie, 'POST', `/purchase-orders/${poA.id}/reject`, { reason: 'Please confirm the HY-118 rate' });
  expect('reject with reason -> REJECTED', r.status === 200 && r.data.purchaseOrder.status === 'REJECTED', S(r));
  r = await call(c1.cookie, 'PATCH', `/purchase-orders/${poA.id}`, { vendorName: 'ABC Industries Pvt Ltd' });
  expect('creator1 edits the REJECTED PO -> 200', r.status === 200, S(r));
  r = await call(c1.cookie, 'POST', `/purchase-orders/${poA.id}/submit`);
  expect('resubmit -> SUBMITTED (same PO)', r.status === 200 && r.data.purchaseOrder.id === poA.id && r.data.purchaseOrder.status === 'SUBMITTED');
  r = await call(a1.cookie, 'POST', `/purchase-orders/${poA.id}/approve`, { remark: 'Rate confirmed with vendor' });
  expect('approve with remark -> APPROVED', r.status === 200 && r.data.purchaseOrder.status === 'APPROVED', S(r));
  expect('second approve -> 409', (await call(a1.cookie, 'POST', `/purchase-orders/${poA.id}/approve`)).status === 409);
  expect('edit after approval -> 409', (await call(c1.cookie, 'PATCH', `/purchase-orders/${poA.id}`, { vendorName: 'x' })).status === 409);
  r = await call(c1.cookie, 'GET', `/purchase-orders/${poA.id}`);
  const actions = r.data.purchaseOrder.history.map((x) => x.action).join(',');
  expect('history: CREATE,ATTACH_PDF,SUBMIT,REJECT,RESUBMIT,APPROVE with reason and remark', actions === 'CREATE,ATTACH_PDF,SUBMIT,REJECT,RESUBMIT,APPROVE' && r.data.purchaseOrder.history.some((x) => x.remark === 'Please confirm the HY-118 rate') && r.data.purchaseOrder.history.at(-1).remark === 'Rate confirmed with vendor', actions);
  expect('approved PDF still opens for approver1', (await call(a1.cookie, 'GET', `/purchase-orders/${poA.id}/pdf`)).status === 200);

  console.log('\n== lead1: self-approval is blocked');
  r = await call(l1.cookie, 'POST', '/purchase-orders', { poNumber: `${RUN}-L`, poDate: '20-11-2026', vendorName: 'Glass Bottle Co', documentTotal: '45000', lineItems: [{ sku: 'PK-50', description: 'Amber bottle 100ml', quantity: '3000', unitPrice: '15.00' }] });
  const poL = r.data?.purchaseOrder;
  if (poL) created.push(poL.id);
  expect('lead1 creates and submits a PO', r.status === 201 && (await call(l1.cookie, 'POST', `/purchase-orders/${poL.id}/submit`)).status === 200);
  r = await call(l1.cookie, 'GET', `/purchase-orders/${poL.id}`);
  expect('lead1 sees selfApprovalBlocked, no approve/reject permission', r.data.purchaseOrder.permissions.selfApprovalBlocked && !r.data.purchaseOrder.permissions.canApprove && !r.data.purchaseOrder.permissions.canReject);
  expect('lead1 approves own PO -> 403', (await call(l1.cookie, 'POST', `/purchase-orders/${poL.id}/approve`)).status === 403);
  expect('lead1 rejects own PO -> 403', (await call(l1.cookie, 'POST', `/purchase-orders/${poL.id}/reject`, { reason: 'self' })).status === 403);
  r = await call(a1.cookie, 'POST', `/purchase-orders/${poL.id}/approve`);
  expect("approver1 can approve lead1's PO", r.status === 200 && r.data.purchaseOrder.status === 'APPROVED');

  console.log('\n== validation failures');
  const s2 = await intake(c1.cookie, sample('sample_2_mismatch.pdf'), 'sample_2_mismatch.pdf');
  r = await call(c1.cookie, 'POST', '/purchase-orders', fromExtraction(s2.data.extraction, `${RUN}-M`));
  const poM = r.data?.purchaseOrder;
  if (poM) created.push(poM.id);
  expect('sample 2 saved as draft with the ₹18,000.00 mismatch flagged', r.status === 201 && poM.checks.errors.some((e) => /difference of ₹18,000\.00/.test(e.message)), S(r));
  r = await call(c1.cookie, 'POST', `/purchase-orders/${poM.id}/submit`);
  expect('submit with mismatched totals -> 400', r.status === 400, S(r));
  r = await call(c1.cookie, 'POST', '/purchase-orders', { poNumber: `${RUN}-I`, lineItems: [{ sku: 'X', quantity: '5', unitPrice: '' }] });
  expect('row with missing unit price -> 400 at lineItems.0.unitPrice', r.status === 400 && r.data.fields?.['lineItems.0.unitPrice'], S(r));
  r = await call(c2.cookie, 'POST', '/purchase-orders', { poNumber: ` ${RUN.toLowerCase()}-a ` });
  expect('duplicate PO number (case/space variant, other creator) -> 409', r.status === 409 && /already exists/.test(r.data.error), S(r));
  r = await call(c1.cookie, 'POST', '/purchase-orders/check', { poNumber: `${RUN}-Z`, poDate: '31-02-2026' });
  expect('invalid date -> 400 field error', r.status === 400 && r.data.fields?.poDate, S(r));
  expect('approver-only user creating a PO -> 403', (await call(a1.cookie, 'POST', '/purchase-orders', { poNumber: `${RUN}-Q` })).status === 403);
  const s4 = await intake(c1.cookie, sample('sample_4_garbled.pdf'), 'sample_4_garbled.pdf');
  expect('scanned sample 4 read by OCR on the deployment (PO-2026-005, 4 lines, Rs. 1,91,400)', s4.status === 200 && s4.data.extraction.method === 'ocr' && s4.data.extraction.fields.poNumber.value === 'PO-2026-005' && s4.data.extraction.lineItems.items.length === 4 && s4.data.extraction.lineItems.calculatedTotalPaise === 19140000, S(s4));
  globalThis.__intakeKeys = [s2.key, s4.key];

  console.log('\n== list routes');
  expect("GET ?view=mine: creator2 does not see creator1's POs", !(await call(c2.cookie, 'GET', '/purchase-orders?view=mine')).data.items.some((p) => p.id === poA.id));
  r = await call(a1.cookie, 'GET', '/purchase-orders?view=all');
  expect('GET ?view=all for approver1 includes the approved POs', r.status === 200 && r.data.items.some((p) => p.id === poA.id));
  expect('logout -> 204, old cookie then 401', (await call(c2.cookie, 'POST', '/auth/logout')).status === 204 && (await call(c2.cookie, 'GET', '/auth/me')).status === 401);
} catch (err) {
  fail++;
  console.log(`CRASH  ${err.message}${err.cause ? ` (${err.cause.code ?? ''} ${err.cause.message ?? ''})` : ''}`);
} finally {
  console.log(`\n== cleanup${KEEP ? ' skipped (--keep)' : ''}`);
  if (!KEEP) {
    const health = await (await fetch(`${BASE}/api/health`)).json();
    const conn = await mongoose.createConnection(process.env.MONGODB_URI, { dbName: health.database.name }).asPromise();
    const db = conn.db;
    const pos = await db.collection('purchaseorders').find({ poNumber: new RegExp(`^${RUN}-`) }).toArray();
    const ids = pos.map((p) => p._id);
    const keys = [...pos.flatMap((p) => [p.sourceFile?.storageKey, ...(p.replacedFiles ?? []).map((f) => f.storageKey)]), ...(globalThis.__intakeKeys ?? [])].filter(Boolean);
    const SB = process.env.SUPABASE_URL.replace(/\/+$/, '');
    const sk = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const del = keys.length ? await fetch(`${SB}/storage/v1/object/${health.storage.bucket}`, { method: 'DELETE', headers: { apikey: sk, ...(sk.startsWith('eyJ') ? { Authorization: `Bearer ${sk}` } : {}), 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: keys }) }).then((x) => x.json()) : [];
    const lines = await db.collection('polineitems').deleteMany({ purchaseOrder: { $in: ids } });
    const hist = await db.collection('poactionhistories').deleteMany({ purchaseOrder: { $in: ids } });
    const gone = await db.collection('purchaseorders').deleteMany({ _id: { $in: ids } });
    const cache = await db.collection('extractioncaches').deleteMany({ sha256: { $in: [...hashes] } });
    console.log(`      removed ${gone.deletedCount} POs, ${lines.deletedCount} line items, ${hist.deletedCount} history entries, ${Array.isArray(del) ? del.length : 0} files, ${cache.deletedCount} cache entries`);
    expect('nothing from this run left in the database', (await db.collection('purchaseorders').countDocuments({ poNumber: new RegExp(`^${RUN}`, 'i') })) === 0);
    await conn.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
