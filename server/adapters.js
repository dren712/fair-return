// Network adapters: Solana JSON-RPC and CoinGecko. Keys stay on the server.
const TIMEOUT_MS = 12_000;
const NOT_FOUND = new Error('not found');

export function config(env = process.env) {
  const key = (env.COINGECKO_API_KEY || '').trim();
  const plan = (env.COINGECKO_API_PLAN || 'demo').trim().toLowerCase() === 'pro' ? 'pro' : 'demo';
  return {
    rpcUrl: (env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com').trim(),
    devnetRpcUrl: (env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com').trim(),
    cgBase: key && plan === 'pro' ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3',
    cgHeaders: key ? { [plan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: key } : {},
    hasKey: Boolean(key),
    paidHistory: Boolean(key) && plan === 'pro',
  };
}

async function fetchJson(url, init = {}, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function createAdapters(cfg = config(), fetchImpl = fetch) {
  const cache = new Map();
  const cached = async (key, ttlMs, load) => {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = await load();
    cache.set(key, { at: Date.now(), value });
    return value;
  };

  const rpcUrl = (cluster) => (cluster === 'devnet' ? cfg.devnetRpcUrl : cfg.rpcUrl);

  return {
    cfg,
    /** Finalized transaction or null, from mainnet unless cluster is 'devnet'. */
    getTransaction(signature, cluster = 'mainnet') {
      return cached(`tx:${cluster}:${signature}`, 5 * 60_000, async () => {
        const body = {
          jsonrpc: '2.0',
          id: 1,
          method: 'getTransaction',
          params: [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }],
        };
        const j = await fetchJson(rpcUrl(cluster), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, fetchImpl);
        if (j.error) throw new Error(`rpc ${j.error.code}`);
        if (j.result == null) throw NOT_FOUND; // not cached: it may finalize in a moment
        return j.result;
      }).catch((e) => {
        if (e === NOT_FOUND) return null;
        throw e;
      });
    },
    /** Latest signatures touching an address, newest first, with their memo text. Not cached: a return may have just landed. */
    async getSignaturesForAddress(address, limit = 50, cluster = 'mainnet') {
      const body = { jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [address, { limit, commitment: 'finalized' }] };
      const j = await fetchJson(rpcUrl(cluster), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, fetchImpl);
      if (j.error) throw new Error(`rpc ${j.error.code}`);
      return j.result || [];
    },
    /** CoinGecko SOL prices around a moment: [[ms, price], ...] */
    getHistoricPrices(currency, timeSec) {
      const hour = Math.floor(timeSec / 3600);
      return cached(`hist:${currency}:${hour}`, 24 * 3600_000, async () => {
        const url = `${cfg.cgBase}/coins/solana/market_chart/range?vs_currency=${currency}&from=${timeSec - 7200}&to=${timeSec + 7200}`;
        const j = await fetchJson(url, { headers: cfg.cgHeaders }, fetchImpl);
        return j.prices || [];
      });
    },
    /** CoinGecko current SOL price: {price, updatedAt} per currency, plus when we fetched it. */
    getCurrentPrices() {
      return cached('now', 60_000, async () => {
        const url = `${cfg.cgBase}/simple/price?ids=solana&vs_currencies=usd,eur,gbp,inr&include_last_updated_at=true`;
        const j = await fetchJson(url, { headers: cfg.cgHeaders }, fetchImpl);
        const s = j.solana;
        if (!s) throw new Error('no solana price');
        return { usd: s.usd, eur: s.eur, gbp: s.gbp, inr: s.inr, updatedAt: s.last_updated_at, fetchedAt: Math.floor(Date.now() / 1000) };
      });
    },
  };
}
