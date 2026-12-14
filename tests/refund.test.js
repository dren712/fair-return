import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRefunds, valueCents, lamportsFor, scalePrice, formatSol, formatMoney, explain } from '../lib/refund.js';

// Independent check: exact rationals with BigInt, written separately from lib/refund.js.
const roundDiv = (n, d) => (2n * n + d) / (2n * d);
function independent(lamports, then, now) {
  const T = BigInt(Math.round(then * 1e8));
  const N = BigInt(Math.round(now * 1e8));
  const L = BigInt(lamports);
  const cents = roundDiv(L * T, 10n ** 15n); // lamports/1e9 * price/1e8 * 100
  return { cents, sameSolNow: roundDiv(L * N, 10n ** 15n), sameValueLamports: roundDiv(cents * 10n ** 15n, N) };
}

test('price fell: same coins is worth less, same value needs more SOL', () => {
  const r = compareRefunds({ lamports: '1000000000', priceThen: 144.96, priceNow: 57.45 });
  assert.equal(r.direction, 'fell');
  assert.equal(r.originalCents, 14496n);
  assert.equal(r.sameSol.lamports, 1000000000n);
  assert.equal(r.sameSol.valueNowCents, 5745n);
  assert.equal(r.sameSol.valueGapCents, -8751n);
  assert.equal(r.sameValue.lamports, 2523237598n);
  assert.equal(r.sameValue.valueNowCents, 14496n);
  assert.equal(r.sameValue.solGapLamports, 1523237598n);
});

test('price rose: same coins is worth more, same value needs less SOL', () => {
  const r = compareRefunds({ lamports: '1000000000', priceThen: 57.45, priceNow: 144.96 });
  assert.equal(r.direction, 'rose');
  assert.equal(r.sameSol.valueGapCents, 8751n);
  assert.equal(r.sameValue.lamports, 396316225n);
  assert.ok(r.sameValue.solGapLamports < 0n);
  assert.equal(r.sameValue.valueNowCents, 5745n);
});

test('price unchanged: both answers are the same amount', () => {
  const r = compareRefunds({ lamports: '352831000', priceThen: 80.1234, priceNow: 80.1234 });
  assert.equal(r.direction, 'equal');
  assert.equal(r.sameValue.lamports, r.sameSol.lamports);
  assert.equal(r.sameSol.valueGapCents, 0n);
  assert.equal(r.sameValue.solGapLamports, 0n);
  assert.equal(r.movePct, 0);
});

test('both directions replay symmetrically on the same original amount', () => {
  const down = compareRefunds({ lamports: '2500000000', priceThen: 200, priceNow: 100 });
  const up = compareRefunds({ lamports: '2500000000', priceThen: 100, priceNow: 200 });
  assert.equal(down.sameValue.lamports, 5000000000n);
  assert.equal(up.sameValue.lamports, 1250000000n);
  assert.equal(down.movePct, -50);
  assert.equal(up.movePct, 100);
});

test('matches an independent calculation across many amounts and prices', () => {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 2000; i++) {
    const lamports = BigInt(1 + Math.floor(rnd() * 5e11));
    const then = Math.round((0.5 + rnd() * 20000) * 1e4) / 1e4;
    const now = Math.round((0.5 + rnd() * 20000) * 1e4) / 1e4;
    const r = compareRefunds({ lamports, priceThen: then, priceNow: now });
    const x = independent(lamports, then, now);
    assert.equal(r.originalCents, x.cents);
    assert.equal(r.sameSol.valueNowCents, x.sameSolNow);
    assert.equal(r.sameValue.lamports, then === now ? lamports : x.sameValueLamports);
    // Same value returns the original value to within one cent's worth of rounding.
    const diff = r.sameValue.valueNowCents - r.originalCents;
    assert.ok(diff >= -1n && diff <= 1n);
  }
});

test('rounding is half-up and inverse functions agree', () => {
  const p = scalePrice(100);
  assert.equal(valueCents(5_000_000n, p), 50n); // 0.005 SOL at 100 = 0.50
  assert.equal(valueCents(50_000n, p), 1n); // 0.005 of a cent... 0.00005 SOL * 100 = 0.005 -> rounds to 0.01
  assert.equal(valueCents(49_999n, p), 0n);
  assert.equal(lamportsFor(50n, p), 5_000_000n);
});

test('rejects nonsense inputs instead of computing', () => {
  assert.throws(() => compareRefunds({ lamports: '0', priceThen: 1, priceNow: 1 }), RangeError);
  assert.throws(() => compareRefunds({ lamports: '1', priceThen: 0, priceNow: 1 }), RangeError);
  assert.throws(() => compareRefunds({ lamports: '1', priceThen: 1, priceNow: NaN }), RangeError);
  assert.throws(() => compareRefunds({ lamports: '1', priceThen: '5', priceNow: 1 }), RangeError);
});

test('formatting keeps full SOL precision and plain money', () => {
  assert.equal(formatSol(1000000000n), '1.00 SOL');
  assert.equal(formatSol(2523237598n), '2.523237598 SOL');
  assert.equal(formatMoney(14496n, 'usd'), '$144.96');
});

test('explanations name who carries the move, for loan and refund', () => {
  const fell = compareRefunds({ lamports: '1000000000', priceThen: 144.96, priceNow: 57.45 });
  const loan = JSON.stringify(explain(fell, 'usd', 'loan'));
  const refund = JSON.stringify(explain(fell, 'usd', 'refund'));
  assert.match(loan, /lender/); assert.match(loan, /borrower/);
  assert.match(refund, /buyer/); assert.match(refund, /seller/);
  assert.doesNotMatch(loan, /buyer|seller/);
  assert.match(JSON.stringify(explain(fell, 'usd', 'deposit')), /holder/);
});

test('split 50/50: each side carries half of the local-value move, both directions', () => {
  const fell = compareRefunds({ lamports: '1000000000', priceThen: 200, priceNow: 100 });
  // original 200.00, same coins now 100.00 → meet at 150.00 → 1.5 SOL at 100
  assert.equal(fell.split.lamports, 1500000000n);
  assert.equal(fell.split.valueNowCents, 15000n);
  assert.equal(fell.split.valueGapCents, -5000n);
  assert.equal(fell.split.solGapLamports, 500000000n);
  const rose = compareRefunds({ lamports: '1000000000', priceThen: 100, priceNow: 200 });
  assert.equal(rose.split.lamports, 750000000n);
  assert.equal(rose.split.valueGapCents, 5000n);
  const same = compareRefunds({ lamports: '352831000', priceThen: 80.1234, priceNow: 80.1234 });
  assert.equal(same.split.lamports, 352831000n);
});

test('split always lies between the other two answers', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 1000; i++) {
    const r = compareRefunds({ lamports: BigInt(1e6 + Math.floor(rnd() * 5e11)), priceThen: 1 + rnd() * 500, priceNow: 1 + rnd() * 500 });
    const lo = r.sameSol.lamports < r.sameValue.lamports ? r.sameSol.lamports : r.sameValue.lamports;
    const hi = r.sameSol.lamports < r.sameValue.lamports ? r.sameValue.lamports : r.sameSol.lamports;
    assert.ok(r.split.lamports >= lo && r.split.lamports <= hi);
    // independent: halfway between the two local values, converted at today's rate
    const mid = roundDiv(r.originalCents + r.sameSol.valueNowCents, 2n);
    const d = r.split.valueNowCents - mid;
    assert.ok(d >= -1n && d <= 1n);
  }
});
