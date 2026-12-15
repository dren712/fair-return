import { createHash } from 'node:crypto';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { decode58 } from '../../lib/base58.js';

export const PROGRAM_ID = new PublicKey('6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu');

const discriminator = (name) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const address = (pubkey, isWritable = false) => ({ pubkey, isWritable, isSigner: false });
const signer = (pubkey, isWritable = false) => ({ pubkey, isWritable, isSigner: true });
const u64 = (value) => {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
};
const ix = (name, keys, fields = []) => new TransactionInstruction({
  programId: PROGRAM_ID, keys, data: Buffer.concat([discriminator(name), ...fields]),
});
const system = address(SystemProgram.programId);

export function record(lender, borrower, originalSignature, { principal, basis, agreed, originalUsdE8, agreedUsdE8 }) {
  const sig = Buffer.from(decode58(originalSignature));
  const [agreement] = PublicKey.findProgramAddressSync(
    [Buffer.from('agreement'), lender.toBuffer(), borrower.toBuffer(), sig.subarray(0, 32), sig.subarray(32)],
    PROGRAM_ID,
  );
  const instruction = ix('record_agreement', [signer(lender, true), address(borrower), address(agreement, true), system], [
    sig, u64(principal), Buffer.from([basis]), u64(agreed), u64(originalUsdE8), u64(agreedUsdE8),
  ]);
  return { agreement, instruction };
}

export const accept = (borrower, agreement) => ix('accept_agreement', [signer(borrower), address(agreement, true)]);
export const settle = (borrower, lender, agreement) => ix('settle', [signer(borrower, true), address(lender, true), address(agreement, true), system]);
