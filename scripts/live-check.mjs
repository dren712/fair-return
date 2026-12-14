// Network check against the real services (not part of `npm test`): node scripts/live-check.mjs [signature]
import { createAdapters, config } from '../server/adapters.js';
import { liveReceipt } from '../server/receipt.js';
import { compareRefunds, formatSol, formatMoney } from '../lib/refund.js';

const signature = process.argv[2] || '21aZQnBSKHqX7sSEfN8PupPJnBAJDpsDG4yBgKzAKCaqzYjWmYZpMs2D8MbGnipoD8okwiGCcFdmfUfU8NSYVRqU';
const cfg = config();
const r = await liveReceipt(createAdapters(cfg), { signature, currency: 'usd' });
console.log('CoinGecko key configured:', cfg.hasKey ? 'yes' : 'no (public API)');
if (r.refusal) {
  console.log('REFUSED:', r.refusal.code, '-', r.refusal.title);
  process.exit(2);
}
console.log('transfer:', formatSol(BigInt(r.transfer.lamports)), 'at', new Date(r.transfer.blockTime * 1000).toISOString());
console.log('price then:', r.original.price, `(${r.original.resolution}, ${r.original.offsetSec}s from transfer)`);
console.log('price now :', r.current.state, r.current.price ?? '', r.current.refusal?.code ?? '');
if (r.current.state !== 'live') process.exit(3);
const c = compareRefunds({ lamports: r.transfer.lamports, priceThen: r.original.price, priceNow: r.current.price });
console.log('same coins:', formatSol(c.sameSol.lamports), '=', formatMoney(c.sameSol.valueNowCents, 'usd'), 'today');
console.log('same value:', formatSol(c.sameValue.lamports), '=', formatMoney(c.sameValue.valueNowCents, 'usd'), 'today');
console.log('split 50/50:', formatSol(c.split.lamports), '=', formatMoney(c.split.valueNowCents, 'usd'), 'today');
