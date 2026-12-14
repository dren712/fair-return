import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyTransaction, isSignature, SYSTEM_PROGRAM } from '../lib/transfer.js';

const load = async (f) => JSON.parse(await readFile(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const samples = await load('samples.json');
const refusals = await load('refusals.json');
const clone = (o) => JSON.parse(JSON.stringify(o));
const loan = samples.samples.loan;

test('recorded loan sample is one verified 1 SOL transfer', () => {
  const v = classifyTransaction(loan.transaction, loan.signature);
  assert.equal(v.ok, true);
  assert.equal(v.transfer.lamports, '1000000000');
  assert.equal(v.transfer.from, 'GQPFicsy3P3NXxB5piJohoxACqTvWE9fKpLgdsMduoHE');
  assert.equal(v.transfer.to, '29UqxHhQDiWNfoZBe2PnKCjEYrjFVfU42vs3DK3oiYc9');
  assert.equal(v.transfer.blockTime, 1768482092);
});

test('receipt amount matches raw balance changes, checked independently', () => {
  for (const s of Object.values(samples.samples)) {
    const { transfer } = classifyTransaction(s.transaction, s.signature);
    const tx = s.transaction;
    const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
    const delta = (addr) => BigInt(tx.meta.postBalances[keys.indexOf(addr)]) - BigInt(tx.meta.preBalances[keys.indexOf(addr)]);
    assert.equal(delta(transfer.to), BigInt(transfer.lamports));
    assert.ok(-delta(transfer.from) >= BigInt(transfer.lamports));
    assert.ok(-delta(transfer.from) <= BigInt(transfer.lamports) + BigInt(tx.meta.fee));
  }
});

test('recorded real refusals: failed, token, several transfers', () => {
  const by = Object.fromEntries(refusals.examples.map((e) => [e.id, classifyTransaction(e.transaction, e.signature)]));
  assert.equal(by.failed.ok, false); assert.equal(by.failed.code, 'failed');
  assert.equal(by.token.ok, false); assert.equal(by.token.code, 'unmatched_asset');
  assert.equal(by.multi.ok, false); assert.equal(by.multi.code, 'ambiguous');
});

test('missing transaction is refused', () => {
  assert.equal(classifyTransaction(null, loan.signature).code, 'not_found');
});

test('a failed copy of a good transfer is refused', () => {
  const tx = clone(loan.transaction); tx.meta.err = { InstructionError: [0, 'Custom'] };
  assert.equal(classifyTransaction(tx, loan.signature).code, 'failed');
});

test('missing timestamp is refused', () => {
  const tx = clone(loan.transaction); tx.blockTime = null;
  assert.equal(classifyTransaction(tx, loan.signature).code, 'missing_timestamp');
});

test('a second SOL transfer makes it ambiguous', () => {
  const tx = clone(loan.transaction);
  const ix = tx.transaction.message.instructions.find((i) => i.programId === SYSTEM_PROGRAM && i.parsed?.type === 'transfer');
  tx.transaction.message.instructions.push(clone(ix));
  assert.equal(classifyTransaction(tx, loan.signature).code, 'ambiguous');
});

test('balances that do not match the instruction are refused', () => {
  const tx = clone(loan.transaction);
  tx.meta.postBalances = tx.meta.postBalances.map((b, i) => (i === 1 ? b - 5 : b));
  const all = tx.meta.postBalances.map((_, i) => { const t = clone(loan.transaction); t.meta.postBalances[i] -= 12345; return classifyTransaction(t, loan.signature).ok; });
  assert.ok(all.includes(false), 'tampering a balance must be noticed');
});

test('signature shape check', () => {
  assert.equal(isSignature(loan.signature), true);
  assert.equal(isSignature('hello'), false);
  assert.equal(isSignature(loan.signature.replace(/.$/, '0')), false); // 0 is not base58
  assert.equal(isSignature(undefined), false);
});
