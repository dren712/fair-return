// Records a real loan and three real returns (correct, partial, wrong recipient) with throwaway
// keypairs and free test SOL, then saves the finalized transactions as a fixture. No real funds, never mainnet.
//   node scripts/record-return.mjs            devnet  -> fixtures/devnet.json
//   node scripts/record-return.mjs local      a solana-test-validator on 127.0.0.1:8899 -> fixtures/localnet.json
// Devnet closed its RPC faucet in 2026: fund the printed lender address at https://faucet.solana.com
// (0.5 SOL is enough) and run the script again. Keys are kept outside the repo, in the OS temp dir.
import { generateKeyPairSync, createPrivateKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode58, decode58 } from '../lib/base58.js';
import { memoFor } from '../lib/request.js';
import { CLUSTERS } from '../lib/cluster.js';
import { createAdapters, config } from '../server/adapters.js';

const CLUSTER = process.argv[2] === 'local' ? 'local' : 'devnet';
const RPC = CLUSTER === 'local' ? (process.env.SOLANA_LOCAL_RPC_URL || 'http://127.0.0.1:8899') : (process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com');
const KEYS = process.env.FAIR_RETURN_TEST_KEYS || join(tmpdir(), `fair-return-${CLUSTER}-keys.json`);
const OUT = new URL(`../fixtures/${CLUSTER === 'local' ? 'localnet' : 'devnet'}.json`, import.meta.url);
const SYSTEM = '11111111111111111111111111111111';
const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const SOL = 1_000_000_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function rpc(method, params = []) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json().catch(() => ({ error: { code: res.status, message: `http ${res.status}` } }));
  if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { code: j.error.code });
  return j.result;
}

// ---- keys ----
const b64u = (b) => Buffer.from(b).toString('base64url');
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const jwk = privateKey.export({ format: 'jwk' });
  return { d: jwk.d, x: publicKey.export({ format: 'jwk' }).x };
}
const address = (k) => encode58(Buffer.from(k.x, 'base64url'));
const signer = (k) => createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: k.d, x: k.x }, format: 'jwk' });

// ---- a legacy transaction: one SOL transfer, optionally one memo ----
const shortvec = (n) => { const out = []; for (;;) { const b = n & 0x7f; n >>= 7; if (n) out.push(b | 0x80); else { out.push(b); return out; } } };
function buildTransfer({ from, to, lamports, memo, blockhash }) {
  const keys = [address(from), to, SYSTEM, ...(memo ? [MEMO] : [])];
  const data = Buffer.alloc(12);
  data.writeUInt32LE(2, 0); // SystemInstruction::Transfer
  data.writeBigUInt64LE(BigInt(lamports), 4);
  const ixs = [[2, [0, 1], data]];
  if (memo) ixs.push([3, [], Buffer.from(memo, 'utf8')]);
  const message = Buffer.concat([
    Buffer.from([1, 0, keys.length - 2]), // 1 signer, 0 read-only signers, programs read-only
    Buffer.from(shortvec(keys.length)), ...keys.map((k) => Buffer.from(decode58(k))),
    Buffer.from(decode58(blockhash)),
    Buffer.from(shortvec(ixs.length)),
    ...ixs.flatMap(([prog, accounts, d]) => [Buffer.from([prog, ...shortvec(accounts.length), ...accounts, ...shortvec(d.length)]), d]),
  ]);
  const signature = sign(null, message, signer(from));
  return { wire: Buffer.concat([Buffer.from([1]), signature, message]).toString('base64'), signature: encode58(signature) };
}

async function send(label, { from, to, lamports, memo }) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const { blockhash } = (await rpc('getLatestBlockhash', [{ commitment: 'finalized' }])).value;
    const tx = buildTransfer({ from, to, lamports, memo, blockhash });
    await rpc('sendTransaction', [tx.wire, { encoding: 'base64', preflightCommitment: 'finalized' }]);
    log(label, 'sent', tx.signature);
    for (let i = 0; i < 60; i++) {
      await sleep(2500);
      const st = (await rpc('getSignatureStatuses', [[tx.signature]])).value[0];
      if (st?.err) throw new Error(`${label} failed on chain: ${JSON.stringify(st.err)}`);
      if (st?.confirmationStatus === 'finalized') { log(label, 'finalized'); return tx.signature; }
    }
    log(label, 'not finalized in time, sending again');
  }
  throw new Error(`${label}: could not finalize`);
}

async function airdrop(addr, wantLamports) {
  const have = () => rpc('getBalance', [addr, { commitment: 'finalized' }]).then((r) => r.value);
  let tries = 0;
  for (const amount of [1, 0.5, 1, 0.5, 0.2]) {
    if ((await have()) >= wantLamports) return tries;
    tries++;
    try {
      const sig = await rpc('requestAirdrop', [addr, amount * SOL]);
      log(`airdrop ${amount} SOL requested (try ${tries})`, sig);
      for (let i = 0; i < 30 && (await have()) < wantLamports; i++) await sleep(2500);
    } catch (e) {
      log(`airdrop try ${tries} refused: ${e.message.slice(0, 120)}`);
      if (e.code === 410 && tries >= 3) break; // the faucet is closed, not busy: waiting will not help
      await sleep(15000 * Math.min(tries, 4));
    }
  }
  if ((await have()) >= wantLamports) return tries;
  throw new Error(`the ${CLUSTER} faucet refused ${tries} airdrop requests. Send 0.5 test SOL to ${addr} from https://faucet.solana.com and run this again.`);
}

const fetchTx = async (sig) => {
  for (let i = 0; i < 10; i++) {
    const tx = await rpc('getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
    if (tx) return tx;
    await sleep(2000);
  }
  throw new Error(`cannot read ${sig}`);
};

// ---- run ----
let state;
try { state = JSON.parse(await readFile(KEYS, 'utf8')); } catch { state = { keys: { lender: newKey(), borrower: newKey(), stranger: newKey() }, sigs: {} }; }
const save = () => writeFile(KEYS, JSON.stringify(state), { mode: 0o600 });
await save();
const { lender, borrower, stranger } = state.keys;
log('lender', address(lender), 'borrower', address(borrower), 'stranger', address(stranger));

const step = async (name, fn) => { if (!state.sigs[name]) { state.sigs[name] = await fn(); await save(); } return state.sigs[name]; };
const LOAN = 0.1 * SOL;
const AGREED = String(LOAN); // same coins

if (!state.sigs.loan) state.airdropTries = await airdrop(address(lender), 0.52 * SOL);
await save();
// The borrower's own money, so they can pay back: an unrelated top-up, not part of the agreement.
await step('topUp', () => send('top-up', { from: lender, to: address(borrower), lamports: 0.3 * SOL }));
const loan = await step('loan', () => send('loan', { from: lender, to: address(borrower), lamports: LOAN }));
const memo = memoFor(loan);
await step('partial', () => send('partial return', { from: borrower, to: address(lender), lamports: 0.04 * SOL, memo }));
await step('wrongRecipient', () => send('wrong-recipient return', { from: borrower, to: address(stranger), lamports: LOAN, memo }));
await step('correct', () => send('correct return', { from: borrower, to: address(lender), lamports: LOAN, memo }));

const fixture = {
  label: `${CLUSTERS[CLUSTER].label.toUpperCase()}. Test SOL with no value, between throwaway keypairs made by scripts/record-return.mjs. Not mainnet, not real funds.`,
  cluster: CLUSTER,
  recordedAt: Math.floor(Date.now() / 1000),
  airdropTries: state.airdropTries ?? null,
  lender: address(lender),
  borrower: address(borrower),
  stranger: address(stranger),
  agreedLamports: AGREED,
  basis: 'sameSol',
  memo,
  original: { signature: loan, transaction: await fetchTx(loan) },
  returns: {},
};
for (const [id, expect] of [['correct', 'matched'], ['partial', 'return_partial'], ['wrongRecipient', 'return_wrong_recipient']]) {
  fixture.returns[id] = { signature: state.sigs[id], expect, transaction: await fetchTx(state.sigs[id]) };
}
// The prices of real SOL around the loan, so the recorded example can show the three bases offline.
const cg = createAdapters(config());
const again = async (fn) => { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 6) throw e; await sleep(20000); } } };
const blockTime = fixture.original.transaction.blockTime;
fixture.historicPrices = {};
for (const c of ['usd', 'eur', 'gbp', 'inr']) { fixture.historicPrices[c] = await again(() => cg.getHistoricPrices(c, blockTime)); await sleep(6000); }
const nowP = await again(() => cg.getCurrentPrices());
fixture.recordedCurrent = { usd: nowP.usd, eur: nowP.eur, gbp: nowP.gbp, inr: nowP.inr, updatedAt: nowP.updatedAt };
await writeFile(OUT, JSON.stringify(fixture, null, 1));
log('saved', OUT.pathname);
