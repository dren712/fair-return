import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { encode58, decode58 } from '../lib/base58.js';
import { termsText, termsValid, verifyTerms, verifySignature, decodePoint, isSmallOrder, signatureBlock } from '../lib/terms.js';

const wallet = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const address = encode58(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url'));
  return { address, sign: (text) => encode58(sign(null, Buffer.from(text, 'utf8'), privateKey)) };
};
const lender = wallet();
const borrower = wallet();
const outsider = wallet();
const ORIGINAL = '21aZQnBSKHqX7sSEfN8PupPJnBAJDpsDG4yBgKzAKCaqzYjWmYZpMs2D8MbGnipoD8okwiGCcFdmfUfU8NSYVRqU';
const fields = { cluster: 'mainnet', kind: 'loan', basis: 'sameValue', lamports: '2523237598', originalSignature: ORIGINAL, from: lender.address, to: borrower.address };
const text = termsText(fields);
const hex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

test('base58 round-trips, including leading zeros', () => {
  for (const b of [[0, 0, 1, 2, 255], [255], new Array(32).fill(0), [...Buffer.from(decode58(lender.address))]]) {
    assert.deepEqual([...decode58(encode58(Uint8Array.from(b)))], b);
  }
  assert.equal(encode58(new Uint8Array(32)), '11111111111111111111111111111111');
  assert.equal(decode58('0OIl'), null);
});

test('terms text is deterministic and carries every agreed fact', () => {
  assert.equal(termsText({ ...fields }), text);
  assert.equal(termsText(Object.fromEntries(Object.entries(fields).reverse())), text); // field order does not matter
  for (const part of ['Fair Return terms v1', 'Solana mainnet', 'same value', '2.523237598 SOL (2523237598 lamports)', ORIGINAL, lender.address, borrower.address, `fair-return:${ORIGINAL}`, 'moves no funds']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(termsText({ ...fields, cluster: 'devnet' }).includes('Solana devnet'));
});

test('incomplete terms are refused, not signed', () => {
  for (const bad of [{ lamports: '0' }, { lamports: '1.5' }, { basis: 'half' }, { kind: 'gift' }, { cluster: 'testnet' }, { originalSignature: 'x' }, { from: 'x' }, { to: lender.address }]) {
    assert.equal(termsValid({ ...fields, ...bad }), false, JSON.stringify(bad));
    assert.throws(() => termsText({ ...fields, ...bad }));
  }
});

test('both wallets signed: complete', async () => {
  const v = await verifyTerms({ fields, text, signatures: { sender: lender.sign(text), returner: borrower.sign(text) } });
  assert.equal(v.ok, true);
  assert.equal(v.complete, true);
});

test('one signature: valid so far, not complete', async () => {
  const v = await verifyTerms({ fields, signatures: { sender: lender.sign(text) } });
  assert.equal(v.ok, true);
  assert.equal(v.complete, false);
  assert.equal(v.returner.missing, true);
  const none = await verifyTerms({ fields });
  assert.equal(none.complete, false);
});

test('edited terms are refused: any changed field breaks the signatures', async () => {
  const signatures = { sender: lender.sign(text), returner: borrower.sign(text) };
  for (const change of [{ lamports: '1000000000' }, { lamports: '2523237599' }, { basis: 'split' }, { kind: 'refund' }, { cluster: 'devnet' }, { originalSignature: ORIGINAL.replace('21a', '31a') }]) {
    const v = await verifyTerms({ fields: { ...fields, ...change }, signatures });
    assert.equal(v.ok, false, JSON.stringify(change));
    assert.equal(v.sender.code, 'sig_mismatch');
    assert.equal(v.returner.code, 'sig_mismatch');
  }
  // swapping the two wallets
  const swapped = await verifyTerms({ fields: { ...fields, from: borrower.address, to: lender.address }, signatures });
  assert.equal(swapped.ok, false);
});

test('edited text is refused before any signature is looked at', async () => {
  const edited = text.replace('2.523237598', '1.523237598');
  const v = await verifyTerms({ fields, text: edited, signatures: { sender: lender.sign(edited), returner: borrower.sign(edited) } });
  assert.equal(v.refusal.code, 'terms_edited');
  assert.equal(v.complete, false);
  const space = await verifyTerms({ fields, text: text + ' ', signatures: {} });
  assert.equal(space.refusal.code, 'terms_edited');
});

test('signatures by the wrong wallet, swapped, or over other text are refused', async () => {
  assert.equal((await verifyTerms({ fields, signatures: { sender: outsider.sign(text) } })).sender.code, 'sig_mismatch');
  const swapped = await verifyTerms({ fields, signatures: { sender: borrower.sign(text), returner: lender.sign(text) } });
  assert.equal(swapped.sender.code, 'sig_mismatch');
  assert.equal(swapped.returner.code, 'sig_mismatch');
  assert.equal((await verifySignature(text, lender.address, lender.sign('hello'))).code, 'sig_mismatch');
  assert.equal((await verifySignature(text, lender.address, 'abc')).code, 'sig_bad_format');
  assert.equal((await verifySignature(text, lender.address, '1'.repeat(87))).code, 'sig_bad_format'); // 87 bytes of zero, not 64
  assert.equal((await verifySignature(text, 'not-an-address', lender.sign(text))).code, 'key_invalid');
});

test('a flipped bit in a real signature is refused', async () => {
  const sig = decode58(lender.sign(text));
  sig[40] ^= 1;
  const v = await verifySignature(text, lender.address, encode58(sig));
  assert.equal(v.ok, false);
});

// The eight points of order 1, 2, 4 and 8 on the curve, in canonical encoding.
const SMALL = [
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000080',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
].map((h) => h.slice(0, 64));

test('small-order keys are refused, with the forged signature that plain verifiers accept', async () => {
  for (const h of SMALL) {
    const point = decodePoint(hex(h));
    assert.ok(point, `decodes ${h}`);
    assert.equal(isSmallOrder(point), true, h);
    const address = encode58(hex(h));
    // R = identity, S = 0 satisfies S·B = R + k·A for a small-order A in cofactor-style checks.
    const forged = encode58(Uint8Array.from([1, ...new Array(63).fill(0)]));
    const v = await verifySignature(text, address, forged);
    assert.equal(v.code, 'key_small_order', h);
    const whole = await verifyTerms({ fields: { ...fields, to: address }, signatures: { sender: lender.sign(termsText({ ...fields, to: address })), returner: forged } });
    assert.equal(whole.ok, false);
    assert.equal(whole.complete, false);
  }
});

test('normal keys are not small order; non-canonical encodings are not keys', () => {
  for (const w of [lender, borrower, outsider]) assert.equal(isSmallOrder(decodePoint(decode58(w.address))), false);
  assert.equal(decodePoint(hex('edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f')), null); // y = p
  assert.equal(decodePoint(hex('eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f')), null); // y = p + 1
  assert.equal(decodePoint(hex('0100000000000000000000000000000000000000000000000000000000000080')), null); // x = 0 with sign bit
  assert.equal(decodePoint(new Uint8Array(31)), null);
});

test('a signature with a small-order R or an S above the group order is refused', async () => {
  const sig = decode58(lender.sign(text));
  const weakR = Uint8Array.from([...hex(SMALL[4]), ...sig.slice(32)]);
  assert.equal((await verifySignature(text, lender.address, encode58(weakR))).code, 'sig_malformed');
  const bigS = Uint8Array.from([...sig.slice(0, 32), ...new Array(32).fill(255)]);
  assert.equal((await verifySignature(text, lender.address, encode58(bigS))).code, 'sig_malformed');
});

test('signature block lists the text and who signed', () => {
  const s = lender.sign(text);
  const block = signatureBlock(fields, { sender: s });
  assert.ok(block.includes(text));
  assert.ok(block.includes(s));
  assert.match(block, /borrower .*: not signed/);
});
