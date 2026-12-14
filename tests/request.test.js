import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { solanaPayUrl, solDecimal, memoFor, verifyReturn, simulateReturn, isLamports } from '../lib/request.js';
import { classifyTransaction } from '../lib/transfer.js';
import { checkReturn, findReturn, simulatedReturn } from '../server/receipt.js';
import { buildAgreement } from '../lib/agreement.js';

const load = async (f) => JSON.parse(await readFile(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const fixtures = await load('samples.json');
const refusals = await load('refusals.json');
const loan = fixtures.samples.loan;
const { transfer } = classifyTransaction(loan.transaction, loan.signature);
const AGREED = '2523237598';
const terms = { originalSignature: loan.signature, payTo: transfer.from, payFrom: transfer.to, originalBlockTime: transfer.blockTime, lamports: AGREED };
const RET = 'R'.repeat(88);
const LATER = transfer.blockTime + 86400;
const ret = (over = {}) => simulateReturn({ from: transfer.to, to: transfer.from, lamports: AGREED, memo: memoFor(loan.signature), blockTime: LATER, ...over });

test('Solana Pay request: recipient is the original sender, exact decimal amount, memo cites the original', () => {
  const url = solanaPayUrl({ recipient: transfer.from, lamports: AGREED, originalSignature: loan.signature, message: 'Repayment agreed' });
  assert.ok(url.startsWith(`solana:${transfer.from}?`));
  const q = new URLSearchParams(url.split('?')[1]);
  assert.equal(q.get('amount'), '2.523237598');
  assert.equal(q.get('memo'), `fair-return:${loan.signature}`);
  assert.equal(q.get('label'), 'Fair Return');
  assert.equal(q.get('spl-token'), null); // native SOL
  assert.ok(!/\s/.test(url));
});
test('amount formatting never uses exponents or loses lamports', () => {
  assert.equal(solDecimal('1'), '0.000000001');
  assert.equal(solDecimal('1000000000'), '1');
  assert.equal(solDecimal('1100000000'), '1.1');
  assert.equal(solDecimal('123456789012345678'), '123456789.012345678');
  assert.throws(() => solDecimal('0'));
});
test('request refuses bad inputs', () => {
  assert.throws(() => solanaPayUrl({ recipient: 'nope', lamports: '1', originalSignature: loan.signature }));
  assert.throws(() => solanaPayUrl({ recipient: transfer.from, lamports: '1', originalSignature: 'x' }));
  assert.equal(isLamports('12'), true);
  for (const bad of ['0', '-1', '1.5', '1e9', '', 'abc', undefined]) assert.equal(isLamports(bad), false);
});

test('return matches: right wallet, agreed amount, memo', () => {
  const v = verifyReturn(ret(), RET, terms);
  assert.equal(v.ok, true);
  assert.equal(v.extraLamports, '0');
  assert.equal(v.fromOtherWallet, false);
});
test('return paying more than agreed still matches and reports the extra', () => {
  const v = verifyReturn(ret({ lamports: '2600000000' }), RET, terms);
  assert.equal(v.ok, true);
  assert.equal(v.extraLamports, '76762402');
});
test('return from another wallet matches but is flagged', () => {
  const v = verifyReturn(ret({ from: loan.transaction.transaction.message.accountKeys[2]?.pubkey || 'So11111111111111111111111111111111111111112' }), RET, terms);
  assert.equal(v.ok, true);
  assert.equal(v.fromOtherWallet, true);
});
test('partial return is refused with the exact shortfall', () => {
  const v = verifyReturn(ret({ lamports: '2523237597' }), RET, terms);
  assert.equal(v.code, 'return_partial');
  assert.equal(v.shortLamports, '1');
});
test('wrong recipient, missing memo, other memo are refused', () => {
  assert.equal(verifyReturn(ret({ to: transfer.to, from: transfer.from }), RET, terms).code, 'return_wrong_recipient');
  assert.equal(verifyReturn(ret({ memo: null }), RET, terms).code, 'return_memo_missing');
  assert.equal(verifyReturn(ret({ memo: 'fair-return:' + 'Z'.repeat(88) }), RET, terms).code, 'return_memo_mismatch');
  assert.equal(verifyReturn(ret({ memo: 'thanks!' }), RET, terms).code, 'return_memo_mismatch');
});
test('wrong token, failed, several transfers, missing, too early, the original itself are refused', () => {
  const by = Object.fromEntries(refusals.examples.map((e) => [e.id, verifyReturn(e.transaction, e.signature, terms).code]));
  assert.deepEqual(by, { failed: 'return_failed', token: 'return_wrong_token', multi: 'return_ambiguous' });
  assert.equal(verifyReturn(null, RET, terms).code, 'return_not_found');
  assert.equal(verifyReturn(ret({ blockTime: transfer.blockTime - 1 }), RET, terms).code, 'return_before_original');
  assert.equal(verifyReturn(loan.transaction, loan.signature, terms).code, 'return_same_tx');
  assert.equal(verifyReturn(ret(), 'short', terms).code, 'return_bad_signature');
  const failed = ret(); failed.meta.err = { InstructionError: [1, 'x'] };
  assert.equal(verifyReturn(failed, RET, terms).code, 'return_failed');
});
test('a real unrelated transfer is not accepted as the return', () => {
  const other = fixtures.samples.refund;
  assert.equal(verifyReturn(other.transaction, other.signature, terms).ok, false);
});

const adapters = (over = {}) => ({
  cfg: {},
  getTransaction: async (sig) => (sig === loan.signature ? loan.transaction : sig === RET ? ret() : null),
  getSignaturesForAddress: async () => [],
  ...over,
});
test('server check: pasted return signature', async () => {
  const ok = await checkReturn(adapters(), { original: loan.signature, returnSignature: RET, lamports: AGREED });
  assert.equal(ok.matched, true);
  assert.equal((await checkReturn(adapters(), { original: loan.signature, returnSignature: RET, lamports: '9999999999' })).refusal.code, 'return_partial');
  assert.equal((await checkReturn(adapters(), { original: loan.signature, returnSignature: 'X'.repeat(88), lamports: AGREED })).refusal.code, 'return_not_found');
  assert.equal((await checkReturn(adapters(), { original: loan.signature, returnSignature: RET, lamports: '1.5' })).refusal.code, 'bad_terms');
  assert.equal((await checkReturn(adapters(), { original: 'bad', returnSignature: RET, lamports: AGREED })).refusal.code, 'bad_terms');
  assert.equal((await checkReturn(adapters({ getTransaction: async () => { throw new Error('down'); } }), { original: loan.signature, returnSignature: RET, lamports: AGREED })).refusal.code, 'chain_unavailable');
});
test('server check: finds the return by memo in the owed wallet history', async () => {
  let asked;
  const list = [
    { signature: 'A'.repeat(88), memo: null, err: null },
    { signature: 'B'.repeat(88), memo: `[100] ${memoFor(loan.signature)}`, err: { x: 1 } },
    { signature: RET, memo: `[100] ${memoFor(loan.signature)}`, err: null },
  ];
  const found = await findReturn(adapters({ getSignaturesForAddress: async (a) => { asked = a; return list; } }), { original: loan.signature, lamports: AGREED });
  assert.equal(asked, transfer.from);
  assert.equal(found.matched, true);
  assert.equal(found.returnSignature, RET);
  const none = await findReturn(adapters(), { original: loan.signature, lamports: AGREED });
  assert.equal(none.refusal.code, 'return_not_seen');
});
test('sample path: simulated returns go through the same checker and are labelled', () => {
  const run = (which) => simulatedReturn(fixtures, refusals, { id: 'loan', which, lamports: AGREED, nowSec: LATER });
  assert.equal(run('exact').matched, true);
  assert.equal(run('exact').mode, 'simulation');
  assert.equal(run('exact').returnSignature, null);
  assert.equal(run('short').refusal.code, 'return_partial');
  assert.equal(run('nomemo').refusal.code, 'return_memo_missing');
  assert.equal(run('token').refusal.code, 'return_wrong_token');
  assert.equal(run('token').mode, 'recorded');
});
test('agreement uses the fixed agreed amount, not a recomputed one', () => {
  const text = buildAgreement({ choice: 'sameValue', transfer, original: { price: 144.96, sampleTime: transfer.blockTime, offsetSec: 0, resolution: 'hourly' }, current: { price: 80, updatedAt: LATER }, currency: 'usd', mode: 'live', kind: 'loan', agreedLamports: AGREED, nowSec: LATER });
  assert.match(text, /Amount to return: 2\.523237598 SOL/);
  assert.match(text, /fixed when we agreed/);
});
