// Base58 (Bitcoin alphabet), as Solana uses for addresses and signatures. Pure.
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function encode58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = '1' + out; }
  return out;
}

/** @returns {Uint8Array|null} null when the text is not base58 */
export function decode58(text) {
  if (typeof text !== 'string' || !text) return null;
  let n = 0n;
  for (const c of text) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const body = [];
  while (n > 0n) { body.unshift(Number(n & 255n)); n >>= 8n; }
  let zeros = 0;
  for (const c of text) { if (c !== '1') break; zeros++; }
  return Uint8Array.from([...new Array(zeros).fill(0), ...body]);
}
