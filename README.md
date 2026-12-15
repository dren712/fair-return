# Fair Return

**You lent a friend 1 SOL. What do they owe you?**

The same 1 SOL, what it was worth that day, or halfway between? After a price move these are far apart, and "pay me back" does not say which one you meant. Fair Return reads the real transfer on Solana, shows the three answers side by side, writes a payment request for the one the two of you agree, and then checks on chain that it came back.

It is designed first for loans between friends, and also works for refunds and deposits. You can compare repayments without a wallet or sign-up. Wallet signatures are optional, and Fair Return never holds, sends or receives funds.

[Open the live calculator](https://fair-return-long-tail.vercel.app) · [View a settled devnet agreement](https://fair-return-long-tail.vercel.app/?sig=2rTbPygiBBAtRJEMhoStHhj5AgAnAmZzBrmC2GmP9V4DG8jkyW8G86BkRPefXPZqdDkAvqJAG7cAJhBSJBV4QDvJ&kind=loan&net=devnet)

Built for the CoinGecko × Superteam "Long Tail" hackathon, Consumer Apps track.

![Loan example](docs/screenshots/01-loan-desktop.png)

## What it does

1. **Evidence.** Paste the transaction signature of the original transfer (or use a built-in example, including a recorded test-network loan and returns). Switch between **Mainnet** (default) and **Devnet** when looking up your own transfer. The app reads finalized transactions from Solana and shows amount, time, sender, recipient, network, and an Explorer link.
2. **Three fair answers**, each in SOL and in your currency (USD, EUR, GBP, INR):
   - **Same coins**: the same SOL amount comes back.
   - **Same value**: SOL worth the original local-currency value at today's rate.
   - **Split the difference**: each side carries half of the price move.
3. **Agree & optionally sign.** Picking one fixes the amount in lamports. The agreement can be read, copied, downloaded, and shared as a link. On live transfers, both wallets (the original sender and recipient) can optionally sign the deterministic `Fair Return terms v1` text off-chain via Wallet Standard (`solana:signMessage`), or paste a signature, and verify both signatures in the browser (signing sends no transaction and moves no funds).
4. **Request.** A Solana Pay transfer request (QR and link) for the agreed amount, paid to the original sender, with the memo `fair-return:<original signature>`. It opens in the payer's own wallet.
5. **Check the return.** Paste the return signature, or let the app look for the memo in the latest 50 finalized transactions of the wallet that is owed. It matches only when the return reached the right wallet, covers the agreed amount, and carries the memo. The built-in recorded test-network example (`fixtures/localnet.json`) also replays a real 0.10 SOL loan and three real returns (exact with memo, 0.04 SOL partial, and wrong recipient) through the same checker.

## Architecture

The browser compares repayment amounts and checks any optional signatures. The server reads finalized transfers from Solana and prices from CoinGecko; provider credentials stay on that server. The separate devnet program records a repayment choice and can settle it when the borrower sends the agreed amount. The browser calculator does not need the program to make a comparison.

## Run it

Needs Node.js 20 or newer. There are no dependencies to install.

```bash
cp .env.example .env   # optional; the app runs without it
npm start              # http://localhost:4173
npm test               # offline tests
npm run test:live      # one real lookup against Solana and CoinGecko
```

Optional browser suite (drives 35 scenarios in Chromium, including live Solana/CoinGecko lookups for the own-transfer checks, and regenerates `docs/screenshots/`):

```bash
npm install
npx playwright install chromium
npm run test:browser
```

Pass a substring to `npm run test:browser <filter>` to run matching scenarios, or set `FAIR_RETURN_CDP=http://localhost:9222` to attach to an existing Chrome instance.

To record a real test-network loan and three returns (correct, partial, wrong recipient) using throwaway keypairs stored in your OS temp directory:

```bash
node scripts/record-return.mjs          # devnet -> fixtures/devnet.json
node scripts/record-return.mjs local    # local solana-test-validator (127.0.0.1:8899) -> fixtures/localnet.json
```

`.env` is not read automatically. To use it: `node --env-file=.env server/index.js`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4173` | Local port |
| `SOLANA_RPC_URL` | `https://api.mainnet-beta.solana.com` | Any mainnet RPC |
| `SOLANA_DEVNET_RPC_URL` | `https://api.devnet.solana.com` | Any devnet RPC (used when Devnet is selected) |
| `COINGECKO_API_KEY` | empty | Optional. Sent only from the server, never to the browser |
| `COINGECKO_API_PLAN` | `pro` when keyed | Set `demo` only for a Demo key. The Pro host lifts the 365-day public history limit |

### Vercel

Import this repository with the Other preset. `vercel.json` serves the app and read-only API together. Add the optional variables from `.env.example` as server-side project environment variables; use a full HTTPS URL for any custom Solana RPC.

## How CoinGecko API is used

CoinGecko is the only price source; without it there is no comparison.

| Endpoint | Used for |
| --- | --- |
| `GET /api/v3/coins/solana/market_chart/range` | The SOL price at the time of the original transfer. The closest sample is used and its resolution (5-minute, hourly or daily) and distance from the transfer are shown. A sample more than one hour away is refused. |
| `GET /api/v3/simple/price` (`include_last_updated_at=true`) | Today's SOL price. Older than 15 minutes is refused as stale. |

The app works without a key. The public API serves history for the last 365 days only, so older transfers are refused with that reason rather than estimated. With a server-side `COINGECKO_API_KEY`, requests default to `pro-api.coingecko.com/api/v3` with the `x-cg-pro-api-key` header. Set `COINGECKO_API_PLAN=demo` to use `api.coingecko.com/api/v3` with `x-cg-demo-api-key`. "Price data by CoinGecko" is shown in the footer and in every agreement.

## Solana integration

| Call | Used for |
| --- | --- |
| `getTransaction` (finalized, `jsonParsed`) | Reads the original transfer and the return from Mainnet (`SOLANA_RPC_URL`) or Devnet (`SOLANA_DEVNET_RPC_URL`). Only a successful transaction with exactly one native SOL transfer whose amount matches the wallets' balance changes is accepted. |
| `getSignaturesForAddress` (finalized, limit 50) | Finds a return by its memo in the recent history of the wallet that is owed. |
| Solana Pay transfer request | `solana:<recipient>?amount=<SOL>&label=…&message=…&memo=fair-return:<original signature>` |
| Wallet Standard (`standard:connect`, `solana:signMessage`) | Optional off-chain signing of the deterministic `Fair Return terms v1` message by the original sender and recipient. Verified client-side with WebCrypto Ed25519 (refusing weak small-order keys, non-canonical encodings, and edited terms). Sends no transaction. |

The chain proves that SOL moved between two wallets. It does not prove why. The app says so.

### On-chain loan agreements (Devnet)

The Anchor program in `programs/fair-return` stores one agreement account (PDA) per lender, borrower and original transfer signature. The lender calls `record_agreement` to save the principal, repayment choice, exact SOL amount and both USD-per-SOL prices. The borrower signs `accept_agreement`, then signs `settle` to send the agreed amount directly to the lender and mark the agreement **Settled** in the same transaction. It cannot settle twice. There is no escrow.

The program records what the parties signed; it cannot independently prove the original transfer or fetch CoinGecko prices. For an own-transfer loan receipt on Devnet, the app looks for a finalized agreement matching the verified transfer signature, wallets and principal. This is a separate read-only panel: the CoinGecko quote, off-chain signatures and Solana Pay request do not write to the program or settle the PDA. No Mainnet program deployment is used.

**Live Devnet demo:** [Open the settled receipt](https://fair-return-long-tail.vercel.app/?sig=2rTbPygiBBAtRJEMhoStHhj5AgAnAmZzBrmC2GmP9V4DG8jkyW8G86BkRPefXPZqdDkAvqJAG7cAJhBSJBV4QDvJ&kind=loan&net=devnet). The test wallets agreed to and repaid **0.03 Devnet SOL** (same SOL).

- Program ID: [`6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu`](https://solscan.io/account/6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu?cluster=devnet) · [deployment transaction](https://solscan.io/tx/4XvkBErSZJ3HzvxeHWEmGh7brasvXq6qHCq6kDebWiYNM3f4y2uaDxPzrBm7nEmK1BctiH8azFixVCvb6fwwQEio?cluster=devnet)
- [Agreement account](https://solscan.io/account/rZaJh8RpiG2EHSGESb7tzBYbgLd25b6UdFXANce5mSF?cluster=devnet) · [record](https://solscan.io/tx/2NyeXwPczTKLdBZDQPntod6YEUhULVDcEMdxE8uYeZKxCqa95txa2SLfu6RrueZKtvqhkapuPN7UPM75MGDxiwdp?cluster=devnet) → [accept](https://solscan.io/tx/mQgefUq7FsxrVkoHWosewsraewfuRYmey95zC3277xptFWkJP5N9YmsuzmvJwq63mBQ9WDe3CWnWYjWqPi5iAcD?cluster=devnet) → [settle](https://solscan.io/tx/2HResMFxjKkGkBvvbEbDXdSUVJ3iieqTe5HHoPCN1gth5JhpqE7VjZA7hArRbFtvA8Z6H5JvvxQtcVEn1gzu6i9L?cluster=devnet)

The deployed binary was built with `cargo build-sbf --tools-version v1.54 --arch v3 -- --locked` and uploaded with Agave 4.5.0-rc.1. Devnet requires SBPF v3 or newer for fresh deployments; the local commands below test the same program source.

Run the integration suite against an Agave local validator (Node 20+ and Agave 3.1.11, including `cargo-build-sbf`):

```sh
npm ci --prefix tests/anchor
cargo build-sbf -- --locked
solana-test-validator --bind-address 127.0.0.1 --ledger target/agreement-test-ledger --reset \
  --bpf-program 6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu target/deploy/fair_return.so
# In a second terminal:
npm --prefix tests/anchor run check
```

### Mainnet fork

This is a **local Agave validator seeded with snapshots of two real mainnet wallet accounts**, not a deployment or transaction on mainnet. We used [this finalized 1 SOL System Program transfer](https://solscan.io/tx/4qX6wauE9XbQwAKe6Q2KKoRf4FpQKYEhoWg1KWx1gndQYoB4KJ5QVm1qEufabsYhzpAyELGeCKxsmD82rbDuJFWQ) at slot 481907327 (2026-12-15 18:30:06 UTC). The demo verifies both cloned accounts are present, then uses fresh local signing wallets. It records the real transfer signature and principal as a reference; the real wallets did not agree to or pay this loan.

The recorded CoinGecko marks were **$55.96322918/SOL** at 18:30:00 UTC (six seconds before the original transfer) and **$55.95/SOL** at 20:56:23 UTC on December 15, 2026. Fair Return’s halfway quote was **1.000178731 SOL**. See [the pinned public inputs](tests/anchor/mainnet-reference.json).

After installing the test dependencies and building the local SBF binary above, set `SOLANA_RPC_URL` to a mainnet RPC URL (we used Helius), stop any other local validator, and run:

```sh
solana-test-validator --bind-address 127.0.0.1 --url "$SOLANA_RPC_URL" \
  --clone 7y4whZmw388w1ggjToDLSBLv47drw5SUXcLk6jtmwixd \
  --clone 29UqxHhQDiWNfoZBe2PnKCjEYrjFVfU42vs3DK3oiYc9 \
  --ledger target/mainnet-fork-ledger --reset \
  --bpf-program 6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu target/deploy/fair_return.so
# In a second terminal:
npm --prefix tests/anchor run check
node tests/anchor/demo.mjs fork
```

The integration suite passed. Demo output (local signatures; not public explorer transactions):

```text
Agreement  EcD2s611sFbWjeM2Z98LMJtAmNkGFksLcadrwVjHLwE7
Recorded   37m2QXr8jGgiSsVFLCDGZ8UcbQWMCLpYRhG7zmDWrQdSRmHiMdkzY3mmC7KprW5Q3Qww4hbGDs7zQqFDn8NZDRo2
Accepted   4UvB58meftkRhuMYD7Sm3BqAey8ur9rkYE9ck2sTfUifFcnjTnw1LbWp4xjCWjMCcLWPnKGqxfrAQuMEA3U4Tk95
Settled    4Pooy5fZgDCxWXoxNiRwCRNJUC6hHKzVMsfpELpAgZCwwBp45NH6kLVtPxuGamADNmuztk3VKkeQUhttbn84PTPh
Status     Settled; 1000178731 lamports repaid (local test SOL)
```

## Data states

Every number carries its state on screen.

| Label | Meaning |
| --- | --- |
| Sample | A recorded public mainnet transfer standing in for a loan, refund or deposit. The wallets belong to strangers, so no payable request is produced. |
| Live | Read from Solana or CoinGecko just now. |
| Recorded | A value saved with the sample (or test-network fixture in `fixtures/localnet.json`), used when CoinGecko cannot be reached or for replaying recorded test-validator transactions. Never used for your own transfer. |
| Devnet / Local validator | Test-network SOL with no real value; prices shown are those of real SOL. `local` recordings cannot be looked up live and have no public Explorer link. |
| Simulation | A "what if" price, or a made-up return on the sample path. Simulated returns go through the real checker but were never sent. An amount cannot be agreed on a simulated price. |

## What it refuses

The app gives a reason instead of a number when:

- the signature is malformed, not found, or not finalized
- the transaction failed
- it is a token transfer, not SOL
- it holds several SOL transfers, or the amount does not match the balance changes
- the transfer is older than the public 365-day price history
- no CoinGecko sample lies within one hour of the transfer
- today's price is unavailable or older than 15 minutes

A return is not matched when it is partial (the shortfall is shown), went to another wallet, was made in a token, has no memo or a memo for another transfer, failed, predates the original, or is the original transaction itself.

## Layout

```
server/index.js          HTTP server and read-only JSON API
server/adapters.js       Solana RPC (mainnet/devnet) and CoinGecko calls, caching, timeouts
server/receipt.js        Builds receipts; return checks; recorded test-network replay
lib/refund.js            The three calculations (BigInt, no floats)
lib/transfer.js          Classifies a Solana transaction
lib/marks.js             Picks and validates price samples
lib/request.js           Solana Pay request, memo, return verification
lib/agreement.js         Agreement text
lib/cluster.js           Cluster definitions (mainnet, devnet, local) and Explorer URLs
lib/terms.js             Deterministic terms text and Ed25519 signature verification
lib/base58.js            Base58 encode/decode
public/                  Page, styles, fonts, QR generator, Wallet Standard helper (wallets.js)
fixtures/                Recorded mainnet samples, refusals, and local validator loan/returns (localnet.json)
scripts/                 live-check.mjs, browser-check.mjs, record-return.mjs, archive.mjs
tests/                   node:test suites (84 tests)
```

## Nearby projects

No public project was found that compares token amount against local value for a past Solana transfer. The closest:

- **LinkLock** (`GGGODLIN/linklock`): locks a rate *before* a payment. Fair Return starts from a transfer that already happened.
- **NetArrival stablecoin refund calculator**: typed numbers, no chain evidence, no Solana.
- **rateio** (`alangustavo/rateio`): a Solana group kitty using CoinGecko historic values; no choice of basis, no request, no return check.

## Limits

- Native SOL only. Token transfers are refused.
- Network fees are left out of every amount.
- The agreement is plain text (optionally accompanied by off-chain Wallet Standard `solana:signMessage` signatures over `Fair Return terms v1`, verified client-side). It is not a legal contract, a ruling, or legal, tax or financial advice.
- A shared link carries the agreed amount (and any `s1`/`s2` term signatures) in the URL; anyone editing the link changes what the page shows (and invalidates term signatures). The downloaded agreement is the record.
- The public Solana RPC and CoinGecko API are rate limited.
- Not yet tested: a real mainnet return paid from a mobile wallet app through the generated `solana:` request (browser tests use generated Wallet Standard keys in Chromium, and `fixtures/localnet.json` replays real transactions from a local test validator), screen readers, Safari and Firefox.

## Credits

Price data by [CoinGecko](https://www.coingecko.com). Fonts: Newsreader and Instrument Sans (SIL OFL, licences in `public/fonts`). QR generator: `qrcode-generator` by Kazuhiko Arase (MIT). Code: MIT.
