import { compareRefunds, explain, formatMoney, formatPrice, formatSol, valueCents, scalePrice, CURRENCIES, KINDS, BASES } from '/lib/refund.js';
import { solanaPayUrl, memoFor, isLamports } from '/lib/request.js';
import { buildAgreement } from '/lib/agreement.js';
import { isSignature } from '/lib/transfer.js';
import { CLUSTERS, accountExplorerUrl, clusterOf, explorerUrl } from '/lib/cluster.js';
import { termsText, verifyTerms, verifySignature, signatureBlock, TERMS_REFUSALS } from '/lib/terms.js';
import { readDevnetAgreement } from '/lib/onchain-agreement.js';
import { signingWallets, signWith } from '/wallets.js';

const $ = (s) => document.querySelector(s);
const slip = $('#slip');
const status = $('#status');
const state = { view: 'loan', currency: 'usd', receipt: null, rate: 'today', choice: null, kind: 'loan', request: 0, agreed: null, ret: null, simReturns: [], devnetReturns: [], sigs: {}, signCheck: null, signNote: null };
const EXAMPLES = ['loan', 'refund', 'deposit', 'recorded'];
const netOf = (r = state.receipt) => clusterOf(r?.cluster);
const ownNet = () => (new FormData($('#own')).get('net') === 'devnet' ? 'devnet' : 'mainnet');
const devTag = (r) => (netOf(r) !== 'mainnet' ? `<span class="tag tag-dev">${CLUSTERS[netOf(r)].short}</span> ` : '');
const netWords = (r) => (netOf(r) === 'local' ? 'a local test validator' : netOf(r));
const showNetwork = (net) => {
  $('#view-network').textContent = net === 'devnet' ? 'Devnet transfer · mainnet SOL prices'
    : net === 'local' ? 'Local validator · mainnet SOL prices'
    : net === 'mainnet' ? 'Solana mainnet' : 'Solana receipt';
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const explorer = (sig) => explorerUrl(sig, netOf());
const address = (key) => {
  const url = accountExplorerUrl(key, netOf());
  return `<span class="address-copy">${url ? `<a href="${url}" title="${esc(key)}" target="_blank" rel="noopener" aria-label="View account ${short(key)} on Solana Explorer">${short(key)}</a>` : `<span title="${esc(key)}">${short(key)}</span>`}<button type="button" class="ghost" data-copy-address="${esc(key)}" aria-label="Copy address ${short(key)}">Copy</button></span>`;
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const fmtLocal = (sec) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(sec * 1000));
const fmtUtc = (sec) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(sec * 1000)) + ' UTC';
const fmtDay = (sec) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(sec * 1000));
const ago = (sec) => {
  const m = Math.max(0, Math.round((Date.now() / 1000 - sec) / 60));
  if (m < 1) return 'less than a minute ago';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
};

// ---------- loading ----------

async function load({ keep = false, link = null } = {}) {
  const id = ++state.request;
  const kept = keep ? { choice: state.choice, agreed: state.agreed, ret: state.ret, sigs: state.sigs, signCheck: state.signCheck } : null;
  state.choice = null;
  state.agreed = null;
  state.ret = null;
  state.sigs = {};
  state.signCheck = null;
  state.signNote = null;
  state.rate = 'today';
  let url;
  if (state.view === 'own') {
    const sig = $('#sig').value.trim();
    if (!sig) return renderEmpty();
    url = `/api/receipt?sig=${encodeURIComponent(sig)}&currency=${state.currency}&cluster=${ownNet()}`;
  } else if (state.view.startsWith('refusal:')) {
    url = `/api/refusal?id=${encodeURIComponent(state.view.slice(8))}`;
  } else if (state.view === 'recorded') {
    url = `/api/recorded?currency=${state.currency}`;
  } else {
    url = `/api/sample?id=${state.view}&currency=${state.currency}`;
  }
  renderLoading();
  let receipt;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    receipt = await res.json();
  } catch {
    if (id !== state.request) return;
    return renderRefusal({
      mode: state.view === 'own' ? 'live' : 'sample',
      refusal: { code: 'offline', title: 'Fair Return could not load this', detail: 'The page could not reach its own server.', fix: 'Check your connection and try again.' },
    }, true);
  }
  if (id !== state.request) return; // a newer choice replaced this one
  // A live lookup with no fresh rate is not compared: a stale price must never be shown as today's.
  if (!receipt.refusal && receipt.current?.refusal) receipt.refusal = receipt.current.refusal;
  state.receipt = receipt;
  state.kind = receipt.kind || (state.view === 'own' ? new FormData($('#own')).get('kind') : 'loan');
  if (!receipt.refusal) {
    if (kept) Object.assign(state, kept);
    // An agreement opened from a shared link: the amount is the one fixed when the two people agreed.
    if (link && BASES[link.basis] && isLamports(link.amount) && (link.basis !== 'sameSol' || link.amount === receipt.transfer.lamports)) {
      state.choice = link.basis;
      state.agreed = { basis: link.basis, lamports: link.amount, fromLink: true };
      state.sigs = { ...(isSignature(link.s1) ? { sender: link.s1 } : {}), ...(isSignature(link.s2) ? { returner: link.s2 } : {}) };
    }
  }
  render();
  if (receipt.mode === 'live' && receipt.cluster === 'devnet' && receipt.transfer) {
    readDevnetAgreement(receipt.transfer).then(
      (agreement) => { receipt.onChainAgreement = agreement; },
      () => { receipt.onChainAgreement = false; },
    ).then(() => {
      const section = id === state.request && $('#onchain-agreement');
      if (section) section.outerHTML = onChainAgreement(receipt);
    });
  }
}

function renderLoading() {
  showNetwork(null);
  const what = state.view === 'own' ? 'Reading the transfer from Solana and its prices from CoinGecko' : 'Opening the recorded transfer';
  slip.setAttribute('aria-busy', 'true');
  slip.innerHTML = `<div class="loading"><div class="pulse" aria-hidden="true"></div><p>${what}…</p><div class="slip-skeleton" aria-hidden="true"><i></i><i></i><i></i></div></div>`;
  status.textContent = `${what}.`;
}

function renderEmpty() {
  slip.removeAttribute('aria-busy');
  slip.innerHTML = `<div class="empty"><h2>Nothing to compare yet</h2><p>Paste a transaction signature above, or open one of the examples.</p></div>`;
}

// ---------- pieces ----------

function modeLine(r) {
  const net = netOf(r);
  const test = net !== 'mainnet' ? ` <b>${esc(CLUSTERS[net].note)}</b> The prices shown are those of real SOL.` : '';
  if (r.mode === 'sample' && net !== 'mainnet') {
    return `<p class="mode">${devTag(r)}<span class="tag tag-sample">Recorded</span> ${esc(r.note)} Recorded on ${fmtDay(r.recordedAt)}.</p>`;
  }
  if (r.mode === 'sample') {
    return `<p class="mode"><span class="tag tag-sample">Sample</span> A public transfer recorded from Solana mainnet on ${fmtDay(r.recordedAt)}. ${r.note ? esc(r.note.split('. ').slice(1).join('. ')) : 'Shown to explain a refusal.'}</p>`;
  }
  return `<p class="mode">${devTag(r)}<span class="tag tag-live">Live lookup</span> Read from ${esc(CLUSTERS[net].label)} just now. The chain shows the transfer, not why it was sent.${test}</p>`;
}

function evidence(r) {
  const t = r.transfer;
  const k = KINDS[state.kind];
  return `
  <section class="evidence" aria-labelledby="ev-h">
    <h2 id="ev-h">The transfer</h2>
    <p class="ev-line"><b class="num">${formatSol(t.lamports)}</b> sent on <b>${fmtLocal(t.blockTime)}</b></p>
    <dl class="facts">
      <div><dt>From (${k.sender.slice(4)})</dt><dd class="num">${address(t.from)}</dd></div>
      <div><dt>To (${k.returner.slice(4)})</dt><dd class="num">${address(t.to)}</dd></div>
      <div><dt>Time on chain</dt><dd class="num">${fmtUtc(t.blockTime)}</dd></div>
      <div><dt>Check</dt><dd><span class="ok">Verified transfer</span>: finalized, one SOL transfer, balances match</dd></div>
      ${t.memo ? `<div><dt>Note from sender</dt><dd>${esc(t.memo)}</dd></div>` : ''}
      <div><dt>Network</dt><dd>${esc(CLUSTERS[netOf(r)].label)}</dd></div>
      <div><dt>Evidence</dt><dd>${explorer(t.signature) ? `<a href="${explorer(t.signature)}" target="_blank" rel="noopener">View ${short(t.signature)} on Solana Explorer</a>` : `<span class="num sig-full">${esc(t.signature)}</span>`}</dd></div>
    </dl>
  </section>`;
}

function rateInUse(r) {
  if (state.rate === 'flat') return { price: r.original.price, simulated: true };
  if (state.rate === 'up') return { price: r.original.price * 1.5, simulated: true };
  return { price: r.current.price, simulated: false };
}

function prices(r) {
  const c = state.currency;
  const o = r.original;
  const mins = Math.round(Math.abs(o.offsetSec) / 60);
  const use = rateInUse(r);
  const curState = use.simulated
    ? `<span class="tag tag-sim">Simulation</span> Not a real price.`
    : r.current.state === 'live'
      ? `<span class="tag tag-live">Live</span> CoinGecko, updated ${ago(r.current.updatedAt)}.`
      : `<span class="tag tag-sample">Recorded</span> CoinGecko rate saved ${fmtUtc(r.current.updatedAt)}. Today's rate could not be reached.`;
  const btn = (id, label) => `<button type="button" data-rate="${id}" aria-pressed="${state.rate === id}">${label}</button>`;
  return `
  <section class="prices" aria-labelledby="pr-h">
    <h2 id="pr-h">The price of 1 SOL</h2>
    <div class="price-pair">
      <div>
        <p class="label">That day</p>
        <p class="big num">${formatPrice(o.price, c)}</p>
        <p class="src">CoinGecko ${esc(o.resolution)} sample at ${fmtUtc(o.sampleTime)}, ${mins} min from the transfer.${o.state === 'recorded' ? ' Recorded with the sample.' : ''}</p>
      </div>
      <div>
        <p class="label">${use.simulated ? 'What if' : 'Today'}</p>
        <p class="big num">${formatPrice(use.price, c)}</p>
        <p class="src">${curState}</p>
      </div>
    </div>
    <div class="what-if">
      <span id="wi-l">Compare using</span>
      <div class="seg seg-small" role="group" aria-labelledby="wi-l">
        ${btn('today', "Today's rate")}${btn('flat', 'If the price had not moved')}${btn('up', 'If it had risen 50%')}
      </div>
    </div>
  </section>`;
}

function bars(label, a, b, fmtA, fmtB, words) {
  const max = a > b ? a : b;
  const pct = (v) => Math.max(2, Number((v * 1000n) / max) / 10);
  return `
    <div class="fold" role="img" aria-label="${esc(`${label}: ${words[0]} ${fmtA}, ${words[1]} ${fmtB}`)}">
      <span class="fold-unit">${label}</span>
      <div class="fold-rows">
        <div class="fold-row"><span class="fold-k">${words[0]}</span><span class="bar"><i style="width:${pct(a)}%"></i></span><span class="fold-v num">${fmtA}</span></div>
        <div class="fold-row ${a === b ? 'same' : 'diff'}"><span class="fold-k">${words[1]}</span><span class="bar"><i style="width:${pct(b)}%"></i></span><span class="fold-v num">${fmtB}</span></div>
      </div>
    </div>`;
}

function option(id, title, r, res, text) {
  const c = state.currency;
  const o = res[id];
  const k = KINDS[state.kind];
  const words = [cap(k.gave), 'Returned'];
  const checked = state.choice === id;
  return `
  <label class="option ${checked ? 'chosen' : ''} ${state.agreed ? 'locked' : ''}">
    <input type="radio" name="choice" value="${id}" ${checked ? 'checked' : ''} ${state.agreed ? 'disabled' : ''}>
    <span class="opt-head"><span class="opt-title">${title}</span><span class="opt-pick" aria-hidden="true">${checked ? 'Chosen' : 'Choose'}</span></span>
    <span class="opt-amount num">${formatSol(o.lamports)}</span>
    <span class="opt-worth">comes back, worth <b class="num">${formatMoney(o.valueNowCents, c)}</b> ${state.rate === 'today' ? 'today' : 'at this rate'}</span>
    ${bars('In SOL', res.paidLamports, o.lamports, formatSol(res.paidLamports), formatSol(o.lamports), words)}
    ${bars(`In ${CURRENCIES[c].name}`, res.originalCents, o.valueNowCents, formatMoney(res.originalCents, c), formatMoney(o.valueNowCents, c), words)}
    <span class="opt-say">${esc(text[id])}</span>
  </label>`;
}

function agreementText(r) {
  const text = buildAgreement({ choice: state.agreed.basis, transfer: r.transfer, original: r.original, current: r.current, currency: state.currency, mode: r.mode, kind: state.kind, agreedLamports: state.agreed.lamports, nowSec: Math.floor(Date.now() / 1000), cluster: netOf(r) });
  return r.mode === 'live' ? text + signatureBlock(termsFields(r), state.sigs) : text;
}

const termsFields = (r) => ({ cluster: netOf(r), kind: state.kind, basis: state.agreed.basis, lamports: state.agreed.lamports, originalSignature: r.transfer.signature, from: r.transfer.from, to: r.transfer.to });

// The optional step: each of the two wallets signs the same short text. Nothing is sent to the chain.
function signStep(r) {
  const k = KINDS[state.kind];
  const head = '<h2 id="sg-h">Both sign the terms <small>optional</small></h2>';
  if (r.mode !== 'live') {
    return `<section class="sign" aria-labelledby="sg-h">${head}
      <p><span class="tag tag-sample">Sample</span> With your own transfer, each of you can sign the agreed terms with your wallet, so neither can later say they agreed something else. These sample wallets are not yours, so there is nothing to sign here.</p></section>`;
  }
  const f = termsFields(r);
  const c = state.signCheck;
  const row = (role, who, address) => {
    const p = c?.[role];
    const sig = state.sigs[role];
    const mark = !sig ? '<span class="quiet">Not signed yet</span>'
      : !p ? '<span class="quiet">Checking…</span>'
        : p.ok ? '<span class="ok"></span> <b>Signed</b>, and the signature matches these terms'
          : `<b class="bad">Refused:</b> ${esc(p.title)}. ${esc(p.detail)}`;
    return `<li data-role="${role}"><span>${cap(who)} <span class="num" title="${esc(address)}">${short(address)}</span></span><span class="sign-state">${mark}</span></li>`;
  };
  const wallets = signingWallets();
  const buttons = wallets.length
    ? wallets.map((w, i) => `<button class="primary" type="button" data-wallet="${i}">Sign with ${esc(w.name || 'wallet')}</button>`).join('')
    : '<p class="blocked">No wallet that can sign was found in this browser. Open this page in a browser with a Solana wallet, or paste a signature made elsewhere.</p>';
  const note = state.signNote ? `<p class="${state.signNote.ok ? 'hint' : 'field-error'}" role="status">${esc(state.signNote.text)}</p>` : '';
  return `<section class="sign" aria-labelledby="sg-h">${head}
    <p>Each of you signs the same short text with your own wallet. Signing is not a payment: it sends nothing and costs nothing. It lets either of you prove later what was agreed.</p>
    <details class="terms"><summary>Read the text you sign</summary><pre id="terms-text" tabindex="0">${esc(termsText(f))}</pre></details>
    <ul class="signers">${row('sender', k.sender, f.from)}${row('returner', k.returner, f.to)}</ul>
    ${c?.complete ? '<p class="stamp stamp-ok">Signed by both</p>' : ''}
    <div class="agree-actions">${buttons}</div>
    <form id="sig-form" class="own-row" novalidate>
      <label class="sr" for="sig-paste">A signature made by the other person</label>
      <input id="sig-paste" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Or paste the other person's signature">
      <button class="ghost" type="submit">Check signature</button>
    </form>
    ${note}
    <p class="hint">Sign on one device, then use "Copy link to this page": the link carries the signature, so the other person can add theirs. Only the two wallets in the original transfer can sign.</p>
  </section>`;
}

async function refreshSigns() {
  const r = state.receipt;
  if (!state.agreed || !r || r.mode !== 'live' || r.refusal) return;
  const agreed = state.agreed;
  const check = await verifyTerms({ fields: termsFields(r), signatures: state.sigs });
  if (agreed !== state.agreed || r !== state.receipt) return;
  state.signCheck = check;
  const old = slip.querySelector('.sign');
  if (old) old.outerHTML = signStep(r);
  const pre = $('#agreement-text');
  if (pre) pre.textContent = agreementText(r);
  syncUrl();
}

async function addSignature(signature, address = null) {
  const r = state.receipt;
  const f = termsFields(r);
  const text = termsText(f);
  const roles = [['sender', f.from], ['returner', f.to]].filter(([, a]) => !address || a === address);
  let last = null;
  for (const [role, a] of roles) {
    last = await verifySignature(text, a, signature);
    if (last.ok) {
      state.sigs = { ...state.sigs, [role]: signature };
      state.signNote = { ok: true, text: `Signature of ${KINDS[state.kind][role]} added.` };
      status.textContent = state.signNote.text;
      return refreshSigns();
    }
  }
  const why = last || TERMS_REFUSALS.wallet_not_party;
  state.signNote = { ok: false, text: `Not added. ${why.title}. ${why.detail}` };
  status.textContent = state.signNote.text;
  return refreshSigns();
}

function agreeStep(r, use, res) {
  const k = KINDS[state.kind];
  const head = '<h2 id="ag-h">Agree the amount</h2>';
  if (state.agreed) return '';
  if (use.simulated) {
    return `<section class="agree" aria-labelledby="ag-h">${head}<p class="blocked">An agreement uses today's real rate. Switch back to "Today's rate" to agree an amount.</p></section>`;
  }
  if (!state.choice) {
    return `<section class="agree" aria-labelledby="ag-h">${head}<p class="blocked">Choose one of the three answers above. Then you can fix the amount, get a payment request for it, and check that it came back.</p>
      <div class="agree-actions"><button class="primary" type="button" disabled aria-disabled="true">Agree this amount</button></div></section>`;
  }
  const amt = res[state.choice].lamports;
  return `<section class="agree" aria-labelledby="ag-h">${head}
    <p>${BASES[state.choice].title}: ${k.returner} returns <b class="num">${formatSol(amt)}</b>. Agreeing fixes this amount, so it no longer moves with the price.${r.current.state === 'recorded' ? ' It uses a recorded rate, not today\'s.' : ''}</p>
    <div class="agree-actions"><button class="primary" type="button" id="lock" data-lamports="${amt}">Agree ${formatSol(amt)}</button></div></section>`;
}

function qrSvg(text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4},${y + 4}h1v1h-1z`;
  const size = n + 8;
  return `<svg class="qr" viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code of the payment request" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

function agreedSteps(r) {
  if (!state.agreed) return '';
  const k = KINDS[state.kind];
  const t = r.transfer;
  const a = state.agreed;
  const sample = r.mode === 'sample';
  const memo = memoFor(t.signature);
  const facts = `
    <dl class="facts req-facts">
      <div><dt>Pay to (${k.sender.slice(4)})</dt><dd class="num">${address(t.from)}</dd></div>
      <div><dt>Amount</dt><dd class="num">${formatSol(a.lamports)}</dd></div>
      <div><dt>Memo</dt><dd class="num">${esc(MEMO_SHOWN(memo))}</dd></div>
    </dl>`;
  let request;
  if (sample) {
    request = `<p><span class="tag tag-sample">Sample</span> ${netOf(r) !== 'mainnet' ? `These are throwaway test wallets on ${netWords(r)}` : 'These two wallets belong to strangers'}, so no payable request is made here. With your own transfer this step shows a QR code and a link that open in ${k.returner}'s wallet.</p>${facts}`;
  } else {
    const url = solanaPayUrl({ recipient: t.from, lamports: a.lamports, originalSignature: t.signature, message: `${cap(k.back)} agreed with Fair Return: ${BASES[a.basis].short}` });
    request = `
      <p>${cap(k.returner)} scans this or opens the link in their own wallet, checks it, and approves it there. Fair Return never touches the money.${netOf(r) === 'devnet' ? ' <b>Devnet:</b> the wallet must be switched to devnet before it pays.' : ''}</p>
      <div class="req">
        ${qrSvg(url)}
        <div class="req-side">
          ${facts}
          <div class="agree-actions">
            <a class="primary as-link" href="${esc(url)}">Open in wallet</a>
            <button class="ghost" type="button" id="copy-req" data-url="${esc(url)}">Copy request link</button>
            <span id="copied-req" role="status" aria-live="polite"></span>
          </div>
          <p class="src">A Solana Pay transfer request. The memo names the original transfer so the return can be matched to it.</p>
        </div>
      </div>`;
  }
  const check = sample && netOf(r) !== 'mainnet'
    ? `<p>${devTag(r)}<span class="tag tag-sample">Recorded</span> Three returns were really sent on ${netWords(r)} for this loan. Check each one against the amount you agreed:</p>
       <div class="refusal-list">${state.devnetReturns.map((x) => `<button type="button" class="ghost" data-dev="${esc(x.id)}" aria-pressed="${state.ret?.which === x.id}">${esc(x.label)}</button>`).join('')}</div>`
    : sample
    ? `<p><span class="tag tag-sim">Simulation</span> Nobody sent a return for this sample. Try what the check says for each of these:</p>
       <div class="refusal-list">${state.simReturns.map((x) => `<button type="button" class="ghost" data-sim="${esc(x.id)}" aria-pressed="${state.ret?.which === x.id}">${esc(x.label)}</button>`).join('')}</div>`
    : `<p>After ${k.returner} has paid, check it against what you agreed: right wallet, the agreed amount, and the memo.</p>
       <form id="ret-form" class="own-row" novalidate>
         <label class="sr" for="ret">Signature of the return transfer</label>
         <input id="ret" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Signature of the return (optional)">
         <button class="primary" type="submit">Check the return</button>
       </form>
       <p class="hint">Leave it empty to look for the memo among the latest 50 transactions of the wallet that is owed${netOf(r) === 'devnet' ? ', on devnet' : ''}.</p>`;
  return `
  <section class="agreed" aria-labelledby="agd-h">
    <p class="stamp stamp-ok">Agreed</p>
    <h2 id="agd-h" class="serif-h">${BASES[a.basis].title}: ${k.returner} returns <span class="num">${formatSol(a.lamports)}</span></h2>
    <p>${a.fromLink ? 'This amount comes from the link you opened. It was fixed when it was agreed and does not move with the price.' : 'This amount is now fixed. It does not move with the price.'}</p>
    <details class="terms"><summary>Read the agreement</summary><pre id="agreement-text" tabindex="0">${esc(agreementText(r))}</pre></details>
    <div class="agree-actions">
      <button class="ghost" type="button" id="download">Download agreement</button>
      <button class="ghost" type="button" id="copy">Copy text</button>
      ${sample ? '' : '<button class="ghost" type="button" id="copy-link">Copy link to this page</button>'}
      <button class="ghost" type="button" id="unlock">Change</button>
      <span id="copied" role="status" aria-live="polite"></span>
    </div>
  </section>
  ${signStep(r)}
  <section class="request" aria-labelledby="rq-h">
    <h2 id="rq-h">The request for ${k.returner}</h2>
    ${request}
  </section>
  <section class="return" aria-labelledby="rt-h">
    <h2 id="rt-h">Did it come back?</h2>
    ${check}
    <div id="ret-result" aria-live="polite">${returnResult(r)}</div>
  </section>`;
}

const MEMO_SHOWN = (m) => `${m.slice(0, 20)}…${m.slice(-6)}`;

function returnResult(r) {
  const x = state.ret;
  if (!x) return '';
  if (x.loading) return `<div class="ret-box"><div class="pulse" aria-hidden="true"></div><p>Reading the return from Solana…</p></div>`;
  const tag = devTag(r) + (x.mode === 'simulation' ? '<span class="tag tag-sim">Simulation</span>' : x.mode === 'recorded' ? '<span class="tag tag-sample">Recorded</span>' : '<span class="tag tag-live">Live lookup</span>');
  const link = x.returnSignature && !explorer(x.returnSignature) ? `<p class="src num sig-full">Signature ${esc(x.returnSignature)}</p>` : x.returnSignature ? `<p><a href="${explorer(x.returnSignature)}" target="_blank" rel="noopener">View ${short(x.returnSignature)} on Solana Explorer</a></p>` : '';
  const note = x.note ? `<p class="src">${esc(x.note)}</p>` : '';
  if (x.matched) {
    const extra = BigInt(x.extraLamports || '0');
    return `<div class="ret-box ret-ok">
      <p class="stamp stamp-ok">Returned as agreed</p>
      <p><b class="num">${formatSol(x.transfer.lamports)}</b> reached ${short(x.transfer.to)}${x.mode === 'live' || (x.cluster && x.cluster !== 'mainnet') ? ` on ${fmtLocal(x.transfer.blockTime)}` : ''}, with the memo naming the original transfer.${extra > 0n ? ` That is ${formatSol(extra)} more than agreed.` : ''}${x.fromOtherWallet ? ' It was sent from a different wallet than the one that received the original.' : ''}</p>
      <p>${tag} Right wallet <span class="ok"></span> Agreed amount <span class="ok"></span> Memo <span class="ok"></span></p>${link}${note}</div>`;
  }
  const f = x.refusal;
  const short_ = f.shortLamports ? `<p class="still">Came back: <b class="num">${formatSol(x.transfer.lamports)}</b>. Agreed: <b class="num">${formatSol(x.agreedLamports)}</b>. Still owed: <b class="num">${formatSol(f.shortLamports)}</b>.</p>` : '';
  return `<div class="ret-box ret-no">
    <p class="stamp">Not matched</p>
    <h3>${esc(f.title)}</h3>
    <p>${esc(f.detail)}</p>
    ${short_}
    <p class="fix"><b>What to do:</b> ${esc(f.fix)}</p>
    <p>${tag}</p>${link}${note}</div>`;
}

// ---------- render ----------

function onChainAgreement(r) {
  if (r.mode !== 'live' || r.cluster !== 'devnet' || state.kind !== 'loan' || !r.transfer) return '';
  const a = r.onChainAgreement;
  const detail = a === undefined ? 'Checking for a matching agreement…'
    : a === false ? 'Devnet agreement could not be checked.'
    : a === null ? 'No matching agreement found.'
    : `<b>${esc(a.status)}</b> · ${esc(a.basis)} · ${formatSol(a.lamports)}. <a href="${accountExplorerUrl(a.pubkey, 'devnet')}" target="_blank" rel="noopener">View agreement account</a>.`;
  return `<section id="onchain-agreement" class="evidence"><h2>On-chain agreement · Devnet</h2><p>${detail}</p><p>Separate from the off-chain quote, wallet signatures and payment request.</p></section>`;
}

function render() {
  const r = state.receipt;
  showNetwork(r?.transfer ? netOf(r) : null);
  slip.removeAttribute('aria-busy');
  if (!r) return renderEmpty();
  if (r.refusal) return renderRefusal(r);
  if (state.agreed) state.rate = 'today';
  const use = rateInUse(r);
  const res = compareRefunds({ lamports: r.transfer.lamports, priceThen: r.original.price, priceNow: use.price });
  const text = explain(res, state.currency, state.kind);
  const move = res.direction === 'equal' ? '' : ` <span class="num move">${res.movePct > 0 ? '+' : '−'}${Math.abs(res.movePct).toFixed(1)}%</span>`;
  slip.innerHTML = `
    ${modeLine(r)}
    ${evidence(r)}
    ${onChainAgreement(r)}
    ${prices(r)}
    <section class="answers" aria-labelledby="an-h">
      <h2 id="an-h">${esc(text.headline)}${move}</h2>
      <p class="an-sub">Three fair answers to "give it back". None is wrong. Pick the one you both mean.</p>
      <div class="options" role="radiogroup" aria-labelledby="an-h">
        ${Object.keys(BASES).map((b) => option(b, BASES[b].title, r, res, text)).join('')}
      </div>
    </section>
    ${agreeStep(r, use, res)}
    ${agreedSteps(r)}`;
  refreshSigns();
  status.textContent = `${text.headline}. ${Object.keys(BASES).map((b) => `${BASES[b].title} returns ${formatSol(res[b].lamports)}`).join('. ')}.`;
  syncUrl();
}

function renderRefusal(r, transient = false) {
  slip.removeAttribute('aria-busy');
  const f = r.refusal;
  const sig = r.signature || r.transfer?.signature;
  const sameCoins = r.transfer && (f.code === 'current_stale' || f.code === 'current_unavailable' || f.code.startsWith('history'))
    ? `<p class="still">What the chain does show: <b class="num">${formatSol(r.transfer.lamports)}</b> was sent on ${fmtLocal(r.transfer.blockTime)}. Returning the same coins means sending back exactly that.${r.original ? ` It was worth <b class="num">${formatMoney(valueCents(BigInt(r.transfer.lamports), scalePrice(r.original.price)), state.currency)}</b> that day (CoinGecko ${esc(r.original.resolution)} sample).` : ''}</p>` : '';
  slip.innerHTML = `
    ${transient ? '' : modeLine(r)}
    <section class="refused" aria-labelledby="rf-h">
      <p class="stamp">Not compared</p>
      <h2 id="rf-h">${esc(f.title)}</h2>
      <p>${esc(f.detail)}</p>
      <p class="fix"><b>What to do:</b> ${esc(f.fix)}</p>
      ${sameCoins}
      ${sig ? `<p><a href="${explorer(sig)}" target="_blank" rel="noopener">View ${short(sig)} on Solana Explorer</a></p>` : ''}
      ${state.view === 'own' || transient ? `<button class="ghost" type="button" id="retry">Try again</button>` : ''}
    </section>
    ${onChainAgreement(r)}`;
  status.textContent = `Not compared. ${f.title}.`;
}

// ---------- events ----------

function syncUrl() {
  const q = new URLSearchParams();
  const view = state.view;
  if (view !== 'loan' && EXAMPLES.includes(view)) q.set('example', view);
  if (view === 'own' && $('#sig').value.trim()) {
    q.set('sig', $('#sig').value.trim());
    q.set('kind', new FormData($('#own')).get('kind'));
    if (ownNet() === 'devnet') q.set('net', 'devnet');
    if (state.agreed) {
      q.set('basis', state.agreed.basis); q.set('amount', state.agreed.lamports);
      if (state.sigs.sender) q.set('s1', state.sigs.sender);
      if (state.sigs.returner) q.set('s2', state.sigs.returner);
    }
  }
  history.replaceState(null, '', q.size ? `?${q}` : location.pathname);
}

function setView(view, { focus = false, link = null } = {}) {
  state.view = view;
  if (EXAMPLES.includes(view) && view !== 'loan') $('#other-examples').open = true;
  document.querySelectorAll('.tabs [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  document.querySelectorAll('#refusal-list [data-refusal]').forEach((b) => b.setAttribute('aria-pressed', String(`refusal:${b.dataset.refusal}` === view)));
  $('#own').hidden = view !== 'own';
  if (view === 'own' && !$('#sig').value.trim()) { state.request++; state.receipt = null; state.agreed = null; syncUrl(); renderEmpty(); if (focus) $('#sig').focus(); return; }
  syncUrl();
  load({ link }).then(() => { if (focus) slip.focus({ preventScroll: false }); });
}

document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) setView(b.dataset.view, { focus: b.dataset.view === 'own' });
});

$('#own').addEventListener('submit', (e) => {
  e.preventDefault();
  const sig = $('#sig').value.trim();
  const err = $('#sig-error');
  if (!isSignature(sig)) {
    err.hidden = false;
    err.textContent = sig ? 'That is not a full signature. It should be 86 to 88 letters and digits, with no spaces.' : 'Paste a signature first.';
    $('#sig').setAttribute('aria-invalid', 'true');
    $('#sig').focus();
    return;
  }
  err.hidden = true;
  $('#sig').removeAttribute('aria-invalid');
  setView('own');
});
$('#own').addEventListener('change', (e) => {
  if (e.target.name === 'kind' && state.receipt && state.view === 'own') { state.kind = e.target.value; state.sigs = {}; state.signCheck = null; state.signNote = null; render(); }
  if (e.target.name === 'net' && state.view === 'own') { if (isSignature($('#sig').value.trim())) setView('own'); else syncUrl(); }
});

slip.addEventListener('click', async (e) => {
  const rate = e.target.closest('[data-rate]');
  if (rate) {
    state.rate = rate.dataset.rate;
    render();
    slip.querySelector(`[data-rate="${state.rate}"]`)?.focus();
    return;
  }
  if (e.target.id === 'retry') return load();
  if (e.target.id === 'lock') {
    state.agreed = { basis: state.choice, lamports: e.target.dataset.lamports };
    state.ret = null;
    state.sigs = {};
    state.signCheck = null;
    state.signNote = null;
    render();
    const h = $('#agd-h');
    h.setAttribute('tabindex', '-1');
    h.focus({ preventScroll: true });
    h.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    return;
  }
  if (e.target.id === 'unlock') {
    state.agreed = null;
    state.ret = null;
    state.sigs = {};
    state.signCheck = null;
    state.signNote = null;
    render();
    slip.querySelector('input[name="choice"]:checked')?.focus();
    return;
  }
  const say = async (text, where) => {
    try { await navigator.clipboard.writeText(text); $(where).textContent = 'Copied.'; } catch { $(where).textContent = 'Copy is blocked here.'; }
  };
  const copyAddress = e.target.closest('[data-copy-address]');
  if (copyAddress) {
    try {
      await navigator.clipboard.writeText(copyAddress.dataset.copyAddress);
      copyAddress.textContent = 'Copied';
      status.textContent = 'Address copied.';
    } catch {
      copyAddress.textContent = 'Copy blocked';
      status.textContent = 'This browser blocked copying. Open the account in Solana Explorer to copy it.';
    }
    return;
  }
  if (e.target.id === 'copy-req') return say(e.target.dataset.url, '#copied-req');
  if (e.target.id === 'copy-link') return say(location.href, '#copied');
  const dev = e.target.closest('[data-dev]');
  if (dev) return checkReturn(`/api/recorded-return?which=${dev.dataset.dev}&lamports=${state.agreed.lamports}`, dev.dataset.dev);
  const wal = e.target.closest('[data-wallet]');
  if (wal) {
    const r = state.receipt;
    const f = termsFields(r);
    wal.disabled = true;
    const out = await signWith(signingWallets()[Number(wal.dataset.wallet)], termsText(f), [f.from, f.to]);
    if (r !== state.receipt || !state.agreed) return;
    if (out.ok) return addSignature(out.signature, out.address);
    const why = TERMS_REFUSALS[out.code];
    state.signNote = { ok: false, text: `Not signed. ${why.title}. ${why.detail}${out.seen?.length ? ` The wallet offered ${out.seen.map(short).join(', ')}.` : ''}` };
    status.textContent = state.signNote.text;
    return refreshSigns();
  }
  const sim = e.target.closest('[data-sim]');
  if (sim) return checkReturn(`/api/sample-return?id=${state.view}&which=${sim.dataset.sim}&lamports=${state.agreed.lamports}`, sim.dataset.sim);
  if (e.target.id === 'download') {
    const text = $('#agreement-text').textContent;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    a.download = `fair-return-${state.kind}-agreement.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    $('#copied').textContent = 'Downloaded.';
  }
  if (e.target.id === 'copy') {
    try {
      await navigator.clipboard.writeText($('#agreement-text').textContent);
      $('#copied').textContent = 'Copied.';
    } catch {
      $('#copied').textContent = 'Copy is blocked here. Select the text above instead.';
    }
  }
});
async function checkReturn(url, which = null) {
  const id = state.request;
  const agreed = state.agreed;
  state.ret = { loading: true, which };
  paintReturn();
  let out;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    out = await res.json();
  } catch {
    out = { mode: 'live', matched: false, refusal: { title: 'Fair Return could not check this', detail: 'The page could not reach its own server.', fix: 'Check your connection and try again.' } };
  }
  if (id !== state.request || agreed !== state.agreed) return; // the agreement on screen changed meanwhile
  state.ret = { ...out, which };
  paintReturn();
  status.textContent = out.matched ? 'Returned as agreed.' : `Not matched. ${out.refusal.title}.`;
}
function paintReturn() {
  const box = $('#ret-result');
  if (box) box.innerHTML = returnResult(state.receipt);
  slip.querySelectorAll('[data-sim]').forEach((b) => b.setAttribute('aria-pressed', String(state.ret?.which === b.dataset.sim)));
  slip.querySelectorAll('[data-dev]').forEach((b) => b.setAttribute('aria-pressed', String(state.ret?.which === b.dataset.dev)));
}
slip.addEventListener('submit', (e) => {
  if (e.target.id === 'sig-form') {
    e.preventDefault();
    const s = $('#sig-paste').value.trim();
    if (!s) return;
    return addSignature(s);
  }
  if (e.target.id !== 'ret-form') return;
  e.preventDefault();
  const ret = $('#ret').value.trim();
  const base = `orig=${encodeURIComponent(state.receipt.transfer.signature)}&lamports=${state.agreed.lamports}&cluster=${netOf()}`;
  checkReturn(ret ? `/api/return?${base}&ret=${encodeURIComponent(ret)}` : `/api/find-return?${base}`);
});
slip.addEventListener('change', (e) => {
  if (e.target.name === 'choice') {
    state.choice = e.target.value;
    render();
    slip.querySelector(`input[name="choice"][value="${state.choice}"]`)?.focus();
  }
});

$('#currency').addEventListener('change', (e) => {
  state.currency = e.target.value;
  try { localStorage.setItem('fr-currency', state.currency); } catch {}
  if (state.view.startsWith('refusal:') || (state.view === 'own' && !state.receipt)) return;
  load({ keep: true });
});

const themeBtn = $('#theme');
const paintTheme = () => { $('#theme-label').textContent = document.documentElement.dataset.theme === 'dark' ? 'Light' : 'Dark'; };
themeBtn.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('fr-theme', next); } catch {}
  paintTheme();
});
paintTheme();

async function loadRefusalList() {
  const box = $('#refusal-list');
  try {
    const list = await (await fetch('/api/refusals')).json();
    box.innerHTML = list.map((x) => `<button type="button" class="ghost" data-refusal="${esc(x.id)}" aria-pressed="false">${esc(x.label)}</button>`).join('');
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-refusal]');
      if (!b) return;
      setView(`refusal:${b.dataset.refusal}`, { focus: true });
      slip.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    });
  } catch {
    box.innerHTML = '<p class="quiet">The recorded examples could not be loaded.</p>';
  }
}

// ---------- start ----------
try { const c = localStorage.getItem('fr-currency'); if (CURRENCIES[c]) { state.currency = c; $('#currency').value = c; } } catch {}
const q = new URLSearchParams(location.search);
loadRefusalList();
try { state.simReturns = await (await fetch('/api/sample-returns')).json(); } catch {}
try {
  const rec = await (await fetch('/api/recorded-returns')).json();
  state.devnetReturns = rec.returns;
  if (rec.returns.length) {
    const tab = document.querySelector('.tabs [data-view="recorded"]');
    tab.hidden = false;
    tab.querySelector('small').textContent = CLUSTERS[rec.cluster].short.toLowerCase();
  }
} catch {}
if (q.get('sig')) {
  $('#sig').value = q.get('sig');
  const kind = KINDS[q.get('kind')] ? q.get('kind') : 'loan';
  document.querySelector(`#own input[name="kind"][value="${kind}"]`).checked = true;
  document.querySelector(`#own input[name="net"][value="${q.get('net') === 'devnet' ? 'devnet' : 'mainnet'}"]`).checked = true;
  setView('own', { link: { basis: q.get('basis'), amount: q.get('amount'), s1: q.get('s1'), s2: q.get('s2') } });
} else {
  const ex = q.get('example');
  setView(EXAMPLES.includes(ex) && (ex !== 'recorded' || state.devnetReturns.length) ? ex : 'loan');
}
