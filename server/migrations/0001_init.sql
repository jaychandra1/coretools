-- CoreTools accounts: email sign-in, Premium entitlements, manual payments.
-- Applied by scripts/migrate.mjs (Neon) and by the tests (PGlite).

-- One row per person. The email is the identity: stored trimmed and
-- lower-cased, unique. Premium is on when premium_status = 'active' and, for
-- a time-limited plan, premium_expires_at is still ahead.
create table users (
  id uuid primary key default gen_random_uuid(),
  name text check (name is null or length(name) <= 120),
  email text not null unique
    check (email = lower(btrim(email)) and length(email) between 3 and 254),
  premium_status text not null default 'none'
    check (premium_status in ('none', 'active', 'revoked')),
  plan_type text not null default 'free'
    check (plan_type in ('free', 'premium', 'team', 'enterprise')),
  -- What the current Premium was bought as; null while never Premium.
  billing_interval text
    check (billing_interval in ('lifetime', 'year', 'month')),
  purchase_date timestamptz,
  -- End of a monthly or yearly plan; null = lifetime (or not Premium).
  premium_expires_at timestamptz,
  -- The payment (or manual grant) that last turned Premium on.
  payment_reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index users_premium_idx on users (premium_status, premium_expires_at);

-- Every payment, from the request the buyer makes in the app to the owner
-- confirming the money arrived. provider is 'manual' today; a payment
-- provider added later writes its own name and reference.
create table payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users (id) on delete set null,
  email text not null check (email = lower(btrim(email))),
  amount numeric(12, 2) not null check (amount >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider text not null default 'manual' check (length(provider) <= 40),
  -- Ours: CT-XXXX-XXXX, which the buyer quotes with the payment.
  payment_reference text not null unique,
  -- The bank's / UPI's / PayPal's own transaction id, noted on confirmation.
  provider_reference text check (provider_reference is null or length(provider_reference) <= 200),
  payment_status text not null default 'pending'
    check (payment_status in ('pending', 'paid', 'rejected', 'canceled', 'refunded')),
  plan_type text not null default 'premium'
    check (plan_type in ('premium', 'team', 'enterprise')),
  billing_interval text not null
    check (billing_interval in ('lifetime', 'year', 'month')),
  note text check (note is null or length(note) <= 1000),
  confirmed_by text,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index payments_email_idx on payments (email, created_at desc);
create index payments_user_idx on payments (user_id, created_at desc);
create index payments_status_idx on payments (payment_status, created_at desc);

-- One-time sign-in codes. Only an HMAC of the code is kept; a code works
-- once, for 10 minutes, with at most 5 attempts.
create table login_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  code_hash text not null,
  ip text,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index login_codes_email_idx on login_codes (email, created_at desc);
create index login_codes_ip_idx on login_codes (ip, created_at desc);

-- Signed-in sessions. Only the SHA-256 of the token is kept.
create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null unique,
  client text not null check (client in ('desktop', 'web', 'portal')),
  ip text,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index sessions_user_idx on sessions (user_id);

-- What admins did, for the audit trail.
create table admin_actions (
  id bigint generated always as identity primary key,
  admin_email text not null,
  action text not null,
  target_email text,
  payment_reference text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index admin_actions_target_idx on admin_actions (target_email, created_at desc);
