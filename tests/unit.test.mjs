// Pure unit tests: money and date parsing, totals checks, permission rules.
// Run: node --test tests/unit.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineTotalPaise, paiseToDecimalString, toPaise } from '../server/utils/money.js';
import { parseDateToIso } from '../server/utils/dates.js';
import { formatInr, runPoChecks } from '../server/services/poChecks.service.js';
import { assertCanDecide, assertCanModify, assertCanView, permissionsFor } from '../server/services/poPermissions.service.js';

test('currency: Indian formats all parse to the same paise', () => {
  for (const v of ['₹1,24,500.00', '₹ 1,24,500', 'Rs. 124500', 'Rs 1,24,500', 'rs.124500.00', 'INR 1,24,500', 'INR 124500.00', '124,500', '124500', 124500]) {
    assert.equal(toPaise(v), 12450000, String(v));
  }
});

test('currency: decimals, large values and invalid input', () => {
  assert.equal(toPaise('245.5'), 24550);
  assert.equal(toPaise('0.05'), 5);
  assert.equal(toPaise(120.5), 12050);
  assert.equal(toPaise('₹12,00,000.50'), 120000050);
  assert.equal(toPaise('1,234,567.89'), 123456789);
  for (const bad of ['', null, undefined, 'abc', '-5', '1.234', '120,5', '12,34', '1,2,3', '₹', 'Rs.', '12O.00', '1.2.3']) {
    assert.equal(toPaise(bad), null, String(bad));
  }
});

test('currency: integer paise arithmetic, no float drift', () => {
  assert.equal(lineTotalPaise(500, 12000), 6000000);
  assert.equal(lineTotalPaise(12.5, 9999), 124988); // 12.5 x ₹99.99 = ₹1,249.875 -> ₹1,249.88
  assert.equal(lineTotalPaise(3, 3333), 9999);
  assert.equal(lineTotalPaise(0.1, 3), 0);
  assert.equal(paiseToDecimalString(25420000), '254200.00');
  assert.equal(formatInr(25420000), '₹2,54,200.00');
  assert.equal(formatInr(1800000), '₹18,000.00');
  assert.equal(formatInr(5), '₹0.05');
  // 0.1 + 0.2 style drift cannot happen: sums are integers
  assert.equal([1010, 2020].reduce((a, b) => a + b, 0), 3030);
});

test('dates: day-month-year formats -> ISO, invalid calendar dates rejected', () => {
  for (const v of ['15-11-2026', '15/11/2026', '15.11.2026', '15 Nov 2026', '15 November 2026', '15-Nov-2026', '2026-11-15', '15 Nov. 2026']) {
    assert.equal(parseDateToIso(v), '2026-11-15', v);
  }
  assert.equal(parseDateToIso('1/2/2026'), '2026-02-01'); // day first
  assert.equal(parseDateToIso('29-02-2028'), '2028-02-29'); // leap year
  for (const bad of ['31-02-2026', '29-02-2025', '32-01-2026', '15-13-2026', '2026-02-30', 'Nov 15 2026', '15/11/26', '', null]) {
    assert.equal(parseDateToIso(bad), null, String(bad));
  }
});

const header = { poNumber: 'PO-1', poDate: '2026-11-15', vendorName: 'V', documentTotalPaise: 100000 };
test('totals: ₹1 tolerance boundary on PO maths', () => {
  const lines = [{ quantity: 1, unitPricePaise: 99900, lineTotalPaise: 99900 }];
  assert.equal(runPoChecks({ ...header, documentTotalPaise: 100000 }, lines).totalsMatch, true); // ₹1.00 off
  const r = runPoChecks({ ...header, documentTotalPaise: 100001 }, lines); // ₹1.01 off
  assert.equal(r.totalsMatch, false);
  assert.equal(r.differencePaise, 101);
  assert.match(r.errors.find((e) => e.field === 'documentTotal').message, /difference of ₹1\.01/);
});

test('totals: line maths ±₹1, required fields, positive values, no-lines warning', () => {
  let r = runPoChecks(header, [{ quantity: 2, unitPricePaise: 50000, lineTotalPaise: 100100 }]);
  assert.equal(r.errors.some((e) => e.field === 'lineItems.0.lineTotal'), false); // ₹1 off is fine
  r = runPoChecks(header, [{ quantity: 2, unitPricePaise: 50000, lineTotalPaise: 100101 }]);
  assert.ok(r.errors.some((e) => e.field === 'lineItems.0.lineTotal'));
  r = runPoChecks({}, []);
  assert.deepEqual(r.errors.map((e) => e.field).sort(), ['documentTotal', 'poDate', 'poNumber', 'vendorName']);
  assert.ok(r.warnings.some((w) => /not checked/.test(w)));
  assert.equal(r.lineItemsChecked, false);
  r = runPoChecks(header, [{ quantity: 0, unitPricePaise: -1, lineTotalPaise: 0 }]);
  assert.ok(r.errors.some((e) => e.field === 'lineItems.0.quantity'));
  assert.ok(r.errors.some((e) => e.field === 'lineItems.0.unitPrice'));
});

// Permission rules (pure): users and POs as plain objects.
const u = (id, ...roles) => ({ _id: id, roles });
const creator1 = u('c1', 'CREATOR'), creator2 = u('c2', 'CREATOR'), approver = u('a1', 'APPROVER'), lead = u('l1', 'CREATOR', 'APPROVER');
const po = (status, owner = 'c1') => ({ status, createdBy: owner });
const code = (fn) => { try { fn(); return 200; } catch (e) { return e.status; } };

test('RBAC: visibility (404 for other creators and for others\' drafts)', () => {
  assert.equal(code(() => assertCanView(po('DRAFT'), creator1)), 200);
  assert.equal(code(() => assertCanView(po('DRAFT'), creator2)), 404);
  assert.equal(code(() => assertCanView(po('SUBMITTED'), creator2)), 404);
  assert.equal(code(() => assertCanView(po('DRAFT'), approver)), 404);
  assert.equal(code(() => assertCanView(po('SUBMITTED'), approver)), 200);
  assert.equal(code(() => assertCanView(null, creator1)), 404);
});

test('RBAC: edit/submit only by the owner while DRAFT or REJECTED', () => {
  for (const s of ['DRAFT', 'REJECTED']) assert.equal(code(() => assertCanModify(po(s), creator1)), 200, s);
  for (const s of ['SUBMITTED', 'APPROVED']) assert.equal(code(() => assertCanModify(po(s), creator1)), 409, s);
  assert.equal(code(() => assertCanModify(po('DRAFT'), approver)), 403); // role
  assert.equal(code(() => assertCanModify(po('DRAFT'), creator2)), 404); // not visible
  assert.equal(code(() => assertCanModify(po('SUBMITTED'), lead)), 403); // visible to lead as approver, not owner
});

test('RBAC: approve/reject by an approver who is not the creator, only while SUBMITTED', () => {
  assert.equal(code(() => assertCanDecide(po('SUBMITTED'), approver, 'approve')), 200);
  assert.equal(code(() => assertCanDecide(po('SUBMITTED'), creator2, 'approve')), 403); // role first
  assert.equal(code(() => assertCanDecide(po('SUBMITTED', 'l1'), lead, 'approve')), 403); // self-approval
  assert.equal(code(() => assertCanDecide(po('SUBMITTED', 'l1'), lead, 'reject')), 403);
  for (const s of ['APPROVED', 'REJECTED']) assert.equal(code(() => assertCanDecide(po(s), approver, 'approve')), 409, s);
  assert.equal(code(() => assertCanDecide(po('DRAFT'), approver, 'approve')), 404); // drafts are private
  const p = permissionsFor(po('SUBMITTED', 'l1'), lead);
  assert.equal(p.canApprove, false);
  assert.equal(p.selfApprovalBlocked, true);
});
