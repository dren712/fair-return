// The return leg. Pure: builds the Solana Pay transfer request for the agreed amount and checks a
// return transaction against the agreement. Fair Return never signs or sends; the payer's wallet does.
import { classifyTransaction, isSignature } from './transfer.js';

export const MEMO_PREFIX = 'fair-return:';
export const memoFor = (originalSignature) => `${MEMO_PREFIX}${originalSignature}`;

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isAddress = (s) => typeof s === 'string' && ADDRESS.test(s);
export const isLamports = (s) => typeof s === 'string' && /^[1-9]\d{0,18}$/.test(s);

/** Lamports → the decimal SOL string Solana Pay expects (no exponent, no trailing zeros). */
export function solDecimal(lamports) {
  const n = BigInt(lamports);
  if (n <= 0n) throw new RangeError('amount must be positive');
  const whole = n / 1_000_000_000n;
  const frac = (n % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Solana Pay transfer request (https://docs.solanapay.com/spec): the wallet that opens it builds,
 * signs and sends a native SOL transfer with the memo attached.
 */
export function solanaPayUrl({ recipient, lamports, originalSignature, label = 'Fair Return', message }) {
  if (!isAddress(recipient)) throw new Error('recipient is not a Solana address');
  if (!isSignature(originalSignature)) throw new Error('original signature is not valid');
  const q = [
    `amount=${solDecimal(lamports)}`,
    `label=${encodeURIComponent(label)}`,
    message ? `message=${encodeURIComponent(message)}` : null,
    `memo=${encodeURIComponent(memoFor(originalSignature))}`,
  ].filter(Boolean);
  return `solana:${recipient}?${q.join('&')}`;
}

export const RETURN_REFUSALS = {
  return_bad_signature: { title: 'That does not look like a Solana transaction signature', detail: 'A signature is 86 to 88 letters and digits.', fix: 'Copy the full signature of the return from the wallet that sent it.' },
  return_same_tx: { title: 'That is the original transfer, not the return', detail: 'The signature you pasted is the transfer this agreement is about.', fix: 'Paste the signature of the transfer that sent SOL back.' },
  return_not_found: { title: 'No finalized transaction with that signature', detail: 'This network has no finalized record of it. It may be seconds old, on the other network, or mistyped.', fix: 'Wait a minute, then check again.' },
  return_not_seen: { title: 'No return citing this transfer was found', detail: 'None of the latest 50 transactions of the wallet that is owed carries the memo for this agreement.', fix: 'If the return was sent without the request, paste its signature to see what it does and does not match.' },
  return_failed: { title: 'That transaction failed, so nothing came back', detail: 'It is on the chain but ended in an error. No SOL moved.', fix: 'Send the return again from the request.' },
  return_wrong_token: { title: 'The return was not made in SOL', detail: 'That transaction moved a token rather than SOL. The agreement is for SOL, so it does not count as the return.', fix: 'Agree between you what to do with the token that was sent. The SOL return is still open.' },
  return_ambiguous: { title: 'We cannot tell which amount was the return', detail: 'That transaction does more than send one SOL amount from one wallet to another.', fix: 'Use a transaction that contains exactly one SOL transfer.' },
  return_wrong_recipient: { title: 'That SOL went to a different wallet', detail: 'The return has to arrive at the wallet that sent the original transfer.', fix: 'Check the recipient. The return is still open.' },
  return_before_original: { title: 'That transfer happened before the original', detail: 'A return cannot be older than the transfer it gives back.', fix: 'Paste the signature of the transfer that sent SOL back.' },
  return_memo_missing: { title: 'This transfer does not cite the original', detail: 'It reached the right wallet, but it carries no memo naming the original transfer, so the chain does not tie it to this agreement.', fix: 'If you both accept it as the return, note that yourselves. Fair Return will not mark it as matched.' },
  return_memo_mismatch: { title: 'This transfer cites something else', detail: 'It reached the right wallet, but its memo does not name the original transfer of this agreement.', fix: 'Check that you pasted the return for this agreement.' },
  return_partial: { title: 'Only part of the agreed amount came back', detail: 'The transfer cites the original and reached the right wallet, but it is short.', fix: 'The shortfall is still owed under what you agreed.' },
};

const refuse = (code, extra = {}) => ({ ok: false, code, ...RETURN_REFUSALS[code], ...extra });

/**
 * Check a return transaction against the agreement.
 * @param {object|null} tx  jsonParsed getTransaction result for the return
 * @param {string} returnSignature
 * @param {{originalSignature:string, payTo:string, payFrom:string, originalBlockTime:number, lamports:string}} terms
 *   payTo = sender of the original transfer (is owed), payFrom = its recipient (owes)
 */
export function verifyReturn(tx, returnSignature, terms) {
  if (!isSignature(returnSignature)) return refuse('return_bad_signature');
  if (returnSignature === terms.originalSignature) return refuse('return_same_tx');
  const v = classifyTransaction(tx, returnSignature);
  if (!v.ok) {
    const map = { not_found: 'return_not_found', failed: 'return_failed', unmatched_asset: 'return_wrong_token', ambiguous: 'return_ambiguous', missing_timestamp: 'return_not_found' };
    return refuse(map[v.code] || 'return_ambiguous');
  }
  const t = v.transfer;
  const agreed = BigInt(terms.lamports);
  const got = BigInt(t.lamports);
  if (t.blockTime < terms.originalBlockTime) return refuse('return_before_original', { transfer: t });
  if (t.to !== terms.payTo) return refuse('return_wrong_recipient', { transfer: t });
  if (!t.memo) return refuse('return_memo_missing', { transfer: t });
  if (!t.memo.includes(memoFor(terms.originalSignature))) return refuse('return_memo_mismatch', { transfer: t });
  if (got < agreed) return refuse('return_partial', { transfer: t, shortLamports: (agreed - got).toString() });
  return {
    ok: true,
    transfer: t,
    extraLamports: (got - agreed).toString(),
    fromOtherWallet: t.from !== terms.payFrom,
  };
}

/** A made-up return in the shape the RPC gives, for the labelled simulation and the tests. Never shown as real. */
export function simulateReturn({ from, to, lamports, memo, blockTime, fee = 5000 }) {
  const amount = Number(BigInt(lamports));
  const ix = [];
  if (memo) ix.push({ program: 'spl-memo', programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: memo });
  ix.push({ program: 'system', programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: from, destination: to, lamports: amount } } });
  const start = amount + 1_000_000_000;
  return {
    slot: 0,
    blockTime,
    meta: { err: null, fee, innerInstructions: [], preBalances: [start, 1_000_000, 1, 1], postBalances: [start - amount - fee, 1_000_000 + amount, 1, 1], preTokenBalances: [], postTokenBalances: [] },
    transaction: { message: { accountKeys: [{ pubkey: from, signer: true, writable: true }, { pubkey: to, signer: false, writable: true }, { pubkey: '11111111111111111111111111111111' }, { pubkey: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' }], instructions: ix }, signatures: [] },
    simulated: true,
  };
}
