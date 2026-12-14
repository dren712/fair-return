// Builds the receipt the page renders: verified transfer + price at payment + today's rate,
// or a refusal. No rendering, no transport.
import { classifyTransaction, isSignature, REFUSALS } from '../lib/transfer.js';
import { pickHistoricMark, checkCurrentMark, historyInRange, MARK_REFUSALS } from '../lib/marks.js';
import { CURRENCIES } from '../lib/refund.js';
import { CLUSTERS, clusterOf } from '../lib/cluster.js';
import { verifyReturn, simulateReturn, memoFor, isLamports, RETURN_REFUSALS } from '../lib/request.js';

const liveCluster = (c) => (c === 'devnet' ? 'devnet' : 'mainnet'); // a local recording cannot be looked up
const sourceOf = (cluster) => ({ chain: `${CLUSTERS[cluster].label}, finalized`, price: 'CoinGecko API' });
const SOURCE = sourceOf('mainnet');

async function currentMark(adapters, currency, nowSec) {
  let raw = null;
  try {
    raw = await adapters.getCurrentPrices();
  } catch {
    raw = null;
  }
  const mark = raw ? { price: raw[currency], updatedAt: raw.updatedAt, fetchedAt: raw.fetchedAt } : null;
  const check = checkCurrentMark(mark, nowSec);
  if (!check.ok) return { state: check.code === 'current_stale' ? 'stale' : 'unavailable', refusal: strip(check), ...(mark || {}) };
  return { state: 'live', ...mark, ageSec: check.ageSec };
}

const strip = ({ ok, ...rest }) => rest;

export async function liveReceipt(adapters, { signature, currency = 'usd', cluster = 'mainnet', nowSec = Math.floor(Date.now() / 1000) }) {
  if (!CURRENCIES[currency]) currency = 'usd';
  cluster = liveCluster(cluster);
  const base = { mode: 'live', cluster, currency, sources: sourceOf(cluster) };
  if (!isSignature(signature)) return { ...base, refusal: { code: 'bad_signature', ...REFUSALS.bad_signature } };

  let tx;
  try {
    tx = await adapters.getTransaction(signature, cluster);
  } catch {
    return {
      ...base,
      refusal: {
        code: 'chain_unavailable',
        title: 'Solana did not answer',
        detail: 'We could not read the transaction from the public Solana RPC, so nothing is shown.',
        fix: 'Try again in a minute.',
      },
    };
  }
  const verdict = classifyTransaction(tx, signature);
  if (!verdict.ok) return { ...base, refusal: strip(verdict) };
  const { transfer } = verdict;

  if (!historyInRange(transfer.blockTime, nowSec, adapters.cfg.paidHistory)) {
    return { ...base, transfer, refusal: { code: 'history_out_of_range', ageDays: Math.floor((nowSec - transfer.blockTime) / 86400), ...MARK_REFUSALS.history_out_of_range } };
  }
  let prices = [];
  try {
    prices = await adapters.getHistoricPrices(currency, transfer.blockTime);
  } catch {
    prices = [];
  }
  const historic = pickHistoricMark(prices, transfer.blockTime);
  if (!historic.ok) return { ...base, transfer, refusal: strip(historic) };

  const current = await currentMark(adapters, currency, nowSec);
  return { ...base, transfer, original: { ...historic.mark, state: 'historic' }, current };
}

/** A no-wallet sample: recorded transfer and recorded price at payment, today's rate live when reachable. */
export async function sampleReceipt(adapters, fixtures, { id = 'loan', currency = 'usd', nowSec = Math.floor(Date.now() / 1000) }) {
  if (!CURRENCIES[currency]) currency = 'usd';
  const sample = fixtures.samples[id] || fixtures.samples.loan;
  const kind = fixtures.samples[id] ? id : 'loan';
  const verdict = classifyTransaction(sample.transaction, sample.signature);
  const historic = pickHistoricMark(sample.historicPrices[currency], verdict.transfer.blockTime);
  let current = await currentMark(adapters, currency, nowSec);
  if (current.state !== 'live') {
    // Safe fallback for samples only: replay the rate recorded with them, labelled as recorded.
    const rec = fixtures.recordedCurrent;
    current = { state: 'recorded', price: rec[currency], updatedAt: rec.updatedAt, fetchedAt: fixtures.recordedAt };
  }
  return {
    mode: 'sample',
    kind,
    currency,
    sources: SOURCE,
    recordedAt: fixtures.recordedAt,
    note: sample.note,
    transfer: verdict.transfer,
    original: { ...historic.mark, state: 'recorded' },
    current,
  };
}

const RECORDED_RETURNS = [
  { id: 'correct', label: 'The agreed amount, with the memo' },
  { id: 'partial', label: 'A part payment' },
  { id: 'wrongRecipient', label: 'Sent to the wrong wallet' },
];
export const recordedReturns = (devnet) => (devnet ? RECORDED_RETURNS.filter((r) => devnet.returns[r.id]).map((r) => ({ ...r, signature: devnet.returns[r.id].signature })) : []);

/** The recorded test-network loan: a real transfer between throwaway test wallets, shown as a sample. */
export async function recordedReceipt(adapters, devnet, { currency = 'usd', nowSec = Math.floor(Date.now() / 1000) }) {
  if (!CURRENCIES[currency]) currency = 'usd';
  const verdict = classifyTransaction(devnet.original.transaction, devnet.original.signature);
  const historic = pickHistoricMark(devnet.historicPrices[currency], verdict.transfer.blockTime);
  let current = await currentMark(adapters, currency, nowSec);
  if (current.state !== 'live') {
    const rec = devnet.recordedCurrent;
    current = { state: 'recorded', price: rec[currency], updatedAt: rec.updatedAt, fetchedAt: devnet.recordedAt };
  }
  return {
    mode: 'sample',
    cluster: devnet.cluster,
    kind: 'loan',
    currency,
    sources: sourceOf(devnet.cluster),
    recordedAt: devnet.recordedAt,
    note: `A real loan and three real returns sent on ${devnet.cluster === 'devnet' ? 'devnet' : 'a local Solana test validator'} between throwaway test wallets made for this demo. ${CLUSTERS[devnet.cluster].note} The prices are those of real SOL.`,
    agreed: { basis: devnet.basis, lamports: devnet.agreedLamports },
    transfer: verdict.transfer,
    original: { ...historic.mark, state: 'recorded' },
    current,
  };
}

/** Replays one recorded test-network return through the real checker. The amount to check against is the caller's. */
export function recordedReturn(devnet, { which = 'correct', lamports }) {
  const rec = devnet.returns[which];
  if (!rec || !isLamports(lamports)) return { mode: 'recorded', cluster: devnet.cluster, matched: false, refusal: BAD_TERMS };
  const { transfer } = classifyTransaction(devnet.original.transaction, devnet.original.signature);
  return {
    ...shape('recorded', lamports, verifyReturn(rec.transaction, rec.signature, termsOf(transfer, lamports)), rec.signature),
    cluster: devnet.cluster,
    note: devnet.cluster === 'devnet' ? 'A real devnet transaction, recorded with this demo. Open it on Solana Explorer to see it on devnet.' : 'A real transaction on a local test validator, recorded with this demo. It is not on any public network.',
  };
}

/** A recorded real transaction that Fair Return refuses. */
export function refusalExample(example) {
  const verdict = classifyTransaction(example.transaction, example.signature);
  return { mode: 'sample', currency: 'usd', sources: SOURCE, recordedAt: example.recordedAt, signature: example.signature, refusal: strip(verdict) };
}

const CHAIN_DOWN = {
  code: 'chain_unavailable',
  title: 'Solana did not answer',
  detail: 'We could not read from the public Solana RPC, so the return was not checked.',
  fix: 'Try again in a minute.',
};
const BAD_TERMS = {
  code: 'bad_terms',
  title: 'This agreement cannot be checked',
  detail: 'The original transfer or the agreed amount is missing or not valid.',
  fix: 'Open the agreement again from the original transfer.',
};
const termsOf = (transfer, lamports) => ({
  originalSignature: transfer.signature,
  payTo: transfer.from,
  payFrom: transfer.to,
  originalBlockTime: transfer.blockTime,
  lamports,
});
const shape = (mode, lamports, v, returnSignature) => {
  const { ok, transfer, ...rest } = v;
  return ok
    ? { mode, agreedLamports: lamports, returnSignature, matched: true, transfer, ...rest }
    : { mode, agreedLamports: lamports, returnSignature, matched: false, transfer, refusal: rest };
};

async function originalTransfer(adapters, original, cluster) {
  if (!isSignature(original)) return { refusal: BAD_TERMS };
  let tx;
  try { tx = await adapters.getTransaction(original, cluster); } catch { return { refusal: CHAIN_DOWN }; }
  const v = classifyTransaction(tx, original);
  return v.ok ? { transfer: v.transfer } : { refusal: BAD_TERMS };
}

/** Check a pasted return signature against the agreement on chain. */
export async function checkReturn(adapters, { original, returnSignature, lamports, cluster = 'mainnet' }) {
  cluster = liveCluster(cluster);
  if (!isLamports(lamports)) return { mode: 'live', matched: false, refusal: BAD_TERMS };
  if (!isSignature(returnSignature)) return { mode: 'live', matched: false, refusal: { code: 'return_bad_signature', ...RETURN_REFUSALS.return_bad_signature } };
  const o = await originalTransfer(adapters, original, cluster);
  if (o.refusal) return { mode: 'live', matched: false, refusal: o.refusal };
  let tx;
  try { tx = await adapters.getTransaction(returnSignature, cluster); } catch { return { mode: 'live', matched: false, refusal: CHAIN_DOWN }; }
  return { ...shape('live', lamports, verifyReturn(tx, returnSignature, termsOf(o.transfer, lamports)), returnSignature), cluster };
}

/** Look for the return by its memo among the latest transactions of the wallet that is owed. */
export async function findReturn(adapters, { original, lamports, cluster = 'mainnet' }) {
  cluster = liveCluster(cluster);
  if (!isLamports(lamports)) return { mode: 'live', matched: false, refusal: BAD_TERMS };
  const o = await originalTransfer(adapters, original, cluster);
  if (o.refusal) return { mode: 'live', matched: false, refusal: o.refusal };
  let list;
  try { list = await adapters.getSignaturesForAddress(o.transfer.from, 50, cluster); } catch { return { mode: 'live', matched: false, refusal: CHAIN_DOWN }; }
  const memo = memoFor(original);
  const hits = list.filter((s) => !s.err && typeof s.memo === 'string' && s.memo.includes(memo) && s.signature !== original);
  if (!hits.length) return { mode: 'live', agreedLamports: lamports, matched: false, refusal: { code: 'return_not_seen', ...RETURN_REFUSALS.return_not_seen } };
  const terms = termsOf(o.transfer, lamports);
  let last = null;
  for (const h of hits) {
    let tx;
    try { tx = await adapters.getTransaction(h.signature, cluster); } catch { return { mode: 'live', matched: false, refusal: CHAIN_DOWN }; }
    last = { ...shape('live', lamports, verifyReturn(tx, h.signature, terms), h.signature), cluster, candidates: hits.length };
    if (last.matched) return last;
  }
  return last;
}

export const SIMULATED_RETURNS = [
  { id: 'exact', label: 'The agreed amount, with the memo' },
  { id: 'short', label: 'Half the amount' },
  { id: 'nomemo', label: 'Right amount, no memo' },
  { id: 'token', label: 'Sent in USDC instead' },
];

/** Sample path only: made-up returns (and one recorded real token transfer) run through the real checker. */
export function simulatedReturn(fixtures, refusals, { id = 'loan', which = 'exact', lamports, nowSec }) {
  const sample = fixtures.samples[id] || fixtures.samples.loan;
  const { transfer } = classifyTransaction(sample.transaction, sample.signature);
  if (!isLamports(lamports)) return { mode: 'simulation', matched: false, refusal: BAD_TERMS };
  const terms = termsOf(transfer, lamports);
  if (which === 'token') {
    const ex = refusals.examples.find((e) => e.id === 'token');
    return { ...shape('recorded', lamports, verifyReturn(ex.transaction, ex.signature, terms), ex.signature), note: 'A real recorded USDC transfer between other wallets, used to show the refusal.' };
  }
  const amount = which === 'short' ? (BigInt(lamports) / 2n).toString() : lamports;
  const tx = simulateReturn({ from: transfer.to, to: transfer.from, lamports: amount, memo: which === 'nomemo' ? null : memoFor(transfer.signature), blockTime: nowSec });
  const fakeSig = 'S'.repeat(88); // stands in for a signature; never shown as one
  return { ...shape('simulation', lamports, verifyReturn(tx, fakeSig, terms), null), note: 'Simulation: this return was never sent. It shows what the check says.' };
}
