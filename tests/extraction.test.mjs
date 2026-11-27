// Level 1 extraction tests: the four provided samples (values checked against the
// documents by hand) plus generated PDFs for each variation and failure mode.
// Run: node --test tests/extraction.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractPoFromPdf } from '../server/services/extraction/index.js';
import { makePdf } from './fixtures/makePdf.mjs';

const SAMPLES = process.env.SAMPLES_DIR || fileURLToPath(new URL('./fixtures/samples', import.meta.url));
const values = (r) => Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, v.value]));
const header = (extra = []) => [
  [200, 800, 'PEP BRANDS PVT. LTD.', 14],
  [240, 770, 'PURCHASE ORDER', 14],
  ...extra,
  [50, 600, 'SKU     Description     Qty     Unit Price     Amount'],
  [50, 580, 'MC-001  Body Wash 200ml  500  120.00  60,000.00'],
];

for (const [file, expected] of [
  ['sample_1_digital.pdf', { poNumber: 'PO-2026-001', poDate: '2026-11-15', vendorName: 'ABC Industries', documentTotal: 25420000 }],
  ['sample_2_mismatch.pdf', { poNumber: 'PO-2026-003', poDate: '2026-11-20', vendorName: 'XYZ Cosmetics LLP', documentTotal: 14250000 }],
  ['sample_3_resent.pdf', { poNumber: 'PO-2026-001', poDate: '2026-11-15', vendorName: 'ABC Industries', documentTotal: 25420000 }],
]) {
  test(`sample: ${file}`, { skip: !existsSync(`${SAMPLES}/${file}`) && 'samples not available' }, async () => {
    const r = await extractPoFromPdf(readFileSync(`${SAMPLES}/${file}`));
    assert.equal(r.status, 'extracted');
    assert.equal(r.method, 'text_layer');
    assert.deepEqual(values(r), expected);
  });
}

test('sample: sample_4_garbled.pdf is unreadable and fills nothing', { skip: !existsSync(`${SAMPLES}/sample_4_garbled.pdf`) && 'samples not available' }, async () => {
  const r = await extractPoFromPdf(readFileSync(`${SAMPLES}/sample_4_garbled.pdf`));
  assert.equal(r.status, 'unreadable');
  assert.equal(r.reason, 'garbled_text');
  assert.deepEqual(r.fields, {});
});

test('boxed grid: "Purchase Order No." / "Order Date" labels with values in the cell below, Rs. amounts, Grand Total', async () => {
  const pdf = makePdf(header([
    [50, 730, 'Purchase Order No.'], [300, 730, 'Order Date'],
    [50, 715, 'PO/2026/0458'], [300, 715, '15 November 2026'],
    [50, 690, 'Supplier Name : Glass Bottle Co.'],
    [50, 540, 'Sub Total : Rs. 1,20,000.00'],
    [50, 520, 'GST 5% : Rs. 6,000.00'],
    [50, 500, 'Grand Total : Rs. 126000'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.equal(r.status, 'extracted');
  assert.deepEqual(values(r), { poNumber: 'PO/2026/0458', poDate: '2026-11-15', vendorName: 'Glass Bottle Co.', documentTotal: 12600000 });
});

test('"Order No." label, slash date, "Rs 1,24,500/-" total, Sub Total ignored', async () => {
  const pdf = makePdf(header([
    [50, 730, 'Order No. : HY-77-2026'], [350, 730, 'Date : 15/11/2026'],
    [50, 710, 'Vendor Name : Sunrise Packaging'],
    [50, 540, 'Sub Total : 1,00,000'],
    [50, 520, 'Total : Rs 1,24,500/-'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.deepEqual(values(r), { poNumber: 'HY-77-2026', poDate: '2026-11-15', vendorName: 'Sunrise Packaging', documentTotal: 12450000 });
});

test('INR without decimals and dotted date', async () => {
  const pdf = makePdf(header([
    [50, 730, 'PO No: MC/PO/991'], [350, 730, 'PO Date: 01.12.2026'],
    [50, 710, 'Vendor: Coffee Roasters LLP'],
    [50, 520, 'PO Total: INR 1,24,500'],
  ]));
  assert.deepEqual(values(await extractPoFromPdf(pdf)), { poNumber: 'MC/PO/991', poDate: '2026-12-01', vendorName: 'Coffee Roasters LLP', documentTotal: 12450000 });
});

test('two different PO numbers: field left empty with a warning (no guessing)', async () => {
  const pdf = makePdf(header([
    [50, 730, 'PO Number : PO-2026-010'], [350, 730, 'PO Date : 15-11-2026'],
    [50, 710, 'Vendor : ABC Industries'],
    [50, 300, 'PO Number : PO-2026-011'],
    [50, 520, 'PO Total : 60,000.00'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.equal(r.status, 'partial');
  assert.equal(r.fields.poNumber, undefined);
  assert.ok(r.warnings.some((w) => /more than once/.test(w)));
});

test('impossible date (31-02-2026) is not filled', async () => {
  const pdf = makePdf(header([[50, 730, 'PO Number : PO-2026-020'], [350, 730, 'PO Date : 31-02-2026'], [50, 710, 'Vendor : ABC'], [50, 520, 'PO Total : 60,000.00']]));
  const r = await extractPoFromPdf(pdf);
  assert.equal(r.fields.poDate, undefined);
  assert.ok(r.missing.includes('poDate'));
  assert.equal(r.fields.poNumber.value, 'PO-2026-020');
});

test('scanned / image-only page: no text layer -> unreadable', async () => {
  const r = await extractPoFromPdf(makePdf([], { drawOnly: true }));
  assert.equal(r.status, 'unreadable');
  assert.equal(r.reason, 'no_text_layer');
  assert.deepEqual(r.fields, {});
});

test('a few stray characters (stamp on a scan) still count as no text layer', async () => {
  const r = await extractPoFromPdf(makePdf([[500, 50, 'Page 1 of 1']]));
  assert.equal(r.reason, 'no_text_layer');
});

test('ASCII gibberish (broken font map) -> garbled, nothing filled', async () => {
  const junk = Array.from({ length: 12 }, (_, i) => [50, 780 - i * 14, 'Xkq Zrtpl Mnbvcxz Qwrtps Dfghjkl Brrr Pqzt Wxyz Lkjhg Nmbv Trwq']);
  const r = await extractPoFromPdf(makePdf(junk));
  assert.equal(r.status, 'unreadable');
  assert.equal(r.reason, 'garbled_text');
});

test('readable text that is not a purchase order -> unreadable (not_a_po)', async () => {
  const prose = Array.from({ length: 8 }, (_, i) => [50, 780 - i * 14, 'The quarterly newsletter covers team updates, events and upcoming holidays for everyone.']);
  const r = await extractPoFromPdf(makePdf(prose));
  assert.equal(r.status, 'unreadable');
  assert.equal(r.reason, 'not_a_po');
});

test('corrupt file with a PDF header -> unreadable (parse_error), no throw', async () => {
  const r = await extractPoFromPdf(Buffer.from('%PDF-1.4\nthis is not really a pdf\n'));
  assert.equal(r.status, 'unreadable');
  assert.deepEqual(r.fields, {});
});
