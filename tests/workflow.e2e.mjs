// End-to-end checks of the PO workflow rules over HTTP, as the four seeded users.
// Usage:  node --env-file=.env tests/workflow.e2e.mjs [BASE_URL]
// Needs SEED_PASSWORD in the environment. Creates POs whose numbers start with
// the run prefix (printed at the end); remove them with tests/cleanup-test-pos.mjs.
//
// This test WRITES data, so it refuses to run unless the target API reports a
// database whose name ends in "_test" (GET /api/health). Start the API with
// MONGODB_DB_NAME=pep_brands_fde_test, or pass --allow-non-test-db deliberately.
const BASE = process.argv.slice(2).find((a) => !a.startsWith('--')) || 'http://localhost:3001';
const PW = process.env.SEED_PASSWORD;
if (!PW) throw new Error('SEED_PASSWORD is not set');
const RUN = `ZZTEST-${Date.now().toString(36).toUpperCase()}`;

let pass = 0, fail = 0;
function expect(name, cond, extra = '') {
  cond ? pass++ : fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${!cond && extra ? `  -> ${extra}` : ''}`);
}

async function call(cookie, method, path, body) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, data };
}

async function login(identifier) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: PW }),
  });
  if (res.status !== 200) throw new Error(`login ${identifier} -> ${res.status}`);
  return res.headers.get('set-cookie').split(';')[0];
}

const sample = (n, total = '124500.00') => ({
  poNumber: `${RUN}-${n}`,
  poDate: '15-11-2026',
  vendorName: 'ABC Industries',
  documentTotal: total,
  lineItems: [
    { sku: 'MC-001', description: 'Body Wash 200ml', quantity: 500, unitPrice: '120.00', lineTotal: '60,000.00' },
    { sku: 'MC-014', description: 'Coffee Face Scrub 100g', quantity: 300, unitPrice: '95.00', lineTotal: '28,500.00' },
    { sku: 'HY-203', description: 'Sunscreen SPF50 50ml', quantity: 200, unitPrice: '180.00', lineTotal: '36,000.00' },
  ],
});

const health = await fetch(`${BASE}/api/health`).then((r) => r.json()).catch(() => null);
const dbName = health?.database?.name;
if (!dbName?.endsWith('_test') && !process.argv.includes('--allow-non-test-db')) {
  console.error(`Refusing to run: ${BASE} uses database "${dbName ?? 'unknown'}", not a *_test database.`);
  process.exit(2);
}
console.log(`Target ${BASE} (database ${dbName})`);

// Name the section in progress, so a crash (e.g. a dropped connection) says where it happened.
let section = 'login';
const origLog = console.log;
console.log = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('\n== ')) section = args[0].slice(4);
  origLog(...args);
};
process.on('uncaughtException', (err) => {
  origLog(`\nCRASH during "${section}" at ${new Date().toISOString()}: ${err.message}${err.cause ? ` (cause: ${err.cause.code ?? ''} ${err.cause.message})` : ''}`);
  origLog(`${pass} passed, ${fail} failed before the crash. Test PO prefix: ${RUN}`);
  process.exit(3);
});

const [c1, c2, a1, l1] = await Promise.all(['creator1', 'creator2', 'approver1', 'lead1@pepbrands.example'].map(login));
const S = (r) => `${r.status} ${JSON.stringify(r.data)?.slice(0, 160)}`;

console.log('\n== 401: no session');
expect('list without login -> 401', (await call(null, 'GET', '/purchase-orders?view=mine')).status === 401);
expect('create without login -> 401', (await call(null, 'POST', '/purchase-orders', sample('X'))).status === 401);
expect('approve without login -> 401', (await call(null, 'POST', '/purchase-orders/000000000000000000000000/approve')).status === 401);

console.log('\n== create + role checks');
let r = await call(c1, 'POST', '/purchase-orders', { ...sample(1, '142500.00'), status: 'APPROVED', createdBy: 'x' });
const po1 = r.data?.purchaseOrder;
expect('creator1 creates PO -> 201 DRAFT', r.status === 201 && po1.status === 'DRAFT', S(r));
expect('mass-assigned status/createdBy ignored', po1?.status === 'DRAFT' && po1?.createdBy?.username === 'creator1');
expect('money stored as integer paise', po1?.documentTotalPaise === 14250000 && po1?.lineItems[0].lineTotalPaise === 6000000);
expect('date stored ISO', po1?.poDate === '2026-11-15');
expect('history has CREATE', po1?.history.length === 1 && po1.history[0].action === 'CREATE');
r = await call(a1, 'POST', '/purchase-orders', sample(99));
expect('approver-only user creates PO -> 403', r.status === 403, S(r));
r = await call(c2, 'POST', '/purchase-orders', { ...sample(1), poNumber: ` ${RUN.toLowerCase()}-1 ` });
expect('duplicate PO number (case/space variant) -> 409', r.status === 409 && /already exists/.test(r.data?.error), S(r));
expect('duplicate message does not leak owner', !JSON.stringify(r.data).includes('creator1'));
r = await call(c1, 'POST', '/purchase-orders', { ...sample(98), poDate: '31-02-2026', documentTotal: 'abc' });
expect('invalid date/amount -> 400 with field errors', r.status === 400 && r.data?.fields?.poDate && r.data?.fields?.documentTotal, S(r));

console.log('\n== ownership: other creators cannot see or touch it');
for (const [what, m, p, b] of [
  ['GET', 'GET', `/purchase-orders/${po1.id}`],
  ['PATCH', 'PATCH', `/purchase-orders/${po1.id}`, { vendorName: 'Hacked' }],
  ['submit', 'POST', `/purchase-orders/${po1.id}/submit`],
]) {
  r = await call(c2, m, p, b);
  expect(`creator2 ${what} creator1's PO -> 404`, r.status === 404, S(r));
}
r = await call(c2, 'GET', '/purchase-orders?view=mine');
expect("creator2's list excludes creator1's PO", !r.data.items.some((x) => x.id === po1.id));
r = await call(a1, 'GET', `/purchase-orders/${po1.id}`);
expect("approver cannot open someone's DRAFT -> 404", r.status === 404, S(r));
expect('bad id -> 404', (await call(c1, 'GET', '/purchase-orders/not-an-id')).status === 404);
r = await call(c2, 'GET', '/purchase-orders?view=pending');
expect('creator opens approval queue -> 403', r.status === 403);

console.log('\n== submit runs the checks on the server');
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/submit`);
expect('submit with wrong total -> 400 + PO maths error', r.status === 400 && r.data?.checks?.errors?.some((e) => e.field === 'documentTotal'), S(r));
r = await call(c1, 'PATCH', `/purchase-orders/${po1.id}`, { documentTotal: '₹1,24,500.00', status: 'APPROVED' });
expect('creator fixes total in DRAFT -> 200, status unchanged', r.status === 200 && r.data.purchaseOrder.status === 'DRAFT', S(r));
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/submit`);
expect('submit -> SUBMITTED', r.status === 200 && r.data.purchaseOrder.status === 'SUBMITTED', S(r));
r = await call(c1, 'PATCH', `/purchase-orders/${po1.id}`, { vendorName: 'Changed' });
expect('edit SUBMITTED PO -> 409', r.status === 409, S(r));
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/submit`);
expect('submit twice -> 409', r.status === 409, S(r));

console.log('\n== approver rules');
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/approve`);
expect('creator approves own PO -> 403', r.status === 403, S(r));
r = await call(c2, 'POST', `/purchase-orders/${po1.id}/approve`);
expect("creator2 approves creator1's PO -> 403", r.status === 403, S(r));
r = await call(a1, 'GET', '/purchase-orders?view=pending');
expect('approver queue shows the SUBMITTED PO', r.data.items.some((x) => x.id === po1.id));
r = await call(a1, 'PATCH', `/purchase-orders/${po1.id}`, { vendorName: 'Approver edit' });
expect('approver edits PO -> 403', r.status === 403, S(r));
r = await call(a1, 'POST', `/purchase-orders/${po1.id}/reject`, {});
expect('reject without reason -> 400', r.status === 400, S(r));
r = await call(a1, 'POST', `/purchase-orders/${po1.id}/reject`, { reason: '   ' });
expect('reject with blank reason -> 400', r.status === 400, S(r));
r = await call(a1, 'POST', `/purchase-orders/${po1.id}/reject`, { reason: 'Rate for MC-014 looks wrong' });
expect('rejection reason saved in history', r.data?.purchaseOrder.history.at(-1)?.action === 'REJECT' && r.data.purchaseOrder.history.at(-1).remark === 'Rate for MC-014 looks wrong');
expect('reject with reason -> REJECTED', r.status === 200 && r.data.purchaseOrder.status === 'REJECTED' && r.data.purchaseOrder.rejectionReason === 'Rate for MC-014 looks wrong', S(r));
r = await call(a1, 'POST', `/purchase-orders/${po1.id}/approve`);
expect('approve a REJECTED PO -> 409', r.status === 409, S(r));

console.log('\n== rejected PO: edit and resubmit the same PO');
r = await call(c1, 'PATCH', `/purchase-orders/${po1.id}`, { lineItems: sample(1).lineItems.map((l, i) => (i === 1 ? { ...l, unitPrice: '95.00' } : l)), vendorName: 'ABC Industries Pvt Ltd' });
expect('creator edits REJECTED PO -> 200', r.status === 200 && r.data.purchaseOrder.status === 'REJECTED', S(r));
r = await call(c1, 'POST', `/purchase-orders/${po1.id}/submit`);
expect('resubmit -> SUBMITTED', r.status === 200 && r.data.purchaseOrder.status === 'SUBMITTED');
expect('resubmit logged as RESUBMIT', r.data?.purchaseOrder.history.at(-1).action === 'RESUBMIT');
expect('same PO id kept, rejection reason cleared', r.data?.purchaseOrder.id === po1.id && r.data.purchaseOrder.rejectionReason === null);

console.log('\n== self-approval with both roles (lead1)');
r = await call(l1, 'POST', '/purchase-orders', sample(2));
const po2 = r.data.purchaseOrder;
await call(l1, 'POST', `/purchase-orders/${po2.id}/submit`);
r = await call(l1, 'GET', `/purchase-orders/${po2.id}`);
expect('lead1 sees selfApprovalBlocked, no approve button', r.data.purchaseOrder.permissions.selfApprovalBlocked && !r.data.purchaseOrder.permissions.canApprove);
r = await call(l1, 'POST', `/purchase-orders/${po2.id}/approve`);
expect('lead1 approves own PO -> 403', r.status === 403, S(r));
r = await call(l1, 'POST', `/purchase-orders/${po2.id}/reject`, { reason: 'self' });
expect('lead1 rejects own PO -> 403', r.status === 403, S(r));
r = await call(a1, 'POST', `/purchase-orders/${po2.id}/approve`, { remark: '  Checked against rate card  ' });
expect("approver1 approves lead1's PO -> 200", r.status === 200 && r.data.purchaseOrder.status === 'APPROVED', S(r));
expect('approval remark saved (trimmed) in history', r.data?.purchaseOrder.history.at(-1)?.action === 'APPROVE' && r.data.purchaseOrder.history.at(-1).remark === 'Checked against rate card');
expect('approval does not set a rejection reason', r.data?.purchaseOrder.rejectionReason === null);
expect('decidedBy returned on approve', r.data?.purchaseOrder.decidedBy?.username === 'approver1');

console.log('\n== concurrent approvals: exactly one wins');
const results = await Promise.all([a1, l1, a1, l1, a1, l1].map((c) => call(c, 'POST', `/purchase-orders/${po1.id}/approve`)));
const codes = results.map((x) => x.status).sort();
expect('6 parallel approves -> one 200, five 409', codes.filter((c) => c === 200).length === 1 && codes.filter((c) => c === 409).length === 5, codes.join(','));
r = await call(c1, 'GET', `/purchase-orders/${po1.id}`);
const actions = r.data.purchaseOrder.history.map((h) => h.action);
expect('history has exactly one APPROVE', actions.filter((a) => a === 'APPROVE').length === 1, actions.join(','));
expect('history order CREATE,SUBMIT,REJECT,RESUBMIT,APPROVE', actions.join() === 'CREATE,SUBMIT,REJECT,RESUBMIT,APPROVE', actions.join());
expect('history records actor + server time', r.data.purchaseOrder.history.every((h) => h.actor.username && h.at));
expect('approve without remark stores no remark', r.data.purchaseOrder.history.at(-1).remark === null);
expect('detail shows creator and decider', r.data.purchaseOrder.createdBy?.username === 'creator1' && ['approver1', 'lead1'].includes(r.data.purchaseOrder.decidedBy?.username));

console.log('\n== APPROVED is final');
for (const [what, c, m, p, b] of [
  ['edit', c1, 'PATCH', `/purchase-orders/${po1.id}`, { vendorName: 'After approval' }],
  ['edit line items', c1, 'PATCH', `/purchase-orders/${po1.id}`, { lineItems: [] }],
  ['submit', c1, 'POST', `/purchase-orders/${po1.id}/submit`],
  ['approve again', a1, 'POST', `/purchase-orders/${po1.id}/approve`],
  ['reject', a1, 'POST', `/purchase-orders/${po1.id}/reject`, { reason: 'late' }],
]) {
  r = await call(c, m, p, b);
  expect(`${what} on APPROVED -> 409`, r.status === 409, S(r));
}
r = await call(c1, 'GET', `/purchase-orders/${po1.id}`);
expect('approved PO unchanged (3 lines, vendor kept)', r.data.purchaseOrder.lineItems.length === 3 && r.data.purchaseOrder.vendorName === 'ABC Industries Pvt Ltd');

console.log('\n== no line items: not silently passed');
r = await call(c2, 'POST', '/purchase-orders', { ...sample(3), lineItems: [] });
expect('PO with no lines shows "Line items not checked"', r.data.purchaseOrder.checks.warnings.some((w) => /not checked/i.test(w)) && r.data.purchaseOrder.checks.lineItemsChecked === false);

console.log(`\n${pass} passed, ${fail} failed. Test PO prefix: ${RUN}`);
process.exitCode = fail ? 1 : 0;
