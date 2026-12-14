// Fair Return server: static files + read-only JSON endpoints. No dependencies.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';
import { createAdapters, config } from './adapters.js';
import { liveReceipt, sampleReceipt, refusalExample, checkReturn, findReturn, simulatedReturn, SIMULATED_RETURNS, recordedReceipt, recordedReturn, recordedReturns } from './receipt.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
};

const loadJson = async (p) => JSON.parse(await readFile(join(ROOT, p), 'utf8'));

export async function createHandler({ adapters = createAdapters(config()), now = () => Math.floor(Date.now() / 1000) } = {}) {
  const samples = await loadJson('fixtures/samples.json');
  // A real loan and returns recorded on a test network by scripts/record-return.mjs: devnet if recorded, else a local validator.
  const devnet = await loadJson('fixtures/devnet.json').catch(() => loadJson('fixtures/localnet.json')).catch(() => null);
  const refusals = await loadJson('fixtures/refusals.json');

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  async function api(url, res) {
    const currency = (url.searchParams.get('currency') || 'usd').toLowerCase();
    if (url.pathname === '/api/sample') return json(res, 200, await sampleReceipt(adapters, samples, { id: url.searchParams.get('id') || 'loan', currency, nowSec: now() }));
    if (url.pathname === '/api/refusals') {
      return json(res, 200, refusals.examples.map((e) => ({ id: e.id, label: e.label, signature: e.signature })));
    }
    if (url.pathname === '/api/refusal') {
      const ex = refusals.examples.find((e) => e.id === url.searchParams.get('id'));
      return ex ? json(res, 200, refusalExample({ ...ex, recordedAt: refusals.recordedAt })) : json(res, 404, { error: 'unknown example' });
    }
    if (url.pathname === '/api/receipt') {
      const signature = (url.searchParams.get('sig') || '').trim();
      return json(res, 200, await liveReceipt(adapters, { signature, currency, cluster: url.searchParams.get('cluster'), nowSec: now() }));
    }
    const q = (k) => (url.searchParams.get(k) || '').trim();
    if (url.pathname === '/api/return') return json(res, 200, await checkReturn(adapters, { original: q('orig'), returnSignature: q('ret'), lamports: q('lamports'), cluster: q('cluster') }));
    if (url.pathname === '/api/find-return') return json(res, 200, await findReturn(adapters, { original: q('orig'), lamports: q('lamports'), cluster: q('cluster') }));
    if (url.pathname === '/api/recorded') {
      if (!devnet) return json(res, 404, { error: 'no recording' });
      return json(res, 200, await recordedReceipt(adapters, devnet, { currency, nowSec: now() }));
    }
    if (url.pathname === '/api/recorded-returns') return json(res, 200, { cluster: devnet?.cluster || null, returns: recordedReturns(devnet) });
    if (url.pathname === '/api/recorded-return') {
      if (!devnet) return json(res, 404, { error: 'no recording' });
      return json(res, 200, recordedReturn(devnet, { which: q('which') || 'correct', lamports: q('lamports') }));
    }
    if (url.pathname === '/api/sample-returns') return json(res, 200, SIMULATED_RETURNS);
    if (url.pathname === '/api/sample-return') {
      return json(res, 200, simulatedReturn(samples, refusals, { id: q('id') || 'loan', which: q('which') || 'exact', lamports: q('lamports'), nowSec: now() }));
    }
    return json(res, 404, { error: 'not found' });
  }

  async function file(pathname, res) {
    let rel = pathname === '/' ? '/public/index.html' : pathname.startsWith('/lib/') ? pathname : `/public${pathname}`;
    rel = normalize(rel);
    if (rel.includes('..') || !(rel.startsWith('/public/') || rel.startsWith('/lib/'))) throw new Error('forbidden');
    const data = await readFile(join(ROOT, rel));
    res.writeHead(200, {
      'content-type': TYPES[extname(rel)] || 'application/octet-stream',
      'cache-control': rel.includes('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(data);
  }

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'read-only' });
      if (url.pathname.startsWith('/api/')) return await api(url, res);
      await file(url.pathname, res);
    } catch {
      if (!res.headersSent) json(res, 404, { error: 'not found' });
      else res.end();
    }
  };
}

export async function createApp(options) {
  return createServer(await createHandler(options));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173);
  const server = await createApp();
  server.listen(port, () => console.log(`Fair Return running at http://localhost:${port}`));
}
