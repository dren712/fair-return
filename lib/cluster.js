// The two Solana networks Fair Return can read. Pure.
export const CLUSTERS = {
  mainnet: { label: 'Solana mainnet', short: 'Mainnet', explorer: '' },
  devnet: { label: 'Solana devnet', short: 'Devnet', explorer: '?cluster=devnet', note: 'Devnet is a test network. Its SOL is free and has no value.' },
  // Only for a recording made by scripts/record-return.mjs. It cannot be looked up live and has no public explorer.
  local: { label: 'Local Solana test validator', short: 'Local validator', explorer: null, note: 'A Solana test validator run on one computer. Its SOL is free and has no value, and nobody else can see its transactions.' },
};
export const clusterOf = (c) => (c === 'devnet' || c === 'local' ? c : 'mainnet');
/** @returns {string|null} null where there is no public explorer */
export function explorerUrl(signature, cluster = 'mainnet') {
  const q = CLUSTERS[clusterOf(cluster)].explorer;
  return q == null ? null : `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${q}`;
}

export function accountExplorerUrl(address, cluster = 'mainnet') {
  const q = CLUSTERS[clusterOf(cluster)].explorer;
  return q == null ? null : `https://explorer.solana.com/address/${encodeURIComponent(address)}${q}`;
}
