// The refund comparison. Pure integer math (BigInt) so the browser, the server and the tests
// all produce the same figures. Prices are scaled to 8 decimals, local values to minor units (cents).

export const LAMPORTS_PER_SOL = 1_000_000_000n;
const PRICE_SCALE = 100_000_000n; // 1e8
const CENTS = 100n;

export const CURRENCIES = {
  usd: { code: 'USD', name: 'US dollars', locale: 'en-US' },
  eur: { code: 'EUR', name: 'euros', locale: 'en-IE' },
  gbp: { code: 'GBP', name: 'pounds', locale: 'en-GB' },
  inr: { code: 'INR', name: 'rupees', locale: 'en-IN' },
};

const divRound = (n, d) => {
  const neg = (n < 0n) !== (d < 0n);
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = (a + b / 2n) / b;
  return neg ? -q : q;
};

export function scalePrice(price) {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new RangeError('price must be a positive number');
  return BigInt(Math.round(price * 1e8));
}

/** lamports × price → minor units (cents), rounded half up */
export function valueCents(lamports, priceScaled) {
  return divRound(BigInt(lamports) * priceScaled * CENTS, LAMPORTS_PER_SOL * PRICE_SCALE);
}

/** cents ÷ price → lamports, rounded half up */
export function lamportsFor(cents, priceScaled) {
  return divRound(BigInt(cents) * LAMPORTS_PER_SOL * PRICE_SCALE, priceScaled * CENTS);
}

/**
 * Compare the fair meanings of "give it back": same coins, same value, split.
 * @param {{lamports: string|bigint, priceThen: number, priceNow: number}} input
 */
export function compareRefunds({ lamports, priceThen, priceNow }) {
  const paid = BigInt(lamports);
  if (paid <= 0n) throw new RangeError('lamports must be positive');
  const then = scalePrice(priceThen);
  const now = scalePrice(priceNow);

  const originalCents = valueCents(paid, then);

  // Option "same SOL": the seller sends back exactly what arrived.
  const sameSolValueNow = valueCents(paid, now);
  // Option "same value": the seller sends back SOL worth the original local value today.
  // An unchanged price must give back exactly the original amount, not a cent-rounded neighbour.
  const sameValueLamports = now === then ? paid : lamportsFor(originalCents, now);

  const valueGap = sameSolValueNow - originalCents; // sender's local-value change under "same SOL"
  const solGap = sameValueLamports - paid; // seller's extra SOL under "same value"

  // Option "split": each side carries half of the local-value move.
  const splitCents = divRound(originalCents + sameSolValueNow, 2n);
  const splitLamports = now === then ? paid : lamportsFor(splitCents, now);

  const direction = now === then || (valueGap === 0n && solGap === 0n) ? 'equal' : now > then ? 'rose' : 'fell';

  return {
    paidLamports: paid,
    originalCents,
    direction,
    movePct: Number(((now - then) * 1_000_000n) / then) / 10_000,
    sameSol: { lamports: paid, valueNowCents: sameSolValueNow, valueGapCents: valueGap, solGapLamports: 0n },
    sameValue: { lamports: sameValueLamports, valueNowCents: valueCents(sameValueLamports, now), valueGapCents: 0n, solGapLamports: solGap },
    split: { lamports: splitLamports, valueNowCents: valueCents(splitLamports, now), valueGapCents: valueCents(splitLamports, now) - originalCents, solGapLamports: splitLamports - paid },
  };
}

// ---------- formatting ----------

export function formatSol(lamports, { sign = false } = {}) {
  let n = BigInt(lamports);
  const neg = n < 0n;
  if (neg) n = -n;
  const whole = n / LAMPORTS_PER_SOL;
  let frac = (n % LAMPORTS_PER_SOL).toString().padStart(9, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  const s = `${whole.toLocaleString('en-US')}.${frac}`;
  return `${neg ? '−' : sign ? '+' : ''}${s} SOL`;
}

export function formatMoney(cents, currency, { sign = false } = {}) {
  let n = BigInt(cents);
  const neg = n < 0n;
  if (neg) n = -n;
  const c = CURRENCIES[currency] || CURRENCIES.usd;
  const s = new Intl.NumberFormat(c.locale, { style: 'currency', currency: c.code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) / 100);
  return `${neg ? '−' : sign ? '+' : ''}${s}`;
}

export function formatPrice(price, currency) {
  const c = CURRENCIES[currency] || CURRENCIES.usd;
  return new Intl.NumberFormat(c.locale, { style: 'currency', currency: c.code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(price);
}

/** The three bases two people can agree on. */
export const BASES = {
  sameSol: { title: 'Same coins', short: 'same coins' },
  sameValue: { title: 'Same value', short: 'same value' },
  split: { title: 'Split the difference', short: 'split 50/50' },
};

/** Words for the situations Fair Return covers. The sender of the original transfer gets SOL back. */
export const KINDS = {
  loan: { sender: 'the lender', returner: 'the borrower', gave: 'lent', event: 'the loan was made', noun: 'loan', back: 'repayment' },
  refund: { sender: 'the buyer', returner: 'the seller', gave: 'paid', event: 'the payment was made', noun: 'payment', back: 'refund' },
  deposit: { sender: 'the payer', returner: 'the holder', gave: 'put down', event: 'the deposit was paid', noun: 'deposit', back: 'deposit return' },
};

const cap = (s) => s[0].toUpperCase() + s.slice(1);

/** Plain-language sentence for each option: who carries the price move. */
export function explain(result, currency, kind = 'loan') {
  const k = KINDS[kind] || KINDS.loan;
  const { direction, sameSol, sameValue, split } = result;
  const abs = (n) => (n < 0n ? -n : n);
  if (direction === 'equal') {
    return {
      headline: 'All three answers are the same today',
      sameSol: `SOL is worth what it was when ${k.event}. ${cap(k.sender)} gets back what they ${k.gave} either way.`,
      sameValue: `SOL is worth what it was when ${k.event}. Nobody carries a price move.`,
      split: 'There is no price move to split.',
    };
  }
  const money = formatMoney(abs(sameSol.valueGapCents), currency);
  const sol = formatSol(abs(sameValue.solGapLamports));
  const halfMoney = formatMoney(abs(split.valueGapCents), currency);
  const halfSol = formatSol(abs(split.solGapLamports));
  if (direction === 'fell') {
    return {
      headline: `SOL is worth less than when ${k.event}`,
      sameSol: `${cap(k.sender)} gets back ${money} less than they ${k.gave}. ${cap(k.sender)} carries the price drop.`,
      sameValue: `${cap(k.returner)} sends ${sol} more than they received. ${cap(k.returner)} carries the price drop.`,
      split: `${cap(k.sender)} gets back ${halfMoney} less than they ${k.gave}, and ${k.returner} sends ${halfSol} more than they received. Each carries half the drop.`,
    };
  }
  return {
    headline: `SOL is worth more than when ${k.event}`,
    sameSol: `${cap(k.sender)} gets back ${money} more than they ${k.gave}. ${cap(k.sender)} keeps the price rise.`,
    sameValue: `${cap(k.returner)} sends ${sol} less than they received. ${cap(k.returner)} keeps the price rise.`,
    split: `${cap(k.sender)} gets back ${halfMoney} more than they ${k.gave}, and ${k.returner} sends ${halfSol} less than they received. Each keeps half the rise.`,
  };
}
