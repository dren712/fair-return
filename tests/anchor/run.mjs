import assert from 'node:assert/strict';
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL,
  sendAndConfirmTransaction, SystemProgram, Transaction,
} from '@solana/web3.js';
import { accept, PROGRAM_ID, record, settle } from './instructions.mjs';
import { readDevnetAgreement } from '../../lib/onchain-agreement.js';
import { classifyTransaction } from '../../lib/transfer.js';

const rpc = process.env.ANCHOR_PROVIDER_URL || 'http://127.0.0.1:8899';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(rpc).hostname)) {
  throw new Error('Agreement tests must only run against a local validator');
}
const connection = new Connection(rpc, 'finalized');
assert.equal((await connection.getAccountInfo(PROGRAM_ID))?.executable, true, 'build and load the SBF program first');
const funder = Keypair.generate();
const lender = Keypair.generate();
const borrower = Keypair.generate();
const stranger = Keypair.generate();
const airdrop = await connection.requestAirdrop(funder.publicKey, 5 * LAMPORTS_PER_SOL);
const block = await connection.getLatestBlockhash();
assert.equal((await connection.confirmTransaction({ signature: airdrop, ...block }, 'finalized')).value.err, null);

let nonce = 0;
const send = (instructions, ...signers) => sendAndConfirmTransaction(
  connection,
  new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 + nonce++ }), ...instructions),
  [funder, ...signers],
  { commitment: 'finalized' },
);
const transfer = (from, to, lamports) => SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to.publicKey, lamports });
await send([transfer(funder, lender, LAMPORTS_PER_SOL), transfer(funder, stranger, LAMPORTS_PER_SOL)]);
const original = await send([transfer(lender, borrower, 200_000_000)], lender);
const txResponse = await fetch(rpc, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'getTransaction',
    params: [original, { encoding: 'jsonParsed', commitment: 'finalized' }],
  }),
});
const verdict = classifyTransaction((await txResponse.json()).result, original);
assert(verdict.ok, `the app verifies the original transfer: ${JSON.stringify(verdict)}`);
const receipt = verdict.transfer;
const terms = { principal: 200_000_000, basis: 2, agreed: 150_000_000, originalUsdE8: 10_000_000_000n, agreedUsdE8: 20_000_000_000n };
const proposal = record(lender.publicKey, borrower.publicKey, original, terms);
const read = (input = receipt) => readDevnetAgreement(input, (_url, options) => fetch(rpc, options));
assert.equal(await read(), null);
const recorded = await send([proposal.instruction], lender);
assert.deepEqual(await read(), { pubkey: proposal.agreement.toBase58(), status: 'Proposed', basis: 'Halfway', lamports: '150000000' });
const account = (await connection.getAccountInfo(proposal.agreement)).data;
assert.equal(account.readBigUInt64LE(153), terms.originalUsdE8);
assert.equal(account.readBigUInt64LE(161), terms.agreedUsdE8);
assert(account.readBigInt64LE(169) > 0n);
await assert.rejects(read({ ...receipt, lamports: '200000001' }), /do not match the transfer/);
assert.equal(await read({ ...receipt, to: stranger.publicKey.toBase58() }), null);
await assert.rejects(send([proposal.instruction], lender), /already in use/);
console.log('PASS: lender records one agreement per transfer; receipt reads and checks it');

const pay = settle(borrower.publicKey, lender.publicKey, proposal.agreement);
await assert.rejects(send([pay], borrower), /NotAccepted/);
await assert.rejects(send([accept(stranger.publicKey, proposal.agreement)], stranger), /WrongBorrower/);
const accepted = await send([accept(borrower.publicKey, proposal.agreement)], borrower);
assert.equal((await read()).status, 'Accepted');
await assert.rejects(send([accept(borrower.publicKey, proposal.agreement)], borrower), /NotProposed/);
await assert.rejects(send([settle(stranger.publicKey, lender.publicKey, proposal.agreement)], stranger), /WrongBorrower/);
await assert.rejects(send([settle(borrower.publicKey, stranger.publicKey, proposal.agreement)], borrower), /WrongLender/);
console.log('PASS: settlement requires acceptance and the recorded borrower and lender');

const beforeL = await connection.getBalance(lender.publicKey);
const beforeB = await connection.getBalance(borrower.publicKey);
const settled = await send([pay], borrower);
assert.equal((await read()).status, 'Settled');
const paid = (await connection.getAccountInfo(proposal.agreement)).data;
assert(paid.readBigInt64LE(177) >= paid.readBigInt64LE(169));
assert(paid.readBigInt64LE(185) >= paid.readBigInt64LE(177));
assert.equal(await connection.getBalance(lender.publicKey), beforeL + terms.agreed);
assert.equal(await connection.getBalance(borrower.publicKey), beforeB - terms.agreed);
await assert.rejects(send([pay], borrower), /NotAccepted/);
assert.equal(await connection.getBalance(lender.publicKey), beforeL + terms.agreed);
console.log('PASS: settle pays exactly once and persists Settled');

const secondOriginal = await send([transfer(lender, borrower, terms.principal)], lender);
const bad = record(lender.publicKey, borrower.publicKey, secondOriginal, { ...terms, basis: 0 });
await assert.rejects(send([bad.instruction], lender), /SameSolMismatch/);
assert.equal(await connection.getAccountInfo(bad.agreement), null);
const expensive = record(lender.publicKey, borrower.publicKey, secondOriginal, { ...terms, agreed: LAMPORTS_PER_SOL });
await send([expensive.instruction], lender);
await send([accept(borrower.publicKey, expensive.agreement)], borrower);
await assert.rejects(send([settle(borrower.publicKey, lender.publicKey, expensive.agreement)], borrower), /insufficient lamports/);
assert.equal((await read({ ...receipt, signature: secondOriginal })).status, 'Accepted');
console.log('PASS: invalid same-SOL quote is refused; an unfunded settlement leaves Accepted');
console.log(JSON.stringify({ original, agreement: proposal.agreement.toBase58(), recorded, accepted, settled }));
