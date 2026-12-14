// Finds wallets that announce themselves with the Wallet Standard and asks one to sign a text.
// Used only by the optional "both sign the terms" step. Nothing here builds or sends a transaction.
import { encode58 } from '/lib/base58.js';

const found = [];
const api = Object.freeze({ register(...wallets) { for (const w of wallets) if (!found.includes(w)) found.push(w); return () => {}; } });
try {
  window.addEventListener('wallet-standard:register-wallet', (e) => { try { e.detail(api); } catch {} });
  const ready = new Event('wallet-standard:app-ready');
  Object.defineProperty(ready, 'detail', { value: api });
  window.dispatchEvent(ready);
} catch {}

/** Wallets on this page that can sign a message. */
export const signingWallets = () => found.filter((w) => w?.features?.['solana:signMessage'] && w.features['standard:connect']);

/**
 * Ask a wallet to sign the text with whichever of its accounts is one of the allowed addresses.
 * @returns {Promise<{ok:true, address:string, signature:string}|{ok:false, code:string, seen?:string[]}>}
 */
export async function signWith(wallet, text, allowed) {
  if (!wallet?.features?.['solana:signMessage']) return { ok: false, code: 'no_sign_feature' };
  let accounts;
  try {
    accounts = (await wallet.features['standard:connect'].connect()).accounts || wallet.accounts || [];
  } catch {
    return { ok: false, code: 'sign_declined' };
  }
  const account = accounts.find((a) => allowed.includes(a.address));
  if (!account) return { ok: false, code: 'wallet_not_party', seen: accounts.map((a) => a.address) };
  try {
    const [out] = await wallet.features['solana:signMessage'].signMessage({ account, message: new TextEncoder().encode(text) });
    if (!out?.signature) return { ok: false, code: 'sign_declined' };
    return { ok: true, address: account.address, signature: encode58(Uint8Array.from(out.signature)) };
  } catch {
    return { ok: false, code: 'sign_declined' };
  }
}
