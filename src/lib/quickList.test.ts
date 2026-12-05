import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinHeard, parseQuickList, quickMeta } from './quickList.ts';

test('quick list: amount last or first, currency words, thousands, bad lines kept', () => {
  const r = parseQuickList('lunch 400\ntraveling 600\n\n600 taxi\nHotel - Rs 12,500.50\nfuel 2k\njust words\nbus 0');
  assert.deepEqual(r.items, [
    { description: 'Lunch', amount: 400 }, { description: 'Traveling', amount: 600 }, { description: 'Taxi', amount: 600 },
    { description: 'Hotel', amount: 12500.5 }, { description: 'Fuel', amount: 2000 }]);
  assert.deepEqual(r.bad, ['just words', 'bus 0']);
});

test('quick line extras: date words, payment method, category name', () => {
  const m = quickMeta('fuel 2k yesterday cash', '2026-12-03', [{ id: 'c1', name: 'Fuel' }]);
  assert.deepEqual([m.rest, m.date, m.method, m.category_id], ['fuel 2k', '2026-12-02', 'cash', 'c1']);
  assert.equal(quickMeta('lunch 400 28 nov jazzcash', '2026-12-03').date, '2026-11-28');
  assert.equal(quickMeta('lunch 400 jazzcash', '2026-12-03').method, 'wallet');
  assert.deepEqual(parseQuickList(quickMeta('taxi 600 kal card', '2026-12-03').rest).items, [{ description: 'Taxi', amount: 600 }]);
});

test('quick list: Urdu digits and the Urdu comma', () => {
  assert.deepEqual(parseQuickList('کھانا ۴۰۰\nٹیکسی ۱٬۲۰۰').items.map(i => i.amount), [400, 1200]);
  assert.deepEqual(parseQuickList('چائے ٥٠').items, [{ description: 'چائے', amount: 50 }]);
});

test('joinHeard drops words Android repeats between voice segments', () => {
  assert.equal(joinHeard('Fuel', 'Fuel 200'), 'Fuel 200');
  assert.equal(joinHeard('lunch 400', 'lunch 400'), 'lunch 400');
  assert.equal(joinHeard('lunch 400 and', 'and taxi 600'), 'lunch 400 and taxi 600');
  assert.equal(joinHeard('', 'tea 120'), 'tea 120');
});
