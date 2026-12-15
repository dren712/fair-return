import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction,
} from '@solana/web3.js';
import { accept, PROGRAM_ID, record, settle } from './instructions.mjs';
import { readDevnetAgreement } from '../../lib/onchain-agreement.js';
import { scalePrice } from '../../lib/refund.js';
import { liveReceipt } from '../../server/receipt.js';
import { createAdapters, config } from '../../server/adapters.js';

const mode = process.argv[2];
if (mode !== 'fork' && mode !== 'devnet') throw new Error('Use: node demo.mjs fork|devnet');
const fork = mode === 'fork';
const rpc = fork ? 'http://127.0.0.1:8899' : process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const connection = new Connection(rpc, 'finalized');
const loadKeypair = async (path) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(path, 'utf8'))));
const borrower = fork ? Keypair.generate() : await loadKeypair(process.env.DEVNET_BORROWER_KEYPAIR);
const lender = fork ? Keypair.generate() : await loadKeypair(process.env.DEVNET_DEPLOYER_KEYPAIR);
const payer = fork ? Keypair.generate() : lender;
const keysFor = (signer) => signer === payer ? [payer] : [payer, signer];
const send = (ix, signer) => sendAndConfirmTransaction(
  connection, new Transaction().add(ix), keysFor(signer), { commitment: 'finalized' },
);
const transfer = (to, lamports) => send(SystemProgram.transfer({
  fromPubkey: payer.publicKey, toPubkey: to.publicKey, lamports: Number(lamports),
}), payer);

try {
  if (!fork) assert.equal(await connection.getGenesisHash(), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', 'Not a Devnet RPC');
  assert.equal((await connection.getAccountInfo(PROGRAM_ID))?.executable, true, 'Agreement program is not loaded');
  let signature, principal, basis, agreed, originalUsdE8, agreedUsdE8;
  if (fork) {
    const ref = JSON.parse(await readFile(new URL('./mainnet-reference.json', import.meta.url), 'utf8'));
    const wallets = [ref.from, ref.to].map((address) => new PublicKey(address));
    const cloned = await connection.getMultipleAccountsInfo(wallets);
    cloned.forEach((account) => assert(account?.owner.equals(SystemProgram.programId) && !account.executable, 'Missing cloned system wallet'));
    console.log(JSON.stringify({ reference: ref.signature, clonedWallets: wallets.map((key, i) => ({
      publicKey: key.toBase58(), lamports: cloned[i].lamports,
    })) }));
    const airdrop = await connection.requestAirdrop(payer.publicKey, 4_000_000_000);
    const blockhash = await connection.getLatestBlockhash();
    assert.equal((await connection.confirmTransaction({ signature: airdrop, ...blockhash }, 'finalized')).value.err, null);
    await transfer(lender, 10_000_000);
    await transfer(borrower, 2_000_000_000);
    ({ signature, principalLamports: principal, agreedLamports: agreed, originalUsdE8, agreedUsdE8 } = ref);
    basis = 2;
  } else {
    principal = agreed = '30000000';
    basis = 0;
    signature = await transfer(borrower, principal);
    console.log(JSON.stringify({ original: signature, lender: lender.publicKey.toBase58(), borrower: borrower.publicKey.toBase58() }));
    const receipt = await liveReceipt(createAdapters({ ...config(), devnetRpcUrl: rpc }), { signature, cluster: 'devnet' });
    assert(!receipt.refusal && !receipt.current.refusal, (receipt.refusal || receipt.current?.refusal)?.code);
    originalUsdE8 = scalePrice(receipt.original.price);
    agreedUsdE8 = scalePrice(receipt.current.price);
  }
  const proposal = record(lender.publicKey, borrower.publicKey, signature, { principal, basis, agreed, originalUsdE8, agreedUsdE8 });
  const recorded = await send(proposal.instruction, lender);
  console.log(JSON.stringify({ agreement: proposal.agreement.toBase58(), recorded }));
  const accepted = await send(accept(borrower.publicKey, proposal.agreement), borrower);
  console.log(JSON.stringify({ accepted }));
  const before = await connection.getBalance(borrower.publicKey);
  const settled = await send(settle(borrower.publicKey, lender.publicKey, proposal.agreement), borrower);
  assert.equal(await connection.getBalance(borrower.publicKey), before - Number(agreed));
  const account = await readDevnetAgreement({
    signature, from: lender.publicKey.toBase58(), to: borrower.publicKey.toBase58(), lamports: principal,
  }, (_url, options) => fetch(rpc, options));
  assert.deepEqual(account, { pubkey: proposal.agreement.toBase58(), status: 'Settled', basis: fork ? 'Halfway' : 'Same SOL', lamports: agreed });
  console.log(JSON.stringify({ mode, original: signature, lender: lender.publicKey.toBase58(), borrower: borrower.publicKey.toBase58(),
    agreement: proposal.agreement.toBase58(), recorded, accepted, settled, status: account.status, repaidLamports: agreed }));
} catch (e) {
  console.error('Agreement demo failed:', e.message.replaceAll(rpc, '[RPC]').replace(/api-key=[^&\s)]+/g, 'api-key=[REDACTED]'));
  process.exitCode = 1;
}

await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => stream.write('', resolve))));
process.exit(process.exitCode ?? 0);
