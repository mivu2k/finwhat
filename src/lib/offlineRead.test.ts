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
