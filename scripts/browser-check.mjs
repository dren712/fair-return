// Optional browser check: drives the real pages in Chromium and re-takes the screenshots in docs/screenshots/.
// The app itself needs no install. For this script only:
//   npm install                      (dev dependencies: playwright, jsqr, pngjs)
//   npx playwright install chromium  (once)
//   npm run test:browser             (add a word to run only the scenarios whose name contains it)
// It starts its own servers on free ports. It needs the network: the "own transfer" scenarios read Solana and CoinGecko.
// To use a Chrome that is already running with remote debugging: FAIR_RETURN_CDP=http://localhost:9222 npm run test:browser
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import { createApp } from '../server/index.js';
import { encode58 } from '../lib/base58.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const out = process.env.FAIR_RETURN_SCREENSHOT_DIR || `${ROOT}docs/screenshots`;
const scratch = `${ROOT}.browser-check`;
await mkdir(out, { recursive: true });
await mkdir(scratch, { recursive: true });
const SIG = '21aZQnBSKHqX7sSEfN8PupPJnBAJDpsDG4yBgKzAKCaqzYjWmYZpMs2D8MbGnipoD8okwiGCcFdmfUfU8NSYVRqU';

// Three servers: the real one, one whose current price is an hour old, and one with no current price.
const fx = JSON.parse(await readFile(`${ROOT}fixtures/samples.json`, 'utf8'));
const nowSec = () => Math.floor(Date.now() / 1000);
const fake = (mode) => ({
  cfg: { paidHistory: false },
  getTransaction: async () => fx.samples.loan.transaction,
  getSignaturesForAddress: async () => [],
  getHistoricPrices: async (c) => fx.samples.loan.historicPrices[c],
  getCurrentPrices: async () => { if (mode === 'offline') throw new Error('offline'); return { usd: 57.45, eur: 50, gbp: 43, inr: 5000, updatedAt: nowSec() - 3600, fetchedAt: nowSec() }; },
});
const servers = [];
const serve = async (opts) => {
  const app = await createApp(opts);
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  servers.push(app);
  return `http://127.0.0.1:${app.address().port}`;
};
const BASE = await serve();
const STALE = await serve({ adapters: fake('stale') });
const OFFLINE = await serve({ adapters: fake('offline') });
const recorded = await (await fetch(`${BASE}/api/recorded-returns`)).json();

const b = process.env.FAIR_RETURN_CDP ? await chromium.connectOverCDP(process.env.FAIR_RETURN_CDP) : await chromium.launch();
const results = [];
const ONLY = process.argv[2];
const run = async (name, { w = 1280, h = 800, theme = 'light', url = BASE + '/', act, save = true, reduced = false, full = true }) => {
  if (ONLY && !name.includes(ONLY)) return;
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference', acceptDownloads: true });
  const p = await ctx.newPage(); p.setDefaultTimeout(12000);
  const errs = []; p.on('console', m => m.type() === 'error' && errs.push(m.text())); p.on('pageerror', e => errs.push(String(e)));
  let ok = true, note = '';
  try {
    await p.goto(url); await p.waitForSelector('#refusal-list button');
    await p.waitForFunction(() => !document.querySelector('#slip .loading') && document.querySelector('#slip').children.length);
    if (act) note = (await act(p)) || '';
    await p.waitForTimeout(350);
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(ov, 0, 'horizontal overflow');
    assert.deepEqual(errs, []);
  } catch (e) { ok = false; note = String(e.message).slice(0, 400); }
  await p.screenshot({ path: `${save ? out : scratch}/${name}.png`, fullPage: full });
  results.push([ok ? 'PASS' : 'FAIL', name, note]);
  await ctx.close();
};
const settle = (p) => p.waitForFunction(() => !document.querySelector('#slip .loading') && document.querySelector('#slip').children.length);
const txt = (p, s = '#slip') => p.locator(s).innerText();


const REFUND_SIG = '2PEhaUCdbUKHLsFJYPWUCVZA6aB4rQ414hQgzkoYhPj2d28CpHnVuu12gXPcWrNnXXmFnaJTbbquowuMt9iPzvKP';
const pick = async (p, basis) => { await p.locator(`input[name="choice"][value="${basis}"]`).check({ force: true }); await p.waitForSelector('#lock'); };
const agree = async (p, basis) => { await pick(p, basis); await p.click('#lock'); await p.waitForSelector('#agd-h'); };
const sim = async (p, which, re) => { await p.click(`[data-sim="${which}"]`); await p.waitForFunction((r) => new RegExp(r, 'i').test(document.querySelector('#ret-result').innerText) && !document.querySelector('#ret-result .pulse'), re); return txt(p, '#ret-result'); };

await run('01-loan-desktop', { act: async (p) => {
  const t = await txt(p); for (const w of [/Same coins/, /Same value/, /Split the difference/, /Sample/, /1\.00 SOL/, /hourly/]) assert.match(t, w);
  assert.equal(await p.locator('.option').count(), 3);
  const sender = p.locator('.evidence [data-copy-address]').first();
  const address = await sender.getAttribute('data-copy-address');
  assert.match(address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(await sender.locator('..').locator('a').getAttribute('href'), 'https://explorer.solana.com/address/' + address);
  assert.ok(await p.locator('.agree .primary').isDisabled(), 'agree gated until a choice');
  assert.equal(await p.locator('.qr').count(), 0);
}});
await run('02-loan-agreed-returned', { act: async (p) => {
  await agree(p, 'sameValue');
  assert.equal(await p.locator('.qr').count(), 0, 'no payable QR for strangers wallets');
  assert.equal(await p.locator('a[href^="solana:"]').count(), 0);
  await p.locator('.terms summary').click();
  const a = await txt(p, '#agreement-text'); assert.ok(a.includes(SIG)); assert.match(a, /CoinGecko/); const agreedAmt = (await txt(p, '#agd-h')).match(/[\d.]+ SOL/)[0]; assert.ok(a.includes('Amount to return: ' + agreedAmt));
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#download')]);
  await p.locator('.terms summary').click();
  const short = await sim(p, 'short', 'Still owed'); assert.match(short, /Not matched/i); assert.match(short, /Still owed: \d+\.\d+ SOL/);
  assert.match(await sim(p, 'nomemo', 'does not cite'), /Not matched/i);
  assert.match(await sim(p, 'token', 'not made in SOL'), /Recorded/i);
  const ok = await sim(p, 'exact', 'Returned as agreed'); assert.match(ok, /Simulation/i); assert.doesNotMatch(ok, /Explorer/);
  return 'download: ' + dl.suggestedFilename();
}});
await run('03-loan-partial-return-refused', { act: async (p) => { await agree(p, 'split'); await sim(p, 'short', 'Still owed'); }});
await run('04-refund-example', { act: async (p) => {
  await p.locator('#other-examples summary').click();
  await p.locator('[data-view="refund"]').click(); await p.waitForFunction(() => /buyer|seller/.test(document.querySelector('#slip').innerText));
  const t = await txt(p); assert.match(t, /0\.352831 SOL/); assert.doesNotMatch(t, /lender|borrower/);
}});
await run('x-deposit-example', { save: false, act: async (p) => {
  await p.locator('#other-examples summary').click();
  await p.locator('[data-view="deposit"]').click(); await p.waitForFunction(() => /holder/.test(document.querySelector('#slip').innerText));
  const t = await txt(p); assert.match(t, /1\.10 SOL/); assert.match(new URL(p.url()).search, /example=deposit/);
}});
await run('05-refused-failed', { act: async (p) => {
  await p.locator('[data-refusal="failed"]').click(); await p.waitForSelector('#slip .refused');
  const t = await txt(p); assert.match(t, /failed/i); assert.doesNotMatch(t, /Same value/);
}});
for (const id of ['token', 'multi']) await run('x-refused-' + id, { save: false, act: async (p) => {
  await p.locator(`[data-refusal="${id}"]`).click(); await p.waitForSelector('#slip .refused'); assert.doesNotMatch(await txt(p), /Same value/);
}});
await run('06-own-transfer-request', { act: async (p) => {
  await p.locator('[data-view="own"]').click(); await p.fill('#sig', SIG); await p.keyboard.press('Enter');
  await p.waitForFunction(() => /Same value/.test(document.querySelector('#slip').innerText), null, { timeout: 30000 });
  assert.match(await txt(p), /Live/);
  await agree(p, 'split');
  const href = await p.locator('a[href^="solana:"]').getAttribute('href');
  const q = new URLSearchParams(href.split('?')[1]);
  assert.ok(href.startsWith('solana:GQPFicsy3P3NXxB5piJohoxACqTvWE9fKpLgdsMduoHE?'));
  assert.equal(q.get('memo'), 'fair-return:' + SIG);
  const amount = new URL(p.url()).searchParams.get('amount');
  assert.equal(String(Math.round(Number(q.get('amount')) * 1e9)), amount);
  // the QR must decode to the same request
  const png = PNG.sync.read(await p.locator('.qr').screenshot());
  const code = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  assert.equal(code?.data, href, 'QR decodes to the request link');
  // shared link restores the fixed amount
  await p.reload(); await p.waitForSelector('#agd-h', { timeout: 30000 });
  assert.match(await txt(p), /comes from the link/);
  assert.equal(new URLSearchParams((await p.locator('a[href^="solana:"]').getAttribute('href')).split('?')[1]).get('amount'), q.get('amount'));
  return 'QR ok; amount ' + q.get('amount');
}});
await run('x-own-return-live-checks', { save: false, act: async (p) => {
  await p.goto(`${BASE}/?sig=${SIG}&kind=loan&basis=sameSol&amount=1000000000`); await p.waitForSelector('#ret-form', { timeout: 30000 });
  await p.click('#ret-form button'); await p.waitForFunction(() => /No return citing/.test(document.querySelector('#ret-result').innerText), null, { timeout: 30000 });
  await p.fill('#ret', REFUND_SIG); await p.click('#ret-form button');
  await p.waitForFunction(() => /different wallet/.test(document.querySelector('#ret-result').innerText), null, { timeout: 30000 });
  await p.fill('#ret', SIG); await p.click('#ret-form button');
  await p.waitForFunction(() => /original transfer, not the return/.test(document.querySelector('#ret-result').innerText), null, { timeout: 30000 });
  await p.fill('#ret', 'garbage'); await p.click('#ret-form button');
  await p.waitForFunction(() => /does not look like/.test(document.querySelector('#ret-result').innerText), null, { timeout: 30000 });
}});
await run('x-link-tampered-ignored', { save: false, act: async (p) => {
  await p.goto(`${BASE}/?sig=${SIG}&kind=loan&basis=sameSol&amount=5`); await p.waitForFunction(() => /Same value/.test(document.querySelector('#slip').innerText), null, { timeout: 30000 });
  assert.equal(await p.locator('#agd-h').count(), 0);
  await p.goto(`${BASE}/?sig=${SIG}&kind=loan&basis=evil&amount=<script>`); await p.waitForFunction(() => /Same value/.test(document.querySelector('#slip').innerText), null, { timeout: 30000 });
  assert.equal(await p.locator('#agd-h').count(), 0);
}});
await run('x-own-invalid', { save: false, act: async (p) => {
  await p.locator('[data-view="own"]').click(); await p.fill('#sig', 'not-a-signature'); await p.keyboard.press('Enter');
  await p.waitForFunction(() => document.querySelector('#sig').getAttribute('aria-invalid') === 'true');
  assert.ok((await txt(p, '#sig-error')).length > 10);
}});
await run('07-stale-rate-refused', { url: `${STALE}/?sig=${SIG}&kind=loan`, act: async (p) => {
  await p.waitForFunction(() => /out of date/i.test(document.querySelector('#slip').innerText), null, { timeout: 15000 });
  const t = await txt(p); assert.match(t, /1\.00 SOL/); assert.match(t, /\$144\.96/);
  assert.equal(await p.locator('input[name="choice"]').count(), 0, 'no options on a stale rate');
}});
await run('x-live-rate-down-refused', { save: false, url: `${OFFLINE}/?sig=${SIG}&kind=loan`, act: async (p) => {
  await p.waitForFunction(() => /not available/i.test(document.querySelector('#slip').innerText), null, { timeout: 15000 });
  assert.equal(await p.locator('input[name="choice"]').count(), 0);
}});
await run('x-offline-sample-recorded', { save: false, url: OFFLINE + '/', act: async (p) => { const t = await txt(p); assert.match(t, /Recorded/i); assert.match(t, /Same value/); }});
await run('x-simulation', { save: false, act: async (p) => {
  await p.locator('[data-rate]').nth(1).click(); await p.waitForTimeout(200);
  const amts = await p.locator('.opt-amount').allInnerTexts(); assert.equal(new Set(amts).size, 1, 'unchanged price → equal amounts');
  assert.match(await txt(p), /Simulation/);
  await pick(p, 'sameSol').catch(() => {}); assert.equal(await p.locator('#lock').count(), 0, 'cannot agree on a simulated rate');
  await p.locator('[data-rate]').nth(2).click(); await p.waitForTimeout(200);
  const a2 = await p.locator('.opt-amount').allInnerTexts(); assert.equal(new Set(a2).size, 3);
  return amts.join(' = ') + ' ; +50%: ' + a2.join(' vs ');
}});
await run('x-rapid-switch', { save: false, act: async (p) => {
  await p.locator('#other-examples summary').click();
  for (let i = 0; i < 6; i++) { await p.locator('[data-view="refund"]').click(); await p.locator('[data-view="deposit"]').click(); await p.locator('[data-view="loan"]').click(); }
  await p.locator('[data-view="refund"]').click(); await p.selectOption('#currency', 'inr'); await p.selectOption('#currency', 'eur');
  await p.waitForFunction(() => /€/.test(document.querySelector('#slip').innerText) && /0\.352831/.test(document.querySelector('#slip').innerText));
  await p.waitForTimeout(800); const t = await txt(p); assert.match(t, /€/); assert.match(t, /0\.352831/); assert.doesNotMatch(t, /₹|\$/);
}});
await run('x-currency-keeps-agreement', { save: false, act: async (p) => {
  await agree(p, 'sameValue'); const before = await txt(p, '#agd-h'); await p.selectOption('#currency', 'inr');
  await p.waitForFunction(() => /₹/.test(document.querySelector('#slip').innerText));
  assert.equal(await txt(p, '#agd-h'), before);
}});
await run('x-keyboard', { save: false, act: async (p) => {
  const seen = [];
  const cur = () => p.evaluate(() => { const e = document.activeElement; return (e.id || e.dataset.view || e.dataset.rate || e.dataset.sim || e.name || e.tagName).toString().slice(0, 12); });
  for (let i = 0; i < 20 && seen.at(-1) !== 'choice'; i++) { await p.keyboard.press('Tab'); seen.push(await cur()); }
  assert.equal(seen.at(-1), 'choice'); await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowRight');
  await p.waitForSelector('#lock'); await p.keyboard.press('Tab'); assert.equal(await cur(), 'lock'); await p.keyboard.press('Enter');
  await p.waitForSelector('#agd-h'); assert.equal(await cur(), 'agd-h');
  for (let i = 0; i < 12 && (await cur()) !== 'exact'; i++) await p.keyboard.press('Tab');
  assert.equal(await cur(), 'exact'); await p.keyboard.press('Enter'); await p.waitForFunction(() => /Returned as agreed/i.test(document.querySelector('#ret-result').innerText));
  return seen.join('>');
}});
await run('08-dark-desktop', { theme: 'dark', act: async (p) => { assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark'); await agree(p, 'sameValue'); await sim(p, 'exact', 'Returned as agreed'); }});
await run('x-theme-toggle', { save: false, act: async (p) => { assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark'); await p.click('#theme'); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'light'); await p.reload(); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'light'); }});
await run('09-loan-phone', { w: 390, h: 844, act: async (p) => { await agree(p, 'sameValue'); await sim(p, 'exact', 'Returned as agreed'); }});
await run('10-loan-phone-first-screen', { w: 390, h: 844, full: false });
await run('x-phone-320-dark-inr', { save: false, w: 320, h: 700, theme: 'dark', act: async (p) => { await p.selectOption('#currency', 'inr'); await p.waitForFunction(() => /₹/.test(document.querySelector('#slip').innerText)); await agree(p, 'sameValue'); await sim(p, 'short', 'Still owed'); }});
await run('x-phone-own-request', { save: false, w: 390, h: 844, url: `${BASE}/?sig=${SIG}&kind=loan&basis=sameSol&amount=1000000000`, act: async (p) => { await p.waitForSelector('.qr', { timeout: 30000 }); }});
await run('x-reduced-motion', { save: false, reduced: true, act: async (p) => { const d = await p.evaluate(() => getComputedStyle(document.querySelector('.ghost')).transitionDuration); assert.match(d, /^0s/); }});
await run('x-touch-targets', { save: false, w: 390, h: 844, act: async (p) => {
  await agree(p, 'sameValue');
  const small = await p.evaluate(() => [...document.querySelectorAll('button, select, a.brand, a.primary, summary, input[type=text], .option, .kind label')].filter(e => e.offsetParent).map(e => [e.innerText?.slice(0, 20) || e.id, Math.round(e.getBoundingClientRect().height)]).filter(x => x[1] < 44));
  assert.deepEqual(small, []);
}});

// ---- the recorded test-network loan: three real returns replayed through the checker ----
const dev = async (p, which, re) => { await p.click(`[data-dev="${which}"]`); await p.waitForFunction((r) => new RegExp(r, 'i').test(document.querySelector('#ret-result').innerText) && !document.querySelector('#ret-result .pulse'), re); return txt(p, '#ret-result'); };
if (recorded.returns.length) {
  const netRe = recorded.cluster === 'devnet' ? /Devnet/i : /Local validator/i;
  await run('11-real-return-matched', { act: async (p) => {
    await p.locator('#other-examples summary').click();
    await p.locator('[data-view="recorded"]').click(); await p.waitForFunction(() => /throwaway test wallets/.test(document.querySelector('#slip').innerText));
    const t = await txt(p); assert.match(t, netRe); assert.match(t, /no value/); assert.match(t, /0\.10 SOL/);
    assert.match(await txt(p, '#view-network'), netRe);
    await agree(p, 'sameSol');
    assert.equal(await p.locator('.qr').count(), 0);
    const part = await dev(p, 'partial', 'Still owed'); assert.match(part, /Not matched/i); assert.match(part, /Still owed: 0\.06 SOL/);
    const wrong = await dev(p, 'wrongRecipient', 'Not matched'); assert.match(wrong, /different wallet|wrong wallet|not the wallet/i);
    const ok = await dev(p, 'correct', 'Returned as agreed'); assert.match(ok, /Recorded/i); assert.match(ok, netRe);
    const sig = recorded.returns.find((r) => r.id === 'correct').signature;
    if (recorded.cluster === 'devnet') assert.ok((await p.locator('#ret-result a').getAttribute('href')).endsWith(`${sig}?cluster=devnet`));
    else assert.ok(ok.includes(sig));
    await p.locator('.terms summary').first().click(); assert.match(await txt(p, '#agreement-text'), /a test network/);
    return `${recorded.cluster}: correct matched, partial and wrong-recipient refused`;
  }});
  await run('x-real-return-phone-dark', { save: false, w: 390, h: 844, theme: 'dark', act: async (p) => {
    await p.locator('#other-examples summary').click();
    await p.locator('[data-view="recorded"]').click(); await p.waitForFunction(() => /throwaway test wallets/.test(document.querySelector('#slip').innerText));
    await agree(p, 'sameSol'); await dev(p, 'partial', 'Still owed');
  }});
} else results.push(['SKIP', '11-real-return-matched', 'no fixtures/devnet.json or fixtures/localnet.json']);

// ---- network switch ----
await run('12-devnet-switch', { act: async (p) => {
  await p.locator('[data-view="own"]').click();
  assert.ok(await p.locator('input[name="net"][value="mainnet"]').isChecked(), 'mainnet is the default');
  await p.locator('input[name="net"][value="devnet"]').check();
  const [req] = await Promise.all([p.waitForRequest((r) => r.url().includes('/api/receipt')), (async () => { await p.fill('#sig', SIG); await p.keyboard.press('Enter'); })()]);
  assert.match(req.url(), /cluster=devnet/);
  // a mainnet signature does not exist on devnet: refused, never shown as a devnet transfer
  await p.waitForSelector('#slip .refused', { timeout: 30000 });
  const t = await txt(p); assert.match(t, /network/i); assert.doesNotMatch(t, /Same value/);
  assert.match(new URL(p.url()).search, /net=devnet/);
  await p.reload(); await p.waitForSelector('#slip .refused', { timeout: 30000 });
  assert.ok(await p.locator('input[name="net"][value="devnet"]').isChecked(), 'the link keeps the network');
  await p.locator('input[name="net"][value="mainnet"]').check();
  await p.waitForFunction(() => /Same value/.test(document.querySelector('#slip').innerText), null, { timeout: 30000 });
  assert.match(await txt(p), /Solana mainnet/);
}});

// ---- both wallets sign the terms ----
// Fake wallets that speak the Wallet Standard, holding keys generated for this run. The live receipt's two
// addresses are swapped for theirs on the way to the page, so the fake wallets are "the two parties".
const key = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { address: encode58(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')), pkcs8: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
};
const lender = key(), borrower = key(), outsider = key();
const withWallet = async (p, who, name) => {
  await p.addInitScript(({ who, name }) => {
    const account = { address: who.address, publicKey: new Uint8Array(32), chains: ['solana:mainnet'], features: ['solana:signMessage'] };
    const wallet = {
      version: '1.0.0', name, icon: 'data:image/svg+xml;base64,', chains: ['solana:mainnet'], accounts: [],
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
        'solana:signMessage': { version: '1.0.0', signMessage: async ({ message }) => {
          const k = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(who.pkcs8), (c) => c.charCodeAt(0)), { name: 'Ed25519' }, false, ['sign']);
          return [{ signedMessage: message, signature: new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, k, message)) }];
        } },
      },
    };
    const announce = () => { const e = new Event('wallet-standard:register-wallet'); Object.defineProperty(e, 'detail', { value: (api) => api.register(wallet) }); window.dispatchEvent(e); };
    window.addEventListener('wallet-standard:app-ready', (e) => e.detail.register(wallet));
    announce();
  }, { who, name });
  await p.route('**/api/receipt*', async (route) => {
    const res = await route.fetch(); const j = await res.json();
    if (j.transfer) { j.transfer.from = lender.address; j.transfer.to = borrower.address; }
    await route.fulfill({ response: res, json: j });
  });
};
const signedBy = (p, role) => p.waitForFunction((r) => /Signed, and the signature matches/.test(document.querySelector(`.signers [data-role="${r}"]`)?.innerText || ''), role);
const AGREED = `${BASE}/?sig=${SIG}&kind=loan&basis=sameSol&amount=1000000000`;
let signedLink = '';
await run('13-both-sign-terms', { url: `${BASE}/?example=refund`, act: async (p) => {
  await withWallet(p, lender, 'Test Wallet A');
  await p.goto(AGREED); await p.waitForSelector('.sign [data-wallet]', { timeout: 30000 });
  await p.locator('.sign .terms summary').click();
  const terms = await txt(p, '#terms-text');
  for (const part of ['Fair Return terms v1', 'Solana mainnet', 'same coins', '1 SOL (1000000000 lamports)', SIG, lender.address, borrower.address]) assert.ok(terms.includes(part), part);
  await p.click('.sign [data-wallet]'); await signedBy(p, 'sender');
  assert.match(await txt(p, '.signers [data-role="returner"]'), /Not signed yet/);
  const s1 = new URL(p.url()).searchParams.get('s1'); assert.ok(s1 && s1.length > 80, 'the link carries the signature');
  // a pasted signature that is not one: refused
  await p.fill('#sig-paste', 'not a signature'); await p.click('#sig-form button'); await p.waitForFunction(() => /Not added/.test(document.querySelector('.sign').innerText));
  // the lender's signature cannot stand in for the borrower's
  assert.match(await txt(p, '.signers [data-role="returner"]'), /Not signed yet/);
  // the other person opens the link in their own browser and signs
  const p2 = await p.context().newPage(); await withWallet(p2, borrower, 'Test Wallet B');
  await p2.goto(p.url()); await p2.waitForSelector('.sign [data-wallet]', { timeout: 30000 }); await signedBy(p2, 'sender');
  await p2.click('.sign [data-wallet]'); await signedBy(p2, 'returner');
  assert.match(await p2.locator('.sign').innerText(), /Signed by both/i);
  signedLink = p2.url();
  assert.match(await p2.locator('#agreement-text').textContent(), /Signature of the borrower \(\w+\): \w{80,}/);
  await p.goto(signedLink); await p.waitForSelector('.sign .stamp-ok', { timeout: 30000 });
  await p2.close();
  return 'two generated keys signed through window Wallet Standard events';
}});
await run('x-sign-edited-terms-refused', { save: false, url: `${BASE}/?example=refund`, act: async (p) => {
  assert.ok(signedLink, 'needs the signed link from the scenario before');
  await withWallet(p, lender, 'Test Wallet A');
  // same two signatures, but the link now claims a split and a smaller amount
  const u = new URL(signedLink); u.searchParams.set('basis', 'split'); u.searchParams.set('amount', '900000000');
  await p.goto(u.href); await p.waitForFunction(() => document.querySelectorAll('.signers .bad').length === 2, null, { timeout: 30000 });
  const t = await p.locator('.sign').innerText(); assert.match(t, /does not match these terms/); assert.doesNotMatch(t, /Signed by both/i);
  // and a different kind of pay-back
  u.searchParams.set('basis', 'sameSol'); u.searchParams.set('amount', '1000000000'); u.searchParams.set('kind', 'refund');
  await p.goto(u.href); await p.waitForFunction(() => document.querySelectorAll('.signers .bad').length === 2, null, { timeout: 30000 });
}});
await run('x-sign-outsider-refused', { save: false, url: `${BASE}/?example=refund`, act: async (p) => {
  await withWallet(p, outsider, 'Stranger Wallet');
  await p.goto(AGREED); await p.waitForSelector('.sign [data-wallet]', { timeout: 30000 });
  await p.click('.sign [data-wallet]'); await p.waitForFunction(() => /not one of the two/.test(document.querySelector('.sign').innerText));
  assert.equal(await p.locator('.signers .ok').count(), 0);
}});
await run('x-sign-no-wallet', { save: false, url: AGREED, act: async (p) => {
  await p.waitForSelector('.sign', { timeout: 30000 });
  assert.match(await p.locator('.sign').innerText(), /No wallet that can sign was found/);
  assert.equal(await p.locator('.sign [data-wallet]').count(), 0);
  assert.equal(await p.locator('.qr').count(), 1, 'the request does not depend on signing');
}});
await run('x-sign-phone', { save: false, w: 390, h: 844, url: `${BASE}/?example=refund`, act: async (p) => {
  await withWallet(p, lender, 'Test Wallet A');
  await p.goto(AGREED); await p.waitForSelector('.sign [data-wallet]', { timeout: 30000 }); await p.click('.sign [data-wallet]'); await signedBy(p, 'sender');
}});
for (const r of results) console.log(r.join(' | '));
await b.close();
for (const app of servers) app.close();
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`${results.filter((r) => r[0] === 'PASS').length} passed, ${failed} failed, ${results.filter((r) => r[0] === 'SKIP').length} skipped`);
process.exit(failed ? 1 : 0);
