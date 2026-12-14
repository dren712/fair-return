# Fair Return — Consumer Apps
"You lent a friend 1 SOL. What do they owe you?" Reads a real Solana transfer, prices it with CoinGecko (then vs now),
shows three fair answers (same coins / same value / split), issues a Solana Pay request with memo `fair-return:<orig sig>`,
verifies the return on chain, refuses partial/wrong-token/wrong-recipient. Optional both-wallet signed terms (Wallet Standard signMessage).
- Run: `npm start` -> http://localhost:4173 (Node >= 20, no install). Tests: `npm test` (84 pass). Live: `npm run test:live`.
- Browser: `npm install && npx playwright install chromium && npm run test:browser` (34/35; see P1).
- Code: `server/`, `lib/`, `public/`, `fixtures/` (incl. `localnet.json` recorded on a local validator), `scripts/record-return.mjs`.
- Research: `../../reports/fair-return-competition-report.md`.

## P1 Fix desktop horizontal overflow in the recorded-return view (agreement text box after a return result) -> 35/35.
## P2 Docs: README + report for cluster switch, signed terms, localnet fixture, browser script; add `SOLANA_DEVNET_RPC_URL` to `.env.example`.
## P3 Devnet proof: `node scripts/record-return.mjs devnet`, fund the printed address at faucet.solana.com, finish the recording
   -> `fixtures/devnet.json` + replay test. Label clearly as devnet.
## P4 Review/regenerate `docs/screenshots/` deliberately; then video (<= 3 min).
