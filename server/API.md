# CoreTools account API

The account server behind email sign-in and Premium. It runs as one
Cloudflare Worker (`server/`), with Neon Postgres for storage. The app's side
of this contract is `src/lib/premium/types.ts`; keep the two in step.

Base URL: the Worker's origin, e.g. `https://coretools-api.<you>.workers.dev`.
Every endpoint is under `/api/`. The same Worker serves the account page at
`/account/` and the admin portal at `/admin/`.

## Conventions

- Bodies are JSON (`Content-Type: application/json`); requests without it
  are refused with 415. Bodies over 16 KiB are refused with 413.
- Errors are `{"error": "<token>"}` with a stable token, plus
  `"retryAfter": <seconds>` on 429. Messages are the client's job.
- Emails are trimmed and lower-cased before anything else, everywhere.
  One email = one account.
- Times are ISO 8601 UTC strings.

### Authentication

A session comes from signing in with an emailed one-time code. Two ways to
present it:

| Client | How | Notes |
| --- | --- | --- |
| Desktop app (Rust), web app at `/app` | `Authorization: Bearer <token>` | Token returned by `verify-code`. |
| Account page and admin portal (same origin as the API) | `__Host-ct_session` cookie | `HttpOnly; Secure; SameSite=Strict; Path=/`. State-changing requests must also carry an `Origin` equal to the API's own origin. |

Cross-origin requests (the web app at `/app`) are allowed only from the
origins in `ALLOWED_ORIGINS`, never with credentials (cookies): they use the
bearer token.

Responses: 401 `unauthorized` without a valid session; 403 `forbidden` for
admin endpoints without admin rights; 403 `premium_required` for Premium
endpoints without active Premium.

## Endpoints

### `POST /api/auth/request-code`

```json
{ "email": "user@example.com" }
```

Mails a 6-digit code, valid 10 minutes. Always `200 {"sent": true}` for a
valid email, whether or not an account exists (accounts are created at the
first successful sign-in), so the endpoint doesn't reveal who has one.

Errors: 400 `invalid_email`; 429 `rate_limited` (5 codes per email per hour,
20 per IP per hour; IPv6 per /64), with `retryAfter` seconds and a
`Retry-After` header; 503 `email_unavailable` (the mail provider failed).

### `POST /api/auth/verify-code`

```json
{ "email": "user@example.com", "code": "123456", "client": "desktop" }
```

`client` is `desktop`, `web` or `portal`. Each code allows 5 attempts and
works once. On success it creates the account if needed and a session:

- `desktop` / `web`: `200 {"token": "ct_…", "expiresAt": "…", "email": "…"}`.
  Desktop sessions last 90 days, web 30 days.
- `portal`: `200 {"email": "…"}` and the session cookie (7 days).

Errors: 400 `invalid_email`, 400 `invalid_code` (wrong code, or none
pending), 400 `code_expired`, 429 `too_many_attempts` (this code is spent;
ask for a new one), 429 `rate_limited` (12 code entries per email per day,
30 per IP per hour, across all codes).

### `POST /api/auth/sign-out`

Ends the presented session. `204`. Clears the cookie for the portal.

### `GET /api/user/me`

```json
{ "email": "user@example.com", "name": null, "createdAt": "…", "admin": false }
```

### `GET /api/user/premium-status`

The Premium check. The app calls it whenever a Premium tool is opened.

```json
{
  "email": "user@example.com",
  "premium": true,
  "plan": "premium",
  "status": "active",
  "interval": "lifetime",
  "expiresAt": null,
  "purchaseDate": "2026-11-12T10:00:00.000Z",
  "pass": "eyJ2Ijox….T3Bh…"
}
```

- `premium` is true only when `premium_status = 'active'` and, for a
  time-limited plan, `premium_expires_at` is still in the future.
- `plan` is `"free"` whenever `premium` is false.
- `status`: `none`, `active`, `revoked`, or `expired` (time-limited plan
  past its end).
- `pass` is present only when `premium` is true: see below.

### `GET /api/premium/pass`

Premium-only (403 `premium_required` otherwise): `{"pass": "…"}`. The pattern
every future server-side Premium endpoint follows (`requirePremium`).

### `GET /api/plans`

Public. What's on sale and how to pay.

```json
{
  "currency": "USD",
  "plans": [
    { "id": "lifetime", "name": "Premium — Lifetime", "interval": "lifetime", "price": "29.00", "priceLabel": "$29.00 once" },
    { "id": "year", "name": "Premium — Yearly", "interval": "year", "price": "12.00", "priceLabel": "$12.00 / year" }
  ],
  "paymentMethods": [{ "label": "UPI", "details": "name@bank" }],
  "note": "Premium is turned on within 24 hours of your payment arriving.",
  "contact": "mailto:sales@example.com"
}
```

### `POST /api/billing/payment-requests`

Signed in. `{"plan": "lifetime" | "year" | "month"}` → `201`:

```json
{
  "reference": "CT-7F3K-9QXA",
  "plan": "lifetime",
  "amount": "29.00",
  "currency": "USD",
  "status": "pending",
  "createdAt": "…",
  "confirmedAt": null,
  "paymentMethods": [{ "label": "UPI", "details": "name@bank" }],
  "note": "…"
}
```

An open (`pending`) request for the same plan made in the last 7 days is
returned again (`200`) instead of a new one. Errors: 400
`plan_unavailable`; 429 `rate_limited` (10 requests per account per day).

### `GET /api/billing/payments`

Signed in. `{"payments": [PaymentRequest…]}`, newest first (at most 50).

## Admin (`/api/admin/*`)

Session + email listed in `ADMIN_EMAILS`. Every change is written to
`admin_actions`.

| Method | Path | Body / query | Does |
| --- | --- | --- | --- |
| GET | `/api/admin/stats` | | Counts: users, active Premium, pending payments. |
| GET | `/api/admin/users` | `?q=<email part>&filter=premium\|all\|revoked&limit=&offset=` | List and search users. |
| GET | `/api/admin/users/detail` | `?email=` | One user, their payments and the admin actions about them. |
| POST | `/api/admin/users/grant` | `{"email", "interval", "note", "months"?}` | Turn Premium on by hand (creates the account if needed). |
| POST | `/api/admin/users/revoke` | `{"email", "note"}` | Turn Premium off. |
| GET | `/api/admin/payments` | `?status=&q=&limit=&offset=` | Payment history. |
| POST | `/api/admin/payments/confirm` | `{"reference", "receivedAmount"?, "providerReference"?, "note"?}` | Money arrived: mark paid and turn Premium on. |
| POST | `/api/admin/payments/reject` | `{"reference", "note"?}` | Mark a pending request rejected. |
| POST | `/api/admin/payments/refund` | `{"reference", "note"?, "revoke": true}` | Record a refund; optionally revoke. |

Confirming extends a time-limited plan from the later of now and its
current end, so an early renewal loses no days. A lifetime payment clears the
end date.

## The Premium pass

A signed statement that lets the app treat Premium as active offline for a
while. Format (like a compact JWS, without the header):

```
pass = base64url(payload) + "." + base64url(signature)
signature = Ed25519(private key, ASCII bytes of base64url(payload))
```

base64url is RFC 4648 §5 without padding. The payload is UTF-8 JSON:

```json
{
  "v": 1,
  "uid": "8d2c…",
  "email": "user@example.com",
  "plan": "premium",
  "interval": "lifetime",
  "premiumUntil": null,
  "iat": 1763000000,
  "exp": 1765592000
}
```

- `iat` / `exp` are Unix seconds. `exp` = the earlier of `iat + 30 days` and
  `premiumUntil` (Unix seconds; null for lifetime).
- A client accepts a pass only if: the signature verifies with the public
  key built into it; `v` is 1; `email` equals the signed-in email; `iat` is
  no more than 5 minutes in the future; and now is before `exp`.
- The key pair: `PASS_SIGNING_KEY` (Worker secret, PKCS#8, base64) and the
  matching raw 32-byte public key, base64 (standard alphabet, padded), built
  into the desktop app as `CORETOOLS_PREMIUM_PUBKEY` and into the web app as
  `VITE_PREMIUM_PUBKEY`. `npm run keys` in `server/` makes a pair.

## Database

`server/migrations/0001_init.sql`. `users` and `payments` hold the fields
the spec names; `login_codes`, `sessions` and `admin_actions` back sign-in
and the audit trail.
