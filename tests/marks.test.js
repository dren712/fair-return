import test from 'node:test';
import assert from 'node:assert/strict';
import { pickHistoricMark, historyInRange, checkCurrentMark } from '../lib/marks.js';

const T = 1_768_482_092;
test('picks the closest sample and reports its distance', () => {
  const r = pickHistoricMark([[(T - 3500) * 1000, 140], [(T - 100) * 1000, 145], [(T + 3400) * 1000, 150]], T);
  assert.equal(r.ok, true);
  assert.equal(r.mark.price, 145);
  assert.equal(r.mark.offsetSec, -100);
  assert.equal(r.mark.resolution, 'hourly');
});
test('refuses a sample more than an hour away', () => {
  assert.equal(pickHistoricMark([[(T - 3601) * 1000, 140]], T).code, 'history_unavailable');
  assert.equal(pickHistoricMark([[(T - 3600) * 1000, 140]], T).ok, true);
});
test('refuses empty or broken price data', () => {
  assert.equal(pickHistoricMark([], T).ok, false);
  assert.equal(pickHistoricMark(null, T).ok, false);
  assert.equal(pickHistoricMark([[T * 1000, 0], [T * 1000, null]], T).ok, false);
});
test('keyless history is limited to 365 days', () => {
  const now = T + 364 * 86400;
  assert.equal(historyInRange(T, now), true);
  assert.equal(historyInRange(T, T + 366 * 86400), false);
  assert.equal(historyInRange(T, T + 366 * 86400, true), true);
});
test('today rate: fresh passes, 15+ minutes is stale, missing is unavailable', () => {
  assert.deepEqual(checkCurrentMark({ price: 57, updatedAt: 1000 }, 1060), { ok: true, ageSec: 60 });
  assert.equal(checkCurrentMark({ price: 57, updatedAt: 1000 }, 1900).ok, true);
  assert.equal(checkCurrentMark({ price: 57, updatedAt: 1000 }, 1901).code, 'current_stale');
  assert.equal(checkCurrentMark(null, 1).code, 'current_unavailable');
  assert.equal(checkCurrentMark({ price: 0, updatedAt: 1 }, 1).code, 'current_unavailable');
});
