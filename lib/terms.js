// "Both wallets sign the terms": one deterministic text built from the agreement, signed off-chain
// by each wallet (Wallet Standard solana:signMessage), and a verifier. Signing moves no funds.
// Runs in the browser and in Node 20+ (WebCrypto Ed25519).
import { decode58 } from './base58.js';
import { isSignature } from './transfer.js';
import { isAddress, isLamports, memoFor, solDecimal } from './request.js';
import { BASES, KINDS } from './refund.js';
import { CLUSTERS } from './cluster.js';

export const TERMS_VERSION = 'Fair Return terms v1';

export const TERMS_REFUSALS = {
  terms_invalid: { title: 'These terms are not complete', detail: 'The network, kind, basis, amount, original transfer or one of the two wallets is missing or not valid.' },
  terms_edited: { title: 'The text was changed after it was written', detail: 'The text does not match the agreement it claims to state, so signatures on it are not accepted.' },
  sig_bad_format: { title: 'That is not a signature', detail: 'A wallet signature is 64 bytes, written as 86 to 88 letters and digits.' },
  key_invalid: { title: 'That wallet address is not a valid signing key', detail: 'The address is not a point a wallet could sign with.' },
  key_small_order: { title: 'That wallet address is a weak key', detail: 'It is one of a few special keys for which a "signature" can be forged for any text. Fair Return refuses them.' },
  sig_malformed: { title: 'That signature is malformed', detail: 'It is not in the standard form wallets produce.' },
  sig_mismatch: { title: 'The signature does not match these terms', detail: 'It was not made by this wallet, or it was made over a different text: another amount, basis, transfer or wallet.' },
  wallet_not_party: { title: 'This wallet is not one of the two in the transfer', detail: 'Only the wallet that sent the original transfer and the wallet that received it can sign.' },
  no_sign_feature: { title: 'This wallet cannot sign messages', detail: 'It does not offer message signing to web pages.' },
  sign_declined: { title: 'Nothing was signed', detail: 'The wallet did not return a signature.' },
};
const refuse = (code) => ({ ok: false, code, ...TERMS_REFUSALS[code] });

/** @param {{cluster:string, kind:string, basis:string, lamports:string, originalSignature:string, from:string, to:string}} f */
export function termsValid(f) {
  return Boolean(f && CLUSTERS[f.cluster] && KINDS[f.kind] && BASES[f.basis] && isLamports(f.lamports)
    && isSignature(f.originalSignature) && isAddress(f.from) && isAddress(f.to) && f.from !== f.to);
}

/** The exact text both wallets sign. Same fields in, same bytes out. */
export function termsText(f) {
  if (!termsValid(f)) throw new Error('terms are not complete');
  const k = KINDS[f.kind];
  return [
    TERMS_VERSION,
    `Network: ${CLUSTERS[f.cluster].label}`,
    `Kind: ${k.noun}`,
    `Original transfer: ${f.originalSignature}`,
    `From (${k.sender.replace('the ', '')}): ${f.from}`,
    `To (${k.returner.replace('the ', '')}): ${f.to}`,
    `Basis: ${BASES[f.basis].short}`,
    `Amount to return: ${solDecimal(f.lamports)} SOL (${f.lamports} lamports)`,
    `Return to: ${f.from}`,
    `Return memo: ${memoFor(f.originalSignature)}`,
    'Signing this message agrees these terms. It sends no transaction and moves no funds.',
  ].join('\n');
}

// ---- ed25519 point checks (BigInt), only what is needed to refuse weak keys ----
const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (a) => ((a % P) + P) % P;
const pow = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n; } return r; };
const inv = (a) => pow(a, P - 2n);
const D = mod(-121665n * inv(121666n));
const SQRT_M1 = pow(2n, (P - 1n) / 4n);
const le = (bytes) => { let n = 0n; for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]); return n; };

/** @returns {{x:bigint,y:bigint}|null} null when the 32 bytes are not a canonical curve point */
export function decodePoint(bytes) {
  if (!bytes || bytes.length !== 32) return null;
  const n = le(bytes);
  const sign = n >> 255n;
  const y = n & ((1n << 255n) - 1n);
  if (y >= P) return null;
  const u = mod(y * y - 1n);
  const v = mod(D * y * y + 1n);
  let x = pow(u * inv(v), (P + 3n) / 8n);
  if (mod(v * x * x) !== u) x = mod(x * SQRT_M1);
  if (mod(v * x * x) !== u) return null;
  if (x === 0n && sign === 1n) return null;
  if ((x & 1n) !== sign) x = mod(-x);
  return { x, y };
}
const add = (a, b) => {
  const t = mod(D * a.x * b.x * a.y * b.y);
  return { x: mod((a.x * b.y + b.x * a.y) * inv(1n + t)), y: mod((a.y * b.y + a.x * b.x) * inv(1n - t)) };
};
/** True when 8·point is the identity: the point generates at most 8 elements. */
export function isSmallOrder(point) {
  let q = point;
  for (let i = 0; i < 3; i++) q = add(q, q);
  return q.x === 0n && q.y === 1n;
}

/**
 * Check one wallet's signature over the exact text.
 * @param {string} text  @param {string} address base58 wallet address  @param {string} signature58
 */
export async function verifySignature(text, address, signature58) {
  const sig = isSignature(signature58) ? decode58(signature58) : null;
  if (!sig || sig.length !== 64) return refuse('sig_bad_format');
  const key = isAddress(address) ? decode58(address) : null;
  const A = key && key.length === 32 ? decodePoint(key) : null;
  if (!A) return refuse('key_invalid');
  if (isSmallOrder(A)) return refuse('key_small_order');
  const R = decodePoint(sig.slice(0, 32));
  if (!R || isSmallOrder(R) || le(sig.slice(32)) >= L) return refuse('sig_malformed');
  let good = false;
  try {
    const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    good = await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, k, sig, new TextEncoder().encode(text));
  } catch {
    good = false;
  }
  return good ? { ok: true } : refuse('sig_mismatch');
}

/**
 * Check the signatures of both parties over the terms.
 * @param {object} a
 * @param {object} a.fields  see termsText
 * @param {string} [a.text]  a copy of the text someone holds; must equal the text the fields give
 * @param {{sender?:string, returner?:string}} a.signatures  base58
 * @returns {Promise<{ok:boolean, complete:boolean, text?:string, sender?:object, returner?:object, refusal?:object}>}
 */
export async function verifyTerms({ fields, text, signatures = {} }) {
  if (!termsValid(fields)) return { ok: false, complete: false, refusal: refuse('terms_invalid') };
  const expected = termsText(fields);
  if (text != null && text !== expected) return { ok: false, complete: false, text: expected, refusal: refuse('terms_edited') };
  const one = async (address, sig) => (sig ? { ...(await verifySignature(expected, address, sig)), address } : { ok: false, missing: true, address });
  const sender = await one(fields.from, signatures.sender);
  const returner = await one(fields.to, signatures.returner);
  const bad = [sender, returner].some((p) => !p.ok && !p.missing);
  return { ok: !bad, complete: sender.ok && returner.ok, text: expected, sender, returner };
}

/** Text appended to the downloaded agreement. */
export function signatureBlock(fields, signatures = {}) {
  const k = KINDS[fields.kind];
  return [
    '',
    'Signed terms',
    'The two wallets can sign this exact text off-chain. Anyone can check the signatures against the two addresses.',
    '---',
    termsText(fields),
    '---',
    `Signature of ${k.sender} (${fields.from}): ${signatures.sender || 'not signed'}`,
    `Signature of ${k.returner} (${fields.to}): ${signatures.returner || 'not signed'}`,
    '',
  ].join('\n');
}
