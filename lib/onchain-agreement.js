import { decode58, encode58 } from './base58.js';

const PROGRAM = '6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu';
const DEVNET_RPC = 'https://api.devnet.solana.com';
const SIZE = 195;
const BASES = ['Same SOL', 'Same USD value', 'Halfway'];
const STATUSES = ['Proposed', 'Accepted', 'Settled'];

async function discriminator() {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('account:Agreement'));
  return new Uint8Array(digest, 0, 8);
}

export async function readDevnetAgreement(transfer, fetchRpc = fetch) {
  const disc = await discriminator();
  const fields = [[8, transfer.from, 32], [40, transfer.to, 32], [72, transfer.signature, 64]];
  if (fields.some(([, value, length]) => decode58(value)?.length !== length)) {
    throw new Error('Invalid transfer identifiers');
  }
  const filters = [
    { dataSize: SIZE },
    ...fields.map(([offset, bytes]) => ({ memcmp: { offset, bytes } })),
  ];
  const response = await fetchRpc(DEVNET_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getProgramAccounts',
      params: [PROGRAM, { commitment: 'finalized', encoding: 'base64', filters }],
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Devnet agreement lookup failed');
  const { result } = await response.json();
  if (!Array.isArray(result) || result.length > 1) throw new Error('Unexpected Devnet account response');
  if (!result.length) return null;

  const { pubkey, account } = result[0];
  if (decode58(pubkey)?.length !== 32 || account?.owner !== PROGRAM || account.executable || account.data?.[1] !== 'base64') {
    throw new Error('Invalid agreement account');
  }
  const bytes = Uint8Array.from(atob(account.data[0]), (c) => c.charCodeAt(0));
  if (bytes.length !== SIZE || !disc.every((value, i) => bytes[i] === value)
    || fields.some(([offset, value, length]) => encode58(bytes.subarray(offset, offset + length)) !== value)) {
    throw new Error('Invalid agreement account data');
  }
  const data = new DataView(bytes.buffer);
  const basis = BASES[bytes[144]];
  const status = STATUSES[bytes[193]];
  if (!basis || !status || data.getBigUint64(136, true) !== BigInt(transfer.lamports)) {
    throw new Error('Agreement terms do not match the transfer');
  }
  return { pubkey, basis, status, lamports: data.getBigUint64(145, true).toString() };
}
