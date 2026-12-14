// Replays the loan and the three returns recorded on a test network by scripts/record-return.mjs
// (fixtures/devnet.json when devnet could be funded, fixtures/localnet.json from a local validator).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { classifyTransaction, isSignature } from '../lib/transfer.js';
import { verifyReturn, memoFor } from '../lib/request.js';
import { CLUSTERS, clusterOf, explorerUrl } from '../lib/cluster.js';
import { config, createAdapters } from '../server/adapters.js';
import { checkReturn, findReturn, liveReceipt, recordedReceipt, recordedReturn, recordedReturns } from '../server/receipt.js';
import { createApp } from '../server/index.js';
import { buildAgreement } from '../lib/agreement.js';

const load = (f) => readFile(new URL(`../fixtures/${f}`, import.meta.url), 'utf8').then(JSON.parse, () => null);
const recordings = (await Promise.all(['devnet.json', 'localnet.json'].map(load))).filter(Boolean);

test('a recording of a real matched return is shipped', () => {
  assert.ok(recordings.length >= 1);
});

for (const fx of recordings) {
  const name = fx.cluster;
  const original = classifyTransaction(fx.original.transaction, fx.original.signature);
  const terms = { originalSignature: fx.original.signature, originalBlockTime: original.transfer?.blockTime, payTo: fx.lender, lamports: fx.agreedLamports };
  const check = (id) => verifyReturn(fx.returns[id].transaction, fx.returns[id].signature, terms);

  test(`${name}: the recording is labelled as test money and is not mainnet`, () => {
    assert.ok(['devnet', 'local'].includes(fx.cluster));
    assert.ok(fx.label.startsWith(CLUSTERS[fx.cluster].label.toUpperCase()));
    assert.match(fx.label, /no value/);
    assert.match(fx.label, /Not mainnet/);
  });

  test(`${name}: the loan is a verified transfer from the lender to the borrower`, () => {
    assert.equal(original.ok, true);
    assert.equal(original.transfer.from, fx.lender);
    assert.equal(original.transfer.to, fx.borrower);
    assert.equal(original.transfer.lamports, fx.agreedLamports);
    assert.equal(fx.memo, memoFor(fx.original.signature));
    const sigs = [fx.original.signature, ...Object.values(fx.returns).map((r) => r.signature)];
    assert.equal(new Set(sigs).size, 4);
    for (const s of sigs) assert.ok(isSignature(s));
    // each stored transaction really is the one its signature names
    assert.equal(fx.original.transaction.transaction.signatures[0], fx.original.signature);
    for (const r of Object.values(fx.returns)) assert.equal(r.transaction.transaction.signatures[0], r.signature);
  });

  test(`${name}: the correct return matches: right wallet, agreed amount, memo`, () => {
    const v = check('correct');
    assert.equal(v.ok, true);
    assert.equal(v.transfer.to, fx.lender);
    assert.equal(v.transfer.from, fx.borrower);
    assert.equal(v.transfer.lamports, fx.agreedLamports);
    assert.ok(v.transfer.memo.includes(fx.memo));
    assert.ok(v.transfer.blockTime >= original.transfer.blockTime);
  });

  test(`${name}: the partial return is refused and the shortfall is stated`, () => {
    const v = check('partial');
    assert.equal(v.ok, false);
    assert.equal(v.code, 'return_partial');
    assert.equal(BigInt(v.shortLamports), BigInt(fx.agreedLamports) - BigInt(v.transfer.lamports));
    assert.ok(BigInt(v.shortLamports) > 0n);
    assert.ok(v.transfer.memo.includes(fx.memo)); // refused for the amount, not for the memo
  });

  test(`${name}: the return sent to another wallet is refused`, () => {
    const v = check('wrongRecipient');
    assert.equal(v.ok, false);
    assert.equal(v.code, 'return_wrong_recipient');
    assert.equal(v.transfer.to, fx.stranger);
    assert.equal(v.transfer.lamports, fx.agreedLamports); // full amount and memo, still refused
    assert.ok(v.transfer.memo.includes(fx.memo));
  });

  test(`${name}: every recorded return gives the result written next to it`, () => {
    for (const [id, r] of Object.entries(fx.returns)) {
      const v = check(id);
      assert.equal(v.ok ? 'matched' : v.code, r.expect, id);
    }
  });

  test(`${name}: a correct return does not match other terms`, () => {
    const c = fx.returns.correct;
    const more = verifyReturn(c.transaction, c.signature, { ...terms, lamports: (BigInt(fx.agreedLamports) + 1n).toString() });
    assert.equal(more.code, 'return_partial');
    const otherLoan = verifyReturn(c.transaction, c.signature, { ...terms, originalSignature: fx.returns.partial.signature });
    assert.equal(otherLoan.code, 'return_memo_mismatch');
    const itself = verifyReturn(fx.original.transaction, fx.original.signature, terms);
    assert.equal(itself.ok, false);
  });

  // The same path the page uses for a pasted signature or a memo search, with the RPC answered from the recording.
  const txs = new Map([[fx.original.signature, fx.original.transaction], ...Object.values(fx.returns).map((r) => [r.signature, r.transaction])]);
  const seen = [];
  const adapters = {
    cfg: { paidHistory: false },
    getTransaction: async (sig, cluster) => { seen.push(cluster); return txs.get(sig) ?? null; },
    // newest first, as the RPC lists them; the wrong-recipient one never touched the lender's wallet
    getSignaturesForAddress: async (address, limit, cluster) => {
      seen.push(cluster);
      assert.equal(address, fx.lender);
      return ['correct', 'partial'].map((id) => ({ signature: fx.returns[id].signature, err: null, memo: `[${fx.memo.length}] ${fx.memo}`, blockTime: fx.returns[id].transaction.blockTime }))
        .concat([{ signature: fx.original.signature, err: null, memo: null, blockTime: fx.original.transaction.blockTime }]);
    },
  };

  test(`${name}: server path by pasted signature, on devnet RPC`, async () => {
    const args = { original: fx.original.signature, lamports: fx.agreedLamports, cluster: 'devnet' };
    const ok = await checkReturn(adapters, { ...args, returnSignature: fx.returns.correct.signature });
    assert.equal(ok.matched, true);
    assert.equal(ok.cluster, 'devnet');
    assert.equal((await checkReturn(adapters, { ...args, returnSignature: fx.returns.partial.signature })).refusal.code, 'return_partial');
    assert.equal((await checkReturn(adapters, { ...args, returnSignature: fx.returns.wrongRecipient.signature })).refusal.code, 'return_wrong_recipient');
    assert.ok(seen.every((c) => c === 'devnet'), 'every read went to the chosen network');
  });

  test(`${name}: server path by memo search finds the correct return among the lender's transactions`, async () => {
    const found = await findReturn(adapters, { original: fx.original.signature, lamports: fx.agreedLamports, cluster: 'devnet' });
    assert.equal(found.matched, true);
    assert.equal(found.returnSignature, fx.returns.correct.signature);
  });

  test(`${name}: recorded example served by the app, labelled, with prices of real SOL`, async () => {
    const offline = { ...adapters, getCurrentPrices: async () => { throw new Error('offline'); } };
    const r = await recordedReceipt(offline, fx, { currency: 'eur', nowSec: fx.recordedAt + 60 });
    assert.equal(r.cluster, fx.cluster);
    assert.equal(r.mode, 'sample');
    assert.match(r.note, /no value/);
    assert.equal(r.current.state, 'recorded');
    assert.ok(r.original.price > 0);
    assert.deepEqual(recordedReturns(fx).map((x) => x.id), ['correct', 'partial', 'wrongRecipient']);
    assert.equal(recordedReturn(fx, { which: 'correct', lamports: fx.agreedLamports }).matched, true);
    assert.equal(recordedReturn(fx, { which: 'partial', lamports: fx.agreedLamports }).refusal.code, 'return_partial');
    assert.equal(recordedReturn(fx, { which: 'wrongRecipient', lamports: fx.agreedLamports }).refusal.code, 'return_wrong_recipient');
    assert.equal(recordedReturn(fx, { which: 'nope', lamports: fx.agreedLamports }).matched, false);
    assert.equal(recordedReturn(fx, { which: 'correct', lamports: 'x' }).matched, false);
    const text = buildAgreement({ choice: 'sameSol', transfer: r.transfer, original: r.original, current: r.current, currency: 'eur', mode: 'sample', agreedLamports: fx.agreedLamports, nowSec: fx.recordedAt, cluster: fx.cluster });
    assert.match(text, /a test network\. The SOL here has no value/);
    assert.ok(text.includes(CLUSTERS[fx.cluster].label));
    assert.equal(text.includes('explorer.solana.com'), fx.cluster === 'devnet');
  });
}

test('cluster: mainnet is the default and anything unknown falls back to it', () => {
  assert.equal(clusterOf(undefined), 'mainnet');
  assert.equal(clusterOf('testnet'), 'mainnet');
  assert.equal(clusterOf('devnet'), 'devnet');
  const sig = '21aZQnBSKHqX7sSEfN8PupPJnBAJDpsDG4yBgKzAKCaqzYjWmYZpMs2D8MbGnipoD8okwiGCcFdmfUfU8NSYVRqU';
  assert.equal(explorerUrl(sig), `https://explorer.solana.com/tx/${sig}`);
  assert.equal(explorerUrl(sig, 'devnet'), `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  assert.equal(explorerUrl(sig, 'local'), null);
});

test('cluster: each network has its own RPC and its own cache; SOLANA_RPC_URL still sets mainnet', async () => {
  const cfg = config({ SOLANA_RPC_URL: 'https://main.example', SOLANA_DEVNET_RPC_URL: 'https://dev.example' });
  assert.equal(config({}).rpcUrl, 'https://api.mainnet-beta.solana.com');
  assert.equal(config({}).devnetRpcUrl, 'https://api.devnet.solana.com');
  const calls = [];
  const a = createAdapters(cfg, async (url, init) => {
    calls.push([String(url), JSON.parse(init.body).method]);
    return { ok: true, json: async () => ({ result: String(url).includes('dev') ? { on: 'devnet' } : { on: 'mainnet' } }) };
  });
  const sig = 'x'.repeat(88);
  assert.deepEqual(await a.getTransaction(sig), { on: 'mainnet' });
  assert.deepEqual(await a.getTransaction(sig, 'devnet'), { on: 'devnet' }); // not served from the mainnet cache
  assert.deepEqual(await a.getTransaction(sig, 'mainnet'), { on: 'mainnet' });
  await a.getSignaturesForAddress('addr', 50, 'devnet').catch(() => {});
  await a.getSignaturesForAddress('addr').catch(() => {});
  assert.deepEqual(calls.map((c) => c[0]), ['https://main.example', 'https://dev.example', 'https://dev.example', 'https://main.example']);
});

test('cluster: a transfer not found is not cached, so one that finalizes a moment later is seen', async () => {
  let n = 0;
  const a = createAdapters(config({}), async () => ({ ok: true, json: async () => ({ result: n++ === 0 ? null : { blockTime: 1 } }) }));
  assert.equal(await a.getTransaction('s'.repeat(88), 'devnet'), null);
  assert.deepEqual(await a.getTransaction('s'.repeat(88), 'devnet'), { blockTime: 1 });
});

test('cluster: live lookup reads the chosen network and says so; a local recording cannot be looked up', async () => {
  const fx = recordings[0];
  const T = fx.original.transaction.blockTime;
  const seen = [];
  const adapters = {
    cfg: { paidHistory: false },
    getTransaction: async (sig, cluster) => { seen.push(cluster); return cluster === 'devnet' ? fx.original.transaction : null; },
    getHistoricPrices: async (c) => fx.historicPrices[c],
    getCurrentPrices: async () => ({ ...fx.recordedCurrent, updatedAt: T + 30, fetchedAt: T + 60 }),
  };
  const dev = await liveReceipt(adapters, { signature: fx.original.signature, cluster: 'devnet', nowSec: T + 60 });
  assert.equal(dev.cluster, 'devnet');
  assert.equal(dev.sources.chain, 'Solana devnet, finalized');
  assert.equal(dev.transfer.lamports, fx.agreedLamports);
  const main = await liveReceipt(adapters, { signature: fx.original.signature, nowSec: T + 60 });
  assert.equal(main.cluster, 'mainnet');
  assert.equal(main.refusal.code, 'not_found');
  assert.match(main.refusal.detail, /other network/);
  const local = await liveReceipt(adapters, { signature: fx.original.signature, cluster: 'local', nowSec: T + 60 });
  assert.equal(local.cluster, 'mainnet');
  assert.deepEqual(seen, ['devnet', 'mainnet', 'mainnet']);
});

test('HTTP: recorded example, its returns, and the cluster parameter', async () => {
  const fx = recordings[0];
  const seen = [];
  const adapters = {
    cfg: { paidHistory: false },
    getTransaction: async (sig, cluster) => { seen.push(cluster); return null; },
    getSignaturesForAddress: async () => [],
    getHistoricPrices: async () => [],
    getCurrentPrices: async () => { throw new Error('offline'); },
  };
  const app = await createApp({ adapters });
  await new Promise((r) => app.listen(0, r));
  const get = async (p) => (await fetch(`http://127.0.0.1:${app.address().port}${p}`)).json();
  try {
    const list = await get('/api/recorded-returns');
    assert.equal(list.cluster, fx.cluster);
    assert.equal(list.returns.length, 3);
    const r = await get('/api/recorded?currency=usd');
    assert.equal(r.transfer.signature, fx.original.signature);
    assert.equal((await get(`/api/recorded-return?which=correct&lamports=${fx.agreedLamports}`)).matched, true);
    assert.equal((await get(`/api/recorded-return?which=partial&lamports=${fx.agreedLamports}`)).refusal.code, 'return_partial');
    await get(`/api/receipt?sig=${fx.original.signature}&cluster=devnet`);
    await get(`/api/receipt?sig=${fx.original.signature}`);
    await get(`/api/return?orig=${fx.original.signature}&ret=${fx.returns.correct.signature}&lamports=1&cluster=devnet`);
    assert.deepEqual(seen, ['devnet', 'mainnet', 'devnet']);
  } finally {
    app.close();
  }
});
