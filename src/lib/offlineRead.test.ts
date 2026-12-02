import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readReceipt, readSpoken } from './offlineRead.ts';

const o = { categories: ['Meals', 'Fuel', 'Travel'], defaultCurrency: 'PKR', today: '2026-11-29' };
test('offline receipt: total not subtotal, tax, date, vendor, items', () => {
  const r = readReceipt(['Savour Foods', 'Blue Area Islamabad', 'Date: 27/11/2026  13:42', 'Chicken Pulao  2 x 450  900', 'Kabab  250', 'Sub Total  1,150',
    'GST 16%  184', 'Grand Total  1,334', 'Cash  1,500', 'Change  166', 'Thank you'].join('\n'), o);
  assert.equal(r.fields.amount.value, 1334);
  assert.equal(r.fields.tax.value, 184);
  assert.equal(r.fields.expense_date.value, '2026-11-27');
  assert.equal(r.fields.vendor.value, 'Savour Foods');
  assert.equal(r.fields.payment_method.value, 'cash');
  assert.deepEqual(r.line_items.map(i => [i.description, i.amount]), [['Chicken Pulao', 900], ['Kabab', 250]]);
});
test('offline voice: items, sum, yesterday', () => {
  const r = readSpoken('lunch 400 and taxi 600 yesterday', o);
  assert.equal(r.fields.amount.value, 1000);
  assert.equal(r.fields.expense_date.value, '2026-11-28');
  assert.deepEqual(r.line_items, [{ description: 'Lunch', amount: 400 }, { description: 'Taxi', amount: 600 }]);
});

test('offline receipt: OCRia text of a delivery slip (order no. not a price, OCR-mangled "Total")', () => {
  const r = readReceipt(['foodpanda', 'H6094', 'This is not a receipt', "Chucky's Chicken (DHA", '28.11.2026 20:53', 'hp0g-2648-ou13', 'Customer:', 'CASH',
    '3 Items', '2 × Mac n        Rs1', 'Fries        980.00', 'Loaded      Rs1', 'Tenders                 350.00', 'Subtotal                  Rs3,330.00', 'VAT', 'ota      Rs3,330.00'].join('\n'), o);
  assert.equal(r.fields.amount.value, 3330);
  assert.equal(r.fields.expense_date.value, '2026-11-28');
  assert.equal(r.fields.payment_method.value, 'cash');
  assert.ok(r.line_items.every(i => (i.amount ?? 0) >= 100), JSON.stringify(r.line_items));
});

test('offline receipt: delivery slip with wrapped prices (real OCRia output)', () => {
  const r = readReceipt(`--- Page 1 ---
       fOodpanda
        #6094
    This is not a receipt
Chucky's Chicken (DHA
  28.11.2026 20:53
   hpog-2648-ou13
       Customer:
    Usman Nauman
                 CASH
Cash On Delivery
  Pick up time
                21:19
              3 Items

    2 × Mac n                        Rs1
  Fries                           980.00
X Loaded                             Rs1
          Tenders                 350.00
         Box of 6
    Subtotal      Rs3,330.00
    VAT
    Total        Rs3,330.00`, o);
  assert.equal(r.fields.amount.value, 3330);
  assert.equal(r.fields.vendor.value, "Chucky's Chicken (DHA)");
  assert.deepEqual(r.line_items.map(i => [i.description, i.amount]), [['Mac n Fries', 1980], ['Loaded Tenders', 1350]]);
});

test('offline receipt: pharmacy bill with several totals picks the one paid', () => {
  const r = readReceipt(`A- LATIF PHARMACY
Plaza SEctor E, DHA Phase II Islamabad
PH # 051-5418574 Whatsapp # 0329-6443930
Invoice #: 334013  POS No.: 144819
Cashier: YASIR  29/11/2026 02:40:51 PM
Mode of Payment: DEFAULT
1 Accu Check Instant 50s  1  2181.00
2 Lotepred T 5ml Susp  1  575.85
3 Xepat Od Ophtal Solution  1  745.20
Total Qty: 139
Total Amount:  6795.05
Total Excluding Tax:  6,462.36
Sales Tax:  333.00
Discount:  323.12
POS Service Fee:  1.00
Total Inclusive Tax:  6473.00
You Saved Rs 323.12`, o);
  assert.equal(r.fields.amount.value, 6473);
  assert.equal(r.fields.tax.value, 333);
  assert.equal(r.fields.expense_date.value, '2026-11-29');
  assert.equal(r.fields.vendor.value, 'A- LATIF PHARMACY');
  assert.deepEqual(r.line_items.map(i => i.amount), [2181, 575.85, 745.2]);
});
