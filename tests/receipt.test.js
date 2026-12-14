import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { liveReceipt, sampleReceipt, refusalExample } from '../server/receipt.js';
import { config, createAdapters } from '../server/adapters.js';
import { createApp } from '../server/index.js';
import { buildAgreement } from '../lib/agreement.js';
import { compareRefunds } from '../lib/refund.js';

const load = async (f) => JSON.parse(await readFile(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const fixtures = await load('samples.json');
const refusals = await load('refusals.json');
const loan = fixtures.samples.loan;
const T = loan.transaction.blockTime;
const NOW = T + 300 * 86400;

const fake = (over = {}) => ({
  cfg: { paidHistory: false },
  getTransaction: async () => loan.transaction,
  getHistoricPrices: async (c) => loan.historicPrices[c],
  getCurrentPrices: async () => ({ usd: 57.45, eur: 50, gbp: 43, inr: 5000, updatedAt: NOW - 30, fetchedAt: NOW }),
  ...over,
});
const live = (over, args = {}) => liveReceipt(fake(over), { signature: loan.signature, currency: 'usd', nowSec: NOW, ...args });

test('live path: verified transfer, historic mark, live current mark', async () => {
  const r = await live();
  assert.equal(r.refusal, undefined);
  assert.equal(r.transfer.lamports, '1000000000');
  assert.equal(r.original.state, 'historic');
  assert.ok(Math.abs(r.original.offsetSec) <= 3600);
  assert.equal(r.current.state, 'live');
});
test('bad signature never reaches the network', async () => {
  let called = false;
  const r = await live({ getTransaction: async () => { called = true; } }, { signature: 'nope' });
  assert.equal(r.refusal.code, 'bad_signature');
  assert.equal(called, false);
});
test('RPC failure, not found, failed, token, ambiguous all refuse with no numbers', async () => {
  assert.equal((await live({ getTransaction: async () => { throw new Error('x'); } })).refusal.code, 'chain_unavailable');
  assert.equal((await live({ getTransaction: async () => null })).refusal.code, 'not_found');
  for (const [id, code] of [['failed', 'failed'], ['token', 'unmatched_asset'], ['multi', 'ambiguous']]) {
    const ex = refusals.examples.find((e) => e.id === id);
    const r = await live({ getTransaction: async () => ex.transaction }, { signature: ex.signature });
    assert.equal(r.refusal.code, code);
    assert.equal(r.original, undefined);
    assert.equal(r.current, undefined);
  }
});
test('transfer older than the keyless window is refused without calling CoinGecko', async () => {
  let called = false;
  const r = await live({ getHistoricPrices: async () => { called = true; return []; } }, { nowSec: T + 400 * 86400 });
  assert.equal(r.refusal.code, 'history_out_of_range');
  assert.equal(called, false);
});
test('CoinGecko history failure refuses; no estimate', async () => {
  const r = await live({ getHistoricPrices: async () => { throw new Error('429'); } });
  assert.equal(r.refusal.code, 'history_unavailable');
});
test('stale or missing current rate blocks same-value but keeps the evidence', async () => {
  const stale = await live({ getCurrentPrices: async () => ({ usd: 57, updatedAt: NOW - 3600, fetchedAt: NOW }) });
  assert.equal(stale.current.state, 'stale');
  assert.equal(stale.current.refusal.code, 'current_stale');
  assert.ok(stale.transfer && stale.original);
  const down = await live({ getCurrentPrices: async () => { throw new Error('offline'); } });
  assert.equal(down.current.state, 'unavailable');
});
test('sample works offline and labels the fallback rate as recorded', async () => {
  for (const id of ['loan', 'refund', 'deposit']) for (const currency of ['usd', 'eur', 'gbp', 'inr']) {
    const r = await sampleReceipt(fake({ getCurrentPrices: async () => { throw new Error('offline'); } }), fixtures, { id, currency, nowSec: NOW });
    assert.equal(r.mode, 'sample'); assert.equal(r.kind, id);
    assert.equal(r.original.state, 'recorded');
    assert.equal(r.current.state, 'recorded');
    assert.ok(r.current.price > 0 && r.original.price > 0);
  }
});
test('samples sit inside the keyless 365-day window at record time', () => {
  for (const s of Object.values(fixtures.samples)) assert.ok(fixtures.recordedAt - s.transaction.blockTime < 365 * 86400);
});
test('recorded refusal examples refuse', () => {
  for (const e of refusals.examples) assert.ok(refusalExample({ ...e, recordedAt: refusals.recordedAt }).refusal.code);
});
test('agreement text carries the evidence and the chosen amount, for both choices', async () => {
  const r = await live();
  const c = compareRefunds({ lamports: r.transfer.lamports, priceThen: r.original.price, priceNow: r.current.price });
  for (const choice of ['sameSol', 'sameValue', 'split']) {
    const text = buildAgreement({ choice, transfer: r.transfer, original: r.original, current: r.current, currency: 'usd', mode: 'live', kind: 'loan', nowSec: NOW });
    assert.match(text, new RegExp(loan.signature));
    assert.match(text, /CoinGecko/);
    assert.match(text, /not legal/i);
    assert.ok(text.includes(`fair-return:${loan.signature}`));
    const sol = (Number(c[choice].lamports) / 1e9).toString().slice(0, 6);
    assert.ok(text.includes(sol), `${choice} amount ${sol} in agreement`);
  }
});
test('API key stays server-side: demo and pro headers, never in a URL', async () => {
  assert.deepEqual(config({}).cgHeaders, {});
  assert.deepEqual(config({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'demo' }).cgHeaders, { 'x-cg-demo-api-key': 'k' });
  const pro = config({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'pro' });
  assert.equal(pro.paidHistory, true);
  const urls = [];
  const a = createAdapters(pro, async (url) => { urls.push(String(url)); return { ok: true, json: async () => ({ solana: { usd: 1, eur: 1, gbp: 1, inr: 1, last_updated_at: 1 } }) }; });
  await a.getCurrentPrices();
  assert.ok(urls[0].startsWith('https://pro-api.coingecko.com/'));
  assert.ok(!urls[0].includes('=k'));
});
test('HTTP server: sample, refusals, bad signature, read-only, no path escape', async () => {
  const app = await createApp({ adapters: fake(), now: () => NOW });
  const server = app.listen ? app : null;
  assert.ok(server, 'createApp returns a server');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const s = await (await fetch(`${base}/api/sample?id=refund&currency=eur`)).json();
    assert.equal(s.kind, 'refund'); assert.equal(s.currency, 'eur');
    assert.equal((await (await fetch(`${base}/api/refusals`)).json()).length, 3);
    assert.equal((await (await fetch(`${base}/api/refusal?id=failed`)).json()).refusal.code, 'failed');
    assert.equal((await (await fetch(`${base}/api/receipt?sig=abc`)).json()).refusal.code, 'bad_signature');
    assert.equal((await fetch(`${base}/api/sample`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${base}/lib/%2e%2e/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/lib/..%2Fserver/adapters.js`)).status, 404);
    const html = await (await fetch(base)).text();
    assert.match(html, /You lent a friend 1 SOL/);
    assert.match(html, /CoinGecko/);
  } finally { server.close(); }
});

test('365-day limit: the refusal names the limit, the age and the way out', async () => {
  const r = await live({}, { nowSec: T + 400 * 86400 });
  assert.equal(r.refusal.code, 'history_out_of_range');
  assert.match(r.refusal.title, /365 days/);
  assert.match(r.refusal.detail, /CoinGecko/);
  assert.match(r.refusal.detail, /365 days/);
  assert.match(r.refusal.fix, /COINGECKO_API_KEY/);
  assert.equal(r.refusal.ageDays, 400);
  assert.equal(r.original, undefined, 'no price and no estimate');
  assert.equal(r.transfer.lamports, '1000000000', 'the evidence is still shown');
  // exactly at the edge
  assert.equal((await live({}, { nowSec: T + 364 * 86400 })).refusal, undefined);
  assert.equal((await live({}, { nowSec: T + 365 * 86400 + 3600 })).refusal.code, 'history_out_of_range');
});

test('hosted entry serves the client library and preserves API query parameters', async () => {
  const { createServer } = await import('node:http');
  const { default: dispatch } = await import('../api/dispatch.js');
  const server = createServer(dispatch);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/dispatch?__pathname=`;
  try {
    assert.match(await (await fetch(base + 'lib/agreement.js')).text(), /buildAgreement/);
    const r = await fetch(base + 'api/refusal&id=failed');
    assert.equal(r.status, 200);
    assert.equal((await r.json()).refusal.code, 'failed');
  } finally { server.close(); }
});

test('a demo key does not lift the 365-day limit; a pro key does (stubbed, not run against CoinGecko)', async () => {
  const old = T + 800 * 86400;
  const demo = await live({ cfg: config({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'demo' }) }, { nowSec: old });
  assert.equal(demo.refusal.code, 'history_out_of_range');
  const pro = await live({ cfg: config({ COINGECKO_API_KEY: 'k', COINGECKO_API_PLAN: 'pro' }), getCurrentPrices: async () => ({ usd: 57.45, eur: 50, gbp: 43, inr: 5000, updatedAt: old - 30, fetchedAt: old }) }, { nowSec: old });
  assert.equal(pro.refusal, undefined);
  assert.ok(pro.original.price > 0);
});

test('pro key: pro host and x-cg-pro-api-key on both CoinGecko calls, never in a URL or a response', async () => {
  const KEY = 'CG-secret-test-key';
  const cfg = config({ COINGECKO_API_KEY: ` ${KEY} `, COINGECKO_API_PLAN: 'PRO' });
  assert.equal(cfg.cgBase, 'https://pro-api.coingecko.com/api/v3');
  assert.deepEqual(cfg.cgHeaders, { 'x-cg-pro-api-key': KEY });
  // the plan alone, with no key, changes nothing
  const none = config({ COINGECKO_API_PLAN: 'pro' });
  assert.equal(none.cgBase, 'https://api.coingecko.com/api/v3');
  assert.deepEqual(none.cgHeaders, {});
  assert.equal(none.paidHistory, false);
  assert.deepEqual(config({ COINGECKO_API_KEY: KEY }), cfg);
  assert.deepEqual(config({ COINGECKO_API_KEY: KEY, COINGECKO_API_PLAN: '' }), cfg);

  const calls = [];
  const a = createAdapters(cfg, async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {}, body: init.body });
    if (String(url).includes('market_chart')) return { ok: true, json: async () => ({ prices: loan.historicPrices.usd }) };
    if (String(url).includes('simple/price')) return { ok: true, json: async () => ({ solana: { usd: 57, eur: 50, gbp: 43, inr: 5000, last_updated_at: NOW - 30 } }) };
    return { ok: true, json: async () => ({ result: loan.transaction }) };
  });
  const r = await liveReceipt(a, { signature: loan.signature, nowSec: NOW });
  assert.equal(r.refusal, undefined);
  const cg = calls.filter((c) => c.url.includes('coingecko'));
  assert.equal(cg.length, 2);
  for (const c of cg) {
    assert.ok(c.url.startsWith('https://pro-api.coingecko.com/api/v3/'));
    assert.equal(c.headers['x-cg-pro-api-key'], KEY);
    assert.ok(!c.url.includes(KEY));
  }
  assert.ok(cg.some((c) => c.url.includes('/coins/solana/market_chart/range')));
  assert.ok(cg.some((c) => c.url.includes('/simple/price')));
  const rpc = calls.find((c) => !c.url.includes('coingecko'));
  assert.equal(rpc.headers['x-cg-pro-api-key'], undefined, 'the key is not sent to the Solana RPC');
  assert.ok(!JSON.stringify(r).includes(KEY), 'the key is not in what the browser receives');
});

test('the key never reaches the browser: no file served to the page mentions it', async () => {
  const { readdir } = await import('node:fs/promises');
  for (const dir of ['../public/', '../lib/']) {
    for (const f of await readdir(new URL(dir, import.meta.url))) {
      if (!/\.(js|html)$/.test(f)) continue;
      const text = await readFile(new URL(dir + f, import.meta.url), 'utf8');
      assert.ok(!/x-cg-|process\.env|pro-api\.coingecko/.test(text), `${dir}${f}`);
    }
  }
});
