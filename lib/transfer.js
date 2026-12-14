// Reads one Solana transaction (jsonParsed getTransaction result) and decides whether it is
// a single, unambiguous SOL transfer. Pure: no network, shared by server, tests and scripts.

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const MEMO_PROGRAMS = new Set([
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
]);

export const REFUSALS = {
  bad_signature: {
    title: 'That does not look like a Solana transaction signature',
    detail: 'A signature is 86 to 88 letters and digits. Wallets usually show it as "Transaction ID" or "Signature".',
    fix: 'Copy the full signature from your wallet history and paste it again.',
  },
  not_found: {
    title: 'No finalized transaction with that signature',
    detail: 'This network has no finalized record of it. It may be very recent, on the other network (mainnet or devnet), or mistyped.',
    fix: 'Wait a minute if the transfer is new, then try again. Otherwise check the signature and the network.',
  },
  failed: {
    title: 'This transfer failed, so no SOL moved',
    detail: 'The transaction is on the chain but ended in an error. No SOL changed hands, so there is nothing to give back.',
    fix: 'Look for the transfer that succeeded and use its signature instead.',
  },
  missing_timestamp: {
    title: 'The chain has no time for this transfer',
    detail: 'Without the time of the transfer we cannot look up the price at that moment, so we will not guess the original value.',
    fix: 'Try again later, or agree the original local-currency value from your own records.',
  },
  unmatched_asset: {
    title: 'This transfer was not made in SOL',
    detail: 'The transaction moved a token rather than SOL. Fair Return only compares plain SOL transfers.',
    fix: 'Use a transfer that was sent in SOL.',
  },
  ambiguous: {
    title: 'We cannot tell which amount was the one sent',
    detail: 'The transaction does more than send one SOL amount from one wallet to another, so no single amount can be called the loan or the payment.',
    fix: 'Use a transaction that contains exactly one SOL transfer.',
  },
};

const refuse = (code, extra) => ({ ok: false, code, ...REFUSALS[code], ...(extra ? { evidence: extra } : {}) });

const keyOf = (k) => (typeof k === 'string' ? k : k?.pubkey);

/**
 * @param {object|null} tx  result of getTransaction(sig, {encoding:'jsonParsed', commitment:'finalized'})
 * @param {string} signature
 */
export function classifyTransaction(tx, signature) {
  if (!tx) return refuse('not_found');
  const meta = tx.meta;
  const message = tx.transaction?.message;
  if (!meta || !message) return refuse('not_found');
  if (meta.err) return refuse('failed', { error: JSON.stringify(meta.err) });

  const top = message.instructions || [];
  const inner = (meta.innerInstructions || []).flatMap((i) => i.instructions || []);
  const all = [...top, ...inner];

  const solTransfers = all.filter(
    (ix) => ix.programId === SYSTEM_PROGRAM && (ix.parsed?.type === 'transfer' || ix.parsed?.type === 'transferWithSeed'),
  );
  const extras = all.filter(
    (ix) => !solTransfers.includes(ix) && ix.programId !== COMPUTE_BUDGET && !MEMO_PROGRAMS.has(ix.programId),
  );
  const movesToken = all.some((ix) => ix.program === 'spl-token' || ix.program === 'spl-token-2022')
    || (meta.preTokenBalances?.length || 0) + (meta.postTokenBalances?.length || 0) > 0;

  if (solTransfers.length === 0) {
    return movesToken ? refuse('unmatched_asset') : refuse('ambiguous', { solTransfers: 0, otherInstructions: extras.length });
  }
  if (solTransfers.length > 1 || extras.length > 0 || inner.length > 0) {
    return refuse('ambiguous', { solTransfers: solTransfers.length, otherInstructions: extras.length });
  }

  const info = solTransfers[0].parsed.info;
  const lamports = BigInt(info.lamports);
  const from = info.source;
  const to = info.destination;
  if (lamports <= 0n || !from || !to || from === to) return refuse('ambiguous', { solTransfers: 1, otherInstructions: 0 });

  // Independent check: the balance changes recorded by the validator must match the instruction.
  const keys = (message.accountKeys || []).map(keyOf);
  const fee = BigInt(meta.fee ?? 0);
  const delta = (addr) => {
    const i = keys.indexOf(addr);
    if (i < 0 || meta.preBalances?.[i] == null || meta.postBalances?.[i] == null) return null;
    return BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]);
  };
  const dTo = delta(to);
  const dFrom = delta(from);
  const feePayer = keys[0];
  const expectedFrom = -lamports - (feePayer === from ? fee : 0n);
  if (dTo !== lamports || dFrom !== expectedFrom) {
    return refuse('ambiguous', { reason: 'balance changes do not match the transfer instruction' });
  }

  if (tx.blockTime == null) return refuse('missing_timestamp');

  const memoIx = top.find((ix) => MEMO_PROGRAMS.has(ix.programId));
  const memo = typeof memoIx?.parsed === 'string' ? memoIx.parsed.slice(0, 200) : null;

  return {
    ok: true,
    transfer: {
      signature,
      slot: tx.slot,
      blockTime: tx.blockTime,
      from,
      to,
      lamports: lamports.toString(),
      feeLamports: fee.toString(),
      feePaidBySender: feePayer === from,
      memo,
    },
  };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;
export const isSignature = (s) => typeof s === 'string' && BASE58.test(s);
