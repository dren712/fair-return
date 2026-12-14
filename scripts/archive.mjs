// Records the sample transfer, its CoinGecko price marks and the refusal examples into fixtures/.
// Run once (needs network): node scripts/archive.mjs
import { writeFile } from 'node:fs/promises';
import { createAdapters, config } from '../server/adapters.js';

const SAMPLES = {
  loan: {
    signature: '21aZQnBSKHqX7sSEfN8PupPJnBAJDpsDG4yBgKzAKCaqzYjWmYZpMs2D8MbGnipoD8okwiGCcFdmfUfU8NSYVRqU',
    note: 'Public mainnet transfer of exactly 1 SOL, picked from a finalized block. It stands in for a loan; nothing is known about the two wallets or why the SOL moved.',
  },
  refund: {
    signature: '2PEhaUCdbUKHLsFJYPWUCVZA6aB4rQ414hQgzkoYhPj2d28CpHnVuu12gXPcWrNnXXmFnaJTbbquowuMt9iPzvKP',
    note: 'Public mainnet SOL transfer picked from a finalized block. It stands in for a purchase; nothing is known about what it paid for.',
  },
  deposit: {
    signature: 'uETWfXWUr9wNHA8jp4Hq8bkTzjN35uzyHABuidY4DKSmrbfaL3n6auPJJWHkMpn2RWUSEMjkwx9DrZgRmtN32V6',
    note: 'Public mainnet SOL transfer picked from a finalized block. It stands in for a deposit; nothing is known about the two wallets or why the SOL moved.',
  },
};
const REFUSALS = [
  { id: 'failed', label: 'A payment that failed', signature: 'VZ9ESWyPHw4JKLFzpRXoydCsvQY4njwfAcZSXyahYeCv4dAhbFZYVB58KFiSXtWEHh3uiFeorFYKT5NFunUuaZo' },
  { id: 'token', label: 'A payment made in USDC, not SOL', signature: '1EBxxrWkW2UDygNNK3uKnTCWK4KLcFt61WqAbqbxTdwfpwn8L1zr5nwTzFuFHWn5vB7dt1fXkGPxWz2nmTWJGtY' },
  { id: 'multi', label: 'One transaction with four SOL transfers', signature: '4aanZnCdFL9QeMb2Wbc2P2zcVtbbdAqByBYYRbXj7CtkBa2TRUaAWpwXDAboyR9mFtQPfYvHKRZT3BQdzZuDqmRj' },
];
const a = createAdapters(config());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retry = async (fn) => {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) { if (i >= 6) throw e; await sleep(20000); }
  }
};
const recordedAt = Math.floor(Date.now() / 1000);

const now = await retry(() => a.getCurrentPrices());
const samples = {};
for (const [id, def] of Object.entries(SAMPLES)) {
  const transaction = await retry(() => a.getTransaction(def.signature));
  const historicPrices = {};
  for (const c of ['usd', 'eur', 'gbp', 'inr']) {
    historicPrices[c] = await retry(() => a.getHistoricPrices(c, transaction.blockTime));
    await sleep(6000);
  }
  samples[id] = { ...def, transaction, historicPrices };
}
await writeFile('fixtures/samples.json', JSON.stringify({
  recordedAt,
  recordedCurrent: { usd: now.usd, eur: now.eur, gbp: now.gbp, inr: now.inr, updatedAt: now.updatedAt },
  samples,
}, null, 1));

const examples = [];
for (const r of REFUSALS) {
  examples.push({ ...r, transaction: await retry(() => a.getTransaction(r.signature)) });
  await sleep(1500);
}
await writeFile('fixtures/refusals.json', JSON.stringify({ recordedAt, examples }, null, 1));
console.log('recorded', new Date(recordedAt * 1000).toISOString());
