// Builds the plain-language agreement text. Pure.
import { compareRefunds, explain, formatMoney, formatPrice, formatSol, CURRENCIES, KINDS, BASES } from './refund.js';
import { memoFor } from './request.js';
import { CLUSTERS, clusterOf, explorerUrl } from './cluster.js';

const utc = (sec) => new Date(sec * 1000).toISOString().replace('T', ' ').replace(/:\d\d\.\d+Z$/, ' UTC');
const cap = (x) => x[0].toUpperCase() + x.slice(1);

/**
 * @param {object} a
 * @param {'sameSol'|'sameValue'|'split'} a.choice
 * @param {object} a.transfer  verified transfer (lib/transfer.js)
 * @param {object} a.original  historic mark {price, sampleTime, offsetSec, resolution}
 * @param {object} a.current   current mark {price, updatedAt}
 * @param {string} a.currency
 * @param {'live'|'sample'} a.mode
 * @param {'loan'|'refund'|'deposit'} a.kind
 * @param {string} [a.agreedLamports]  amount fixed when the two people agreed; defaults to the amount at current.price
 * @param {number} a.nowSec
 */
export function buildAgreement({ choice, transfer, original, current, currency, mode, kind = 'loan', agreedLamports, nowSec, cluster = 'mainnet' }) {
  cluster = clusterOf(cluster);
  if (!BASES[choice]) throw new Error('choose an option first');
  const r = compareRefunds({ lamports: transfer.lamports, priceThen: original.price, priceNow: current.price });
  const k = KINDS[kind] || KINDS.loan;
  const text = explain(r, currency, kind);
  const cur = CURRENCIES[currency].code;
  const amount = BigInt(agreedLamports ?? r[choice].lamports);
  const moved = amount !== r[choice].lamports;
  const offsetMin = Math.round(Math.abs(original.offsetSec) / 60);
  const what = {
    sameSol: `Same coins. ${cap(k.returner)} returns the original SOL amount.`,
    sameValue: `Same value. ${cap(k.returner)} returns SOL worth the original ${cur} value (${formatMoney(r.originalCents, currency)}) at the rate when we agreed.`,
    split: `Split the difference. ${cap(k.returner)} returns SOL worth halfway between the original ${cur} value and what the same coins are worth now, at the rate when we agreed. Each side carries half of the price move.`,
  }[choice];
  const others = Object.keys(BASES).filter((b) => b !== choice)
    .map((b) => `${BASES[b].title}: ${formatSol(r[b].lamports)}, worth ${formatMoney(r[b].valueNowCents, currency)} at the rate below.`);

  const lines = [
    `${k.back.toUpperCase()} AGREEMENT`,
    mode === 'sample' ? `SAMPLE: built from a public transfer that stands in for a ${k.noun}. Not a real ${k.back}.` : null,
    cluster !== 'mainnet' ? `${CLUSTERS[cluster].short.toUpperCase()}: a test network. The SOL here has no value; the prices below are those of real SOL.` : null,
    '',
    'What we agree',
    what,
    `Amount to return: ${formatSol(amount)} to ${transfer.from}`,
    moved ? 'This amount was fixed when we agreed. The rate below has moved since.' : (r.direction === 'equal' ? text.sameSol : text[choice]),
    '',
    `The original ${k.noun}`,
    `Amount: ${formatSol(transfer.lamports)}`,
    `Sent: ${utc(transfer.blockTime)}`,
    `From (${k.sender.replace('the ', '')}): ${transfer.from}`,
    `To (${k.returner.replace('the ', '')}): ${transfer.to}`,
    `Network: ${CLUSTERS[cluster].label}`,
    `Solana transaction: ${transfer.signature}`,
    explorerUrl(transfer.signature, cluster) ? `Check it: ${explorerUrl(transfer.signature, cluster)}` : null,
    'The chain proves the transfer. It does not prove why the SOL was sent.',
    '',
    'The prices used',
    `At the time: 1 SOL = ${formatPrice(original.price, currency)} (CoinGecko ${original.resolution} sample at ${utc(original.sampleTime)}, ${offsetMin} min from the transfer). Original value: ${formatMoney(r.originalCents, currency)}.`,
    `Now: 1 SOL = ${formatPrice(current.price, currency)} (CoinGecko, updated ${utc(current.updatedAt)}).`,
    '',
    'The other options, for the record',
    ...others,
    '',
    'How the return is recognised',
    `The return is one SOL transfer to the wallet above with the memo: ${memoFor(transfer.signature)}`,
    'Fair Return can check a return against this: right wallet, at least the agreed amount, and that memo.',
    '',
    'Limits',
    'Two people can fairly choose any of these options. This records the choice; it does not decide who is right.',
    'Fair Return did not send, hold or receive any money. Network fees are not included.',
    'This is not legal, tax or financial advice.',
    `Prepared ${utc(nowSec)} with Fair Return. Price data by CoinGecko (https://www.coingecko.com).`,
  ];
  return lines.filter((l) => l !== null).join('\n') + '\n';
}
