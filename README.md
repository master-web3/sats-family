# Play Games Earn Free Bitcoins

Six free browser games with a shared Bitcoin wallet. Play, earn Bitcoin, withdraw from 1,000 Bitcoin sats (manual processing, 1-48 hours). Real Bitcoin sats are funded only by ad / in-app-purchase revenue.

## Games
- `index.html` — hub / landing page
- `game.html` — Bitcoin Rush
- `merge-mania.html` — Merge Mania
- `block-rush.html` — Block Rush
- `sats-crush.html` — Bitcoin Crush (match-3)
- `boss-is-coming.html` — Boss Is Coming!
- `kitchen-chaos.html` — Kitchen Chaos
- `privacy.html` — privacy policy

Shared wallet/top-bar/offline/username code lives in one snippet, injected byte-identical into all 7 game pages. After editing the snippet (`~/workspace/games/sats-family-wallet-snippet.html` on the build machine), run `python3 reinject_snippet.py` to re-inject and verify.

Android APKs (hub + one per game) are built locally with `~/workspace/android-build/make_apk.sh` and are **not** in git (see `.gitignore`).

## Deploy to Netlify (new site)
Option A — GitHub (preferred):
1. Push this repo to GitHub (suggested repo name: `sats-family`).
2. Netlify → Add new site → Import from GitHub → pick the repo. Build settings come from `netlify.toml` (publish `.`, functions `netlify/functions`). No build command needed.
3. Set the environment variables below, then deploy.

Option B — drag & drop:
1. Netlify → Add new site → Deploy manually.
2. Drop `sats-family-netlify-deploy.zip` (site files only, no APKs/logs).
3. Set the environment variables below and redeploy so functions pick them up.

## Environment variables (Netlify → Site settings → Environment variables)
Names only — values live in Netlify / NOWPayments, never in this repo:
- `NOWPAYMENTS_API_KEY`
- `NOWPAYMENTS_IPN_SECRET`

`netlify/functions/` holds the NOWPayments payment/IPN/entitlement functions. (`functions/api/` is an older alternate-host copy, not used by Netlify.)

## Post-deploy checklist (after the new Netlify URL exists)
1. Replace `https://satsrush.netlify.app` with the new site URL in:
   - all 7 game pages (`API_BASE` — used by the APKs to reach the payment API)
   - `netlify/functions/create-invoice.js` and `netlify/functions/create-payment.js` (`SITE` constant)
   - then rebuild all 7 APKs so they point at the new API.
2. Monetag: add/verify the new domain in the Monetag dashboard (Vignette zone is already in the pages) so ads serve on the new URL.
3. NOWPayments: update the IPN callback URL to `https://<new-site>/.netlify/functions/ipn`.
4. Test end-to-end: open hub, play a game, daily claim (ad must show), open Upgrade panel, run one small real payment and confirm the unlock.
5. Update social bios / video descriptions with the new site link.

Note: player Bitcoin balances/usernames are stored in browser localStorage per origin, so balances on the old domain do not carry to the new one automatically.
