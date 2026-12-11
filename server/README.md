# CoreTools account server

Email sign-in and Premium for CoreTools, with no license keys. One Cloudflare
Worker serves:

- **the API** (`/api/…`): sign-in codes, sessions, the Premium check, payment
  requests and the admin API — contract in [API.md](./API.md);
- **the account page** (`/account/`): sign in, see Premium, start a payment,
  payment history;
- **the admin portal** (`/admin/`): confirm payments, find users, grant and
  revoke Premium, payment history, audit trail.

Storage is Neon Postgres ([migrations/](./migrations/)). Sign-in codes go out
through Brevo or Resend. All of it runs on free tiers, and nothing charges
per sale: payments are made **directly to you** (bank transfer, UPI, PayPal…)
and you confirm them in the admin portal.

## How a sale works

1. In CoreTools, a signed-in user opens a Premium tool, picks a plan and
   gets a reference like `CT-7F3K-9QXA` plus your payment details.
2. They pay you and put the reference in the payment's note.
3. You open `/admin/` → **Pending payments**, find the reference, click
   **Payment received…**, optionally note their transaction id, and confirm.
4. Premium is on for that email immediately. The app unlocks at its next
   check: within a minute while the buyer's payment screen is open, or
   whenever they next open a Premium tool. There's nothing for them to type.

A payment that never arrives: **Not received**. A refund: open the user,
**Refunded…** on the payment (and choose whether to revoke). A gift, a tester
or money that came without a request: **Users → Grant Premium to an email**.

## One-time setup (about 30 minutes)

You need Node 24 and free accounts at Cloudflare, Neon and Brevo (or Resend).

```bash
cd server
npm ci
```

### 1. Database (Neon)

Create a project at <https://neon.tech> (free plan) and copy its connection
string (Dashboard → Connect). Then create the tables:

```bash
DATABASE_URL='postgresql://…' npm run migrate
```

Run it again after pulling a change that adds a file to `migrations/`
(for example `0002_rate_limits.sql`): it applies only what's new. Deploy
the Worker after migrating, never before.

### 2. Email (Brevo or Resend)

- **Brevo** (300 emails/day free; no domain needed): sign up, verify the
  sender address you'll send from (Senders & IPs → Senders), and create an
  API key (SMTP & API → API keys). Use `EMAIL_PROVIDER=brevo`.
- **Resend** (3,000/month free): needs a domain you own, verified in Resend.
  Use `EMAIL_PROVIDER=resend`.

### 3. The pass-signing key

```bash
npm run keys
```

It writes the private key to `pass-signing-key.secret.txt` (git-ignored)
and prints the public key. Keep both: the private key goes into the Worker
below, the public key into the app builds (step 6). Keep a copy of the
private key in your password manager, then delete the file.

### 4. Settings (`wrangler.jsonc` → `vars`)

| Setting | Example | What it does |
| --- | --- | --- |
| `EMAIL_PROVIDER` | `brevo` | `brevo` or `resend`. |
| `EMAIL_FROM` | `codes@yourdomain.com` | The (verified) sender address. |
| `PLAN_PRICES` | `lifetime=29,year=12,month=2` | What's on sale; leave a plan out to not offer it. |
| `PLAN_CURRENCY` | `USD` | ISO code, e.g. `INR`, `EUR`. |
| `PAYMENT_METHODS` | `[{"label":"UPI","details":"you@bank"},{"label":"PayPal","details":"paypal.me/you","url":"https://paypal.me/you"}]` | How buyers pay you. `url` must be https. |
| `PAYMENT_NOTE` | `Premium turns on within 24 hours…` | Shown with the payment details. |
| `ALLOWED_ORIGINS` | `https://coretools-chi.vercel.app` | Where the web app runs (CORS). |
| `SALES_CONTACT` | `mailto:you@example.com` | For team / enterprise enquiries; empty hides it. |

### 5. Secrets and deploy (Cloudflare)

```bash
npx wrangler login
npx wrangler secret put DATABASE_URL          # the Neon connection string
npx wrangler secret put PASS_SIGNING_KEY < pass-signing-key.secret.txt
npx wrangler secret put CODE_PEPPER           # 32+ random characters, e.g. from:
                                              #   node -e "console.log(crypto.randomBytes(32).toString('base64url'))"
npx wrangler secret put BREVO_API_KEY         # or RESEND_API_KEY
npx wrangler secret put ADMIN_EMAILS          # your email; comma-separate several
npm run deploy
```

`deploy` prints the Worker's address, e.g.
`https://coretools-api.<your-subdomain>.workers.dev`. Open `/admin/` there and
sign in with an admin email to check it works.

### 6. Point the apps at it

- **Desktop builds** — GitHub → Settings → Secrets and variables → Actions →
  **Variables**: `CORETOOLS_ACCOUNT_API` = the Worker's address,
  `CORETOOLS_PREMIUM_PUBKEY` = the public key. (`release.yml` passes them to
  the build.)
- **Web app** — Vercel → Project → Settings → Environment Variables
  (Production): `VITE_ACCOUNT_API` and `VITE_PREMIUM_PUBKEY`, same values.
- **`vercel.json`** — add the Worker's address to `connect-src` in the
  `/app/:path*` Content-Security-Policy. The web build refuses to deploy until
  you do (`scripts/build-web.mjs`).

Builds without `CORETOOLS_ACCOUNT_API` / `VITE_ACCOUNT_API` have no sign-in,
and their Premium tools stay locked.

## Day to day

- **Change prices:** edit `PLAN_PRICES`, `npm run deploy`. Open payment
  requests keep the price they were made at.
- **Rotate the pass key:** `npm run keys -- --force`, update the secret and
  both app variables, redeploy and release. Old passes stop working; apps
  that are online get a new one at their next check.
- **Logs:** Cloudflare dashboard → Workers → coretools-api → Logs. Errors are
  logged by kind only; no emails, codes or tokens.
- **Clean-up** of spent codes and old sessions runs daily (cron in
  `wrangler.jsonc`).

## Local development

```bash
npm run dev:local
```

Runs the same API and pages on <http://localhost:8787> with nothing to set up:
PGlite (Postgres in WebAssembly) in `.local-db/`, sign-in codes printed in the
terminal, `admin@example.com` as admin (`ADMIN_EMAILS=…` to change). Then, in
the repository root:

```bash
VITE_ACCOUNT_API=http://localhost:8787 npx vite --port 1421
```

(`ALLOWED_ORIGINS` for the local server already includes ports 1420, 1421
and 4180.) To work on a Premium tool without any server,
`VITE_PREMIUM_DEV_UNLOCK=1 npm run dev` unlocks Premium in the dev server
only — production builds don't contain that switch.

`npm test` runs the API against PGlite: the real handlers and SQL.
`npm run check` type-checks the Worker (Web APIs only) and the tests.

## Limits worth knowing

- **Free tiers:** Workers 100,000 requests/day; Neon 0.5 GB; Brevo 300
  emails/day; Resend 100/day and 3,000/month.
- **Local gates can be removed from source.** The Premium tools run on the
  user's device and CoreTools is MIT-licensed, so someone who builds it
  themselves can take the gate out. The check protects the official builds;
  only server-side features can be enforced.
- **Revocation reaches offline devices late:** at most 30 days (the pass
  lifetime) for a device that never goes online.

## Later: a payment provider, team plans

The `payments.provider` column is there for it. A provider (Stripe, Paddle,
Lemon Squeezy…) is one more route, `POST /api/webhooks/<provider>`: verify
the webhook's signature, record the payment with the provider's name and
reference, and run the same activation as `confirmPayment` in
[src/admin.ts](./src/admin.ts). Monthly and yearly plans already extend from
the current end date. `plan_type` already allows `team` and `enterprise`;
seats need a `teams` table and membership, which don't exist yet.
