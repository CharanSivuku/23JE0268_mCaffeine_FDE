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

// ---------------- Level 2: line items ----------------
const items = (r) => r.lineItems.items.map((i) => [i.sku, i.description, i.quantity, i.unitPricePaise, i.lineTotalPaise]);
const sum = (r) => r.lineItems.items.reduce((s, i) => s + (i.lineTotalPaise ?? 0), 0);
const top = (extra = []) => [
  [200, 800, 'PEP BRANDS PVT. LTD.', 14], [240, 770, 'PURCHASE ORDER', 14],
  [50, 740, 'PO Number : PO-2026-050'], [350, 740, 'PO Date : 15-11-2026'], [50, 725, 'Vendor : ABC Industries'],
  ...extra,
];

test('L2 sample 1: five items in order, wrapped description joined, total ₹2,54,200', async () => {
  const r = await extractPoFromPdf(readFileSync(`${SAMPLES}/sample_1_digital.pdf`));
  assert.equal(r.lineItems.status, 'extracted');
  assert.deepEqual(items(r), [
    ['MC-001', 'Body Wash 200ml', 500, 12000, 6000000],
    ['MC-014', 'Coffee Face Scrub 100g', 300, 9500, 2850000],
    ['HY-203', 'Sunscreen SPF50 50ml', 200, 18000, 3600000],
    ['MC-027', 'Coffee Body Scrub with Arabica Extract and Walnut Shell 250g', 150, 21000, 3150000],
    ['HY-118', 'Vitamin C Face Serum 30ml', 400, 24550, 9820000],
  ]);
  assert.equal(sum(r), 25420000);
  assert.equal(r.fields.documentTotal.value, 25420000);
  assert.ok(r.lineItems.items.every((i) => i.issues.length === 0));
});

test('L2 sample 2: items add up to ₹1,24,500 while the printed total stays ₹1,42,500 (nothing adjusted)', async () => {
  const r = await extractPoFromPdf(readFileSync(`${SAMPLES}/sample_2_mismatch.pdf`));
  assert.deepEqual(items(r), [
    ['MC-001', 'Body Wash 200ml', 500, 12000, 6000000],
    ['MC-014', 'Coffee Face Scrub 100g', 300, 9500, 2850000],
    ['HY-203', 'Sunscreen SPF50 50ml', 200, 18000, 3600000],
  ]);
  assert.equal(r.lineItems.calculatedTotalPaise, 12450000);
  assert.equal(r.fields.documentTotal.value, 14250000);
  assert.equal(r.fields.documentTotal.value - r.lineItems.calculatedTotalPaise, 1800000); // ₹18,000
});

test('L2 sample 4 (garbled): no line items invented', async () => {
  const r = await extractPoFromPdf(readFileSync(`${SAMPLES}/sample_4_garbled.pdf`));
  assert.equal(r.lineItems.status, 'not_found');
  assert.deepEqual(r.lineItems.items, []);
});

test('L2 other labels: Sr. / Item Code / Particulars / Quantity / Rate / Value with Rs. and INR formats', async () => {
  const pdf = makePdf(top([
    [40, 680, 'Sr.'], [70, 680, 'Item Code'], [150, 680, 'Particulars'], [340, 680, 'Quantity'], [410, 680, 'Rate'], [490, 680, 'Value'],
    [40, 660, '1'], [70, 660, 'PK-50'], [150, 660, 'Amber Bottle 100ml'], [350, 660, '3,000'], [405, 660, 'Rs. 15.00'], [480, 660, 'Rs. 45,000.00'],
    [40, 640, '2'], [70, 640, 'LB-07'], [150, 640, 'Printed Label 5x7cm'], [350, 640, '10000'], [405, 640, 'INR 1.25'], [480, 640, 'Rs 12,500/-'],
    [300, 600, 'Grand Total : Rs. 57,500.00'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.deepEqual(items(r), [
    ['PK-50', 'Amber Bottle 100ml', 3000, 1500, 4500000],
    ['LB-07', 'Printed Label 5x7cm', 10000, 125, 1250000],
  ]);
  assert.equal(r.lineItems.status, 'extracted');
  assert.ok(r.lineItems.columns.includes('serial'));
});

test('L2 description wrapped over three lines; notes before and after the table ignored', async () => {
  const pdf = makePdf(top([
    [50, 700, 'Please deliver to Bhiwandi warehouse between 10 am and 5 pm.'],
    [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount'],
    [50, 660, 'GB-01'], [110, 660, 'Gift Box Set containing'], [350, 660, '50'], [410, 660, '400.00'], [500, 660, '20,000.00'],
    [110, 648, 'Body Wash, Face Scrub and'],
    [110, 636, 'Travel Pouch'],
    [50, 616, 'MC-001'], [110, 616, 'Body Wash 200ml'], [350, 616, '10'], [410, 616, '120.00'], [500, 616, '1,200.00'],
    [300, 590, 'PO TOTAL : 21,200.00'],
    [50, 560, 'Terms: 45 days. Goods once sold will not be taken back.'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.deepEqual(items(r), [
    ['GB-01', 'Gift Box Set containing Body Wash, Face Scrub and Travel Pouch', 50, 40000, 2000000],
    ['MC-001', 'Body Wash 200ml', 10, 12000, 120000],
  ]);
  assert.equal(r.lineItems.status, 'extracted');
});

test('L2 table across two pages with a repeated page header and column header', async () => {
  const header = [[50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount']];
  const pdf = makePdf([
    top([...header,
      [50, 660, 'A-1'], [110, 660, 'Item one'], [350, 660, '1'], [410, 660, '100.00'], [500, 660, '100.00'],
      [50, 640, 'A-2'], [110, 640, 'Item two'], [350, 640, '2'], [410, 640, '100.00'], [500, 640, '200.00'],
      [450, 40, 'Page 1 of 2'],
    ]),
    [
      [200, 800, 'PEP BRANDS PVT. LTD.', 14], [50, 780, 'PO-2026-050 (continued)'],
      ...header,
      [50, 660, 'A-3'], [110, 660, 'Item three'], [350, 660, '3'], [410, 660, '100.00'], [500, 660, '300.00'],
      [300, 620, 'PO TOTAL : 600.00'],
      [450, 40, 'Page 2 of 2'],
    ],
  ], { pages: true });
  const r = await extractPoFromPdf(pdf);
  assert.deepEqual(r.lineItems.items.map((i) => i.sku), ['A-1', 'A-2', 'A-3']);
  assert.deepEqual(r.lineItems.items.map((i) => i.lineNo), [1, 2, 3]);
  assert.equal(sum(r), 60000);
});

test('L2 incomplete row: missing unit price stays empty (not computed from the total)', async () => {
  const pdf = makePdf(top([
    [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount'],
    [50, 660, 'MC-001'], [110, 660, 'Body Wash 200ml'], [350, 660, '500'], [500, 660, '60,000.00'],
    [300, 620, 'PO TOTAL : 60,000.00'],
  ]));
  const r = await extractPoFromPdf(pdf);
  const [item] = r.lineItems.items;
  assert.equal(item.unitPricePaise, null);
  assert.equal(item.quantity, 500);
  assert.equal(item.lineTotalPaise, 6000000);
  assert.ok(item.issues.some((x) => x.field === 'unitPrice' && /missing/i.test(x.message)));
  assert.equal(r.lineItems.status, 'partial');
});

test('L2 unreadable cells: "five" and "12O.00" (letter O) become empty with issues', async () => {
  const pdf = makePdf(top([
    [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount'],
    [50, 660, 'MC-001'], [110, 660, 'Body Wash 200ml'], [350, 660, 'five'], [410, 660, '120.00'], [500, 660, '600.00'],
    [50, 640, 'MC-014'], [110, 640, 'Face Scrub'], [350, 640, '3'], [410, 640, '12O.00'], [500, 640, '360.00'],
    [300, 620, 'PO TOTAL : 960.00'],
  ]));
  const r = await extractPoFromPdf(pdf);
  const [a, b] = r.lineItems.items;
  assert.equal(a.quantity, null);
  assert.ok(a.issues.some((x) => x.field === 'quantity'));
  assert.equal(b.unitPricePaise, null);
  assert.ok(b.issues.some((x) => x.field === 'unitPrice'));
  assert.equal(a.unitPricePaise, 12000); // the readable cells are still kept
});

test('L2 wrong row maths is reported, not corrected', async () => {
  const pdf = makePdf(top([
    [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount'],
    [50, 660, 'MC-001'], [110, 660, 'Body Wash 200ml'], [350, 660, '500'], [410, 660, '120.00'], [500, 660, '6,000.00'],
    [300, 620, 'PO TOTAL : 6,000.00'],
  ]));
  const [item] = (await extractPoFromPdf(pdf)).lineItems.items;
  assert.equal(item.lineTotalPaise, 600000); // as printed (₹6,000), not 500 × 120 = ₹60,000
  assert.ok(item.issues.some((x) => /does not match/.test(x.message)));
});

test('L2 a note inside the table is ignored with a warning, not glued to a description', async () => {
  const pdf = makePdf(top([
    [50, 680, 'SKU'], [110, 680, 'Description'], [350, 680, 'Qty'], [410, 680, 'Unit Price'], [500, 680, 'Amount'],
    [50, 660, 'MC-001'], [110, 660, 'Body Wash 200ml'], [350, 660, '10'], [410, 660, '120.00'], [500, 660, '1,200.00'],
    [50, 648, 'Note: samples are free of cost'],
    [50, 628, 'MC-014'], [110, 628, 'Face Scrub'], [350, 628, '2'], [410, 628, '95.00'], [500, 628, '190.00'],
    [300, 600, 'PO TOTAL : 1,390.00'],
  ]));
  const r = await extractPoFromPdf(pdf);
  assert.deepEqual(r.lineItems.items.map((i) => i.description), ['Body Wash 200ml', 'Face Scrub']);
  assert.ok(r.lineItems.warnings.some((w) => /Ignored text/.test(w)));
});

test('L2 header fields but no table: no items invented', async () => {
  const r = await extractPoFromPdf(makePdf(top([[300, 600, 'PO TOTAL : 1,000.00'], [50, 560, 'Item list attached separately.']])));
  assert.equal(r.status, 'extracted');
  assert.equal(r.lineItems.status, 'not_found');
  assert.deepEqual(r.lineItems.items, []);
});
