import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickList } from './quickList.ts';

test('quick list: amount last or first, currency words, thousands, bad lines kept', () => {
  const r = parseQuickList('lunch 400\ntraveling 600\n\n600 taxi\nHotel - Rs 12,500.50\nfuel 2k\njust words\nbus 0');
  assert.deepEqual(r.items, [
    { description: 'Lunch', amount: 400 }, { description: 'Traveling', amount: 600 }, { description: 'Taxi', amount: 600 },
    { description: 'Hotel', amount: 12500.5 }, { description: 'Fuel', amount: 2000 }]);
  assert.deepEqual(r.bad, ['just words', 'bus 0']);
});
