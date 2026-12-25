# Atelier accounts API

Cloudflare Worker + D1 behind the Atelier's sign-in (FEATURES.md F-12). Free tier is plenty.

## What it stores — and nothing else
| Data | Form |
|---|---|
| username | as typed, lowercase, public |
| password | never seen; HMAC(pepper, salt, PBKDF2-600k(password)) |
| recovery words | never seen; HMAC(pepper, salt, SHA-256(words)) |
| sign-in day | `YYYY-MM-DD` |
| saved creations | trait file names per category |
| PFP | which creation / which held Nuddie |
| wallet | only if the user verifies one (public on-chain anyway) |

No email, phone, IP address, user agent, cookies, analytics or logs (Workers observability off).
Abuse counters hold only a peppered HMAC and are deleted after their window.

## Security
- Browser stretches the password (PBKDF2-SHA256, 600 000 rounds, per-username salt); the server
  adds a random per-user salt and a secret pepper (HMAC-SHA256). Database alone is useless.
- Sessions: random 256-bit bearer tokens, only their SHA-256 stored, 60-day life.
- Per username + address: 10 wrong passwords → 15-minute block; 5 wrong recovery attempts → 1 hour.
  Also capped per address and per IPv6 /48.
- A username's sign-in never locks: past 20 wrong passwords in an hour (from anywhere) each attempt
  needs a proof-of-work. Recovery still locks for 1 hour after 50 wrong tries in a row.
- Sign-up is limited to 20 per hour per address; holdings lookups to 30 per 10 min per user + address.
- The accounts UI stays off when the page is framed by any site other than The Order.
- Sign-up needs a one-time proof-of-work (~1 s on a phone) instead of a CAPTCHA.
- Password change signs out other devices; recovery issues new words and signs out everywhere.
- CORS: browsers may only call it from https://atelier.nuddiesnwo.xyz.
- Wallet verify = Ed25519 signature over a Sign In With Solana style message (no transaction,
  5-min expiry, single-use nonce). The page signs nothing that differs from the expected text.
- Holdings via Helius DAS (`searchAssets`, collection
  2n6DteH5DVoWnQe6ZDNGiQeuK9e8Wcq3jBmaTQNywypm); a PFP from a Nuddie that
  leaves the wallet is cleared.

## Setup (once) — Toshi
1. **Cloudflare account** (free): dash.cloudflare.com/sign-up. Open **Workers & Pages** once and
   pick your workers.dev subdomain if asked.
2. **Account ID**: Workers & Pages overview → right sidebar "Account ID" → copy.
3. **API token**: My Profile → API Tokens → Create Token → **Create Custom Token** → permissions
   **Account · Workers Scripts · Edit** and **Account · D1 · Edit** (nothing else, no zone
   permissions) → Account Resources: Include → your account → Continue → Create → copy the token
   (shown once).
4. **(Optional) Helius key** for "My holdings": dashboard.helius.dev → sign up free → copy API key.
5. **GitHub** → https://github.com/jseandon1-droid/nuddies-atelier/settings/environments → New
   environment → `production` → Deployment branches and tags: Selected → add `main` → under
   Environment secrets add `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, (optional)
   `HELIUS_API_KEY`. Do not also keep them as repository secrets.
6. **Actions** tab → **Deploy accounts API** → Run workflow → main → Run. ~1 minute.
   The workflow creates the database, deploys, generates the pepper (first run only), and
   commits `api-config.json` with the API address — the site turns accounts on by itself.

Adding the Helius key later: add the secret, then run the workflow again.

## Never
- Never rotate or delete the `PEPPER` secret — every password would stop working.
- Never overwrite the site repo's `api-config.json` from the bundle (it holds the live address).

## Testing
```
npm test        # Node 22.13+; runs the Worker against an in-memory SQLite database
```
