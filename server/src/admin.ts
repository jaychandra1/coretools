/**
 * The admin API behind /admin/: find users, grant and revoke Premium, and
 * confirm the manual payments that turn it on.
 *
 * Only portal sessions (the HttpOnly cookie, same-origin requests) whose
 * email is in ADMIN_EMAILS get in: an app's bearer token, even an admin's,
 * can't reach these endpoints. Every change is one statement together with
 * its admin_actions row, so the audit trail can't miss a change.
 */

import { authenticate, normalizeEmail, type Session } from "./auth.js";
import { PAYMENT_COLUMNS } from "./billing.js";
import type { Ctx } from "./context.js";
import { entitlementOf } from "./entitlements.js";
import { HttpError, field, json, readJson, toIso } from "./http.js";
import type { BillingInterval, PaymentRow, UserRow } from "./types.js";

async function requireAdmin(ctx: Ctx): Promise<Session> {
  const session = await authenticate(ctx);
  if (session.client !== "portal" || !ctx.config.admins.has(session.user.email)) {
    throw new HttpError(403, "forbidden");
  }
  return session;
}

function userView(user: UserRow & { pending_payments?: number }) {
  const entitlement = entitlementOf(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    premium: entitlement.premium,
    status: entitlement.status,
    plan: user.plan_type,
    interval: user.billing_interval,
    purchaseDate: toIso(user.purchase_date),
    expiresAt: toIso(user.premium_expires_at),
    paymentReference: user.payment_reference,
    createdAt: toIso(user.created_at),
    pendingPayments: user.pending_payments ?? 0,
  };
}

function paymentView(row: PaymentRow) {
  return {
    reference: row.payment_reference,
    email: row.email,
    amount: Number(row.amount).toFixed(2),
    currency: row.currency,
    provider: row.provider,
    providerReference: row.provider_reference,
    status: row.payment_status,
    plan: row.billing_interval,
    note: row.note,
    confirmedBy: row.confirmed_by,
    confirmedAt: toIso(row.confirmed_at),
    createdAt: toIso(row.created_at),
  };
}

function page(url: URL): { limit: number; offset: number } {
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const offset = Math.min(100_000, Math.max(0, Number(url.searchParams.get("offset")) || 0));
  return { limit, offset };
}

/** A search term for LIKE, with its wildcards taken literally. */
function likeTerm(value: string): string {
  return value.trim().toLowerCase().slice(0, 254).replace(/[\\%_]/g, (c) => `\\${c}`);
}

function parseInterval(value: string): BillingInterval {
  if (value === "lifetime" || value === "year" || value === "month") return value;
  throw new HttpError(400, "invalid_interval");
}

function parseAmount(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  const text = String(value).trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) throw new HttpError(400, "invalid_amount");
  return Number(text).toFixed(2);
}

function parseReference(body: Record<string, unknown>): string {
  const reference = field(body, "reference", 40).toUpperCase();
  if (!/^CT-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(reference)) throw new HttpError(400, "invalid_reference");
  return reference;
}

/** GET /api/admin/stats */
export async function stats(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const [row] = await ctx.db.query(
    `select
       (select count(*)::int from users) as users,
       (select count(*)::int from users
         where premium_status = 'active'
           and (premium_expires_at is null or premium_expires_at > now())) as premium,
       (select count(*)::int from payments where payment_status = 'pending') as pending`,
  );
  return json(200, row);
}

/** GET /api/admin/users?q=&filter=premium|all|revoked|expired */
export async function listUsers(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const q = likeTerm(ctx.url.searchParams.get("q") ?? "");
  const filter = ctx.url.searchParams.get("filter") ?? "all";
  if (!["all", "premium", "revoked", "expired"].includes(filter)) {
    throw new HttpError(400, "invalid_filter");
  }
  const { limit, offset } = page(ctx.url);
  const where = `($1 = '' or u.email like '%' || $1 || '%' escape '\\')
    and case $2
      when 'premium' then u.premium_status = 'active'
        and (u.premium_expires_at is null or u.premium_expires_at > now())
      when 'revoked' then u.premium_status = 'revoked'
      when 'expired' then u.premium_status = 'active' and u.premium_expires_at <= now()
      else true
    end`;
  const rows = await ctx.db.query<UserRow & { pending_payments: number }>(
    `select u.*,
            (select count(*)::int from payments p
              where p.user_id = u.id and p.payment_status = 'pending') as pending_payments
       from users u
      where ${where}
      order by u.created_at desc
      limit $3 offset $4`,
    [q, filter, limit, offset],
  );
  const [total] = await ctx.db.query<{ count: number }>(
    `select count(*)::int as count from users u where ${where}`,
    [q, filter],
  );
  return json(200, { users: rows.map(userView), total: total!.count, limit, offset });
}

/** GET /api/admin/users/detail?email= */
export async function userDetail(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const email = normalizeEmail(ctx.url.searchParams.get("email") ?? "");
  const [user] = await ctx.db.query<UserRow>(`select * from users where email = $1`, [email]);
  if (!user) throw new HttpError(404, "not_found");
  const payments = await ctx.db.query<PaymentRow>(
    `select ${PAYMENT_COLUMNS} from payments
      where user_id = $1 or email = $2
      order by created_at desc limit 100`,
    [user.id, email],
  );
  const actions = await ctx.db.query<{
    admin_email: string;
    action: string;
    payment_reference: string | null;
    details: unknown;
    created_at: Date | string;
  }>(
    `select admin_email, action, payment_reference, details, created_at
       from admin_actions where target_email = $1
      order by created_at desc limit 100`,
    [email],
  );
  return json(200, {
    user: userView(user),
    payments: payments.map(paymentView),
    actions: actions.map((a) => ({
      admin: a.admin_email,
      action: a.action,
      reference: a.payment_reference,
      details: a.details,
      at: toIso(a.created_at),
    })),
  });
}

/**
 * POST /api/admin/users/grant {email, interval, months?, note}
 * Turns Premium on by hand: a lifetime grant, or months of a time-limited
 * plan added to what's left of the current one. Like a confirmed payment,
 * it never shortens an active lifetime Premium: to end one, revoke it.
 */
export async function grant(ctx: Ctx): Promise<Response> {
  const { user: admin } = await requireAdmin(ctx);
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  const interval = parseInterval(field(body, "interval", 20));
  const note = field(body, "note", 1000);
  let months = 0;
  if (interval !== "lifetime") {
    months = body.months === undefined || body.months === "" ? (interval === "year" ? 12 : 1) : Number(body.months);
    if (!Number.isInteger(months) || months < 1 || months > 120) throw new HttpError(400, "invalid_months");
  }

  // Create the account first if needed: a statement's CTEs can't update a
  // row another CTE of the same statement inserted.
  await ctx.db.query(`insert into users (email) values ($1) on conflict (email) do nothing`, [email]);
  const [user] = await ctx.db.query<UserRow>(
    `with before as (
       select premium_status, billing_interval, premium_expires_at from users where email = $1
     ), g as (
       update users set
         premium_status = 'active',
         plan_type = 'premium',
         billing_interval = case
           when premium_status = 'active' and billing_interval = 'lifetime'
                and premium_expires_at is null then 'lifetime'
           else $2 end,
         purchase_date = now(),
         premium_expires_at = case
           when $2 = 'lifetime' then null
           when premium_status = 'active' and billing_interval = 'lifetime'
                and premium_expires_at is null then null
           else greatest(now(), coalesce(case when premium_status = 'active' then premium_expires_at end, now()))
             + make_interval(months => $3) end,
         payment_reference = 'manual-grant',
         updated_at = now()
       where email = $1
       returning *
     ), a as (
       insert into admin_actions (admin_email, action, target_email, details)
       select $4, 'grant', g.email,
              jsonb_build_object('interval', $2::text, 'months', $3::int, 'note', $5::text,
                                 'before', (select to_jsonb(before) from before))
         from g
     )
     select * from g`,
    [email, interval, months, admin.email, note],
  );
  return json(200, { user: userView(user!) });
}

/** POST /api/admin/users/revoke {email, note} */
export async function revoke(ctx: Ctx): Promise<Response> {
  const { user: admin } = await requireAdmin(ctx);
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  const note = field(body, "note", 1000);
  const [user] = await ctx.db.query<UserRow>(
    `with before as (
       select premium_status, billing_interval, premium_expires_at from users where email = $1
     ), r as (
       update users set premium_status = 'revoked', plan_type = 'free', updated_at = now()
        where email = $1
       returning *
     ), a as (
       insert into admin_actions (admin_email, action, target_email, details)
       select $2, 'revoke', r.email,
              jsonb_build_object('note', $3::text, 'before', (select to_jsonb(before) from before))
         from r
     )
     select * from r`,
    [email, admin.email, note],
  );
  if (!user) throw new HttpError(404, "not_found");
  return json(200, { user: userView(user) });
}

/** GET /api/admin/payments?status=&q= */
export async function listAllPayments(ctx: Ctx): Promise<Response> {
  await requireAdmin(ctx);
  const status = ctx.url.searchParams.get("status") ?? "";
  if (status && !["pending", "paid", "rejected", "canceled", "refunded"].includes(status)) {
    throw new HttpError(400, "invalid_status");
  }
  const q = likeTerm(ctx.url.searchParams.get("q") ?? "");
  const { limit, offset } = page(ctx.url);
  const rows = await ctx.db.query<PaymentRow>(
    `select ${PAYMENT_COLUMNS} from payments
      where ($1 = '' or payment_status = $1)
        and ($2 = '' or email like '%' || $2 || '%' escape '\\' or payment_reference like '%' || upper($2) || '%' escape '\\')
      order by created_at desc
      limit $3 offset $4`,
    [status, q, limit, offset],
  );
  return json(200, { payments: rows.map(paymentView), limit, offset });
}

async function paymentState(ctx: Ctx, reference: string): Promise<string> {
  const [row] = await ctx.db.query<{ payment_status: string }>(
    `select payment_status from payments where payment_reference = $1`,
    [reference],
  );
  if (!row) throw new HttpError(404, "not_found");
  return row.payment_status;
}

/**
 * POST /api/admin/payments/confirm {reference, receivedAmount?, providerReference?, note?}
 * The money arrived: mark the payment paid and turn Premium on — premium_status
 * active, plan_type premium, purchase_date now. A monthly or yearly payment
 * extends from the later of now and the current end; lifetime clears the end;
 * an active lifetime account stays lifetime.
 */
export async function confirmPayment(ctx: Ctx): Promise<Response> {
  const { user: admin } = await requireAdmin(ctx);
  const body = await readJson(ctx.request);
  const reference = parseReference(body);
  const amount = parseAmount(body.receivedAmount);
  const providerReference = field(body, "providerReference", 200);
  const note = field(body, "note", 1000);
  if ((await paymentState(ctx, reference)) !== "pending") throw new HttpError(409, "not_pending");

  const [result] = await ctx.db.query<{ email: string; reference: string }>(
    `with expected as (
       select amount from payments where payment_reference = $1
     ), p as (
       update payments set
         payment_status = 'paid',
         confirmed_at = now(),
         confirmed_by = $2,
         amount = coalesce($3::numeric, amount),
         provider_reference = coalesce(nullif($4, ''), provider_reference),
         note = coalesce(nullif($5, ''), note),
         updated_at = now()
       where payment_reference = $1 and payment_status = 'pending'
       returning *
     ), u as (
       update users set
         premium_status = 'active',
         plan_type = 'premium',
         billing_interval = case
           when users.premium_status = 'active' and users.billing_interval = 'lifetime'
                and users.premium_expires_at is null then 'lifetime'
           else p.billing_interval end,
         premium_expires_at = case
           when p.billing_interval = 'lifetime' then null
           when users.premium_status = 'active' and users.billing_interval = 'lifetime'
                and users.premium_expires_at is null then null
           else greatest(now(), coalesce(case when users.premium_status = 'active'
                                              then users.premium_expires_at end, now()))
                + case p.billing_interval when 'year' then interval '1 year' else interval '1 month' end
           end,
         purchase_date = now(),
         payment_reference = p.payment_reference,
         updated_at = now()
       from p
       where users.id = p.user_id
       returning users.email
     ), a as (
       insert into admin_actions (admin_email, action, target_email, payment_reference, details)
       select $2, 'confirm_payment', p.email, p.payment_reference,
              jsonb_build_object('amount', p.amount::text,
                                 'expectedAmount', (select amount::text from expected),
                                 'currency', p.currency,
                                 'interval', p.billing_interval, 'note', $5::text)
         from p
     )
     select p.email, p.payment_reference as reference from p`,
    [reference, admin.email, amount, providerReference, note],
  );
  if (!result) throw new HttpError(409, "not_pending");
  return json(200, { confirmed: result.reference, email: result.email });
}

/** POST /api/admin/payments/reject {reference, note?} — e.g. the money never came. */
export async function rejectPayment(ctx: Ctx): Promise<Response> {
  const { user: admin } = await requireAdmin(ctx);
  const body = await readJson(ctx.request);
  const reference = parseReference(body);
  const note = field(body, "note", 1000);
  if ((await paymentState(ctx, reference)) !== "pending") throw new HttpError(409, "not_pending");
  const [row] = await ctx.db.query<{ reference: string }>(
    `with p as (
       update payments set payment_status = 'rejected', note = coalesce(nullif($3, ''), note),
              updated_at = now()
        where payment_reference = $1 and payment_status = 'pending'
       returning *
     ), a as (
       insert into admin_actions (admin_email, action, target_email, payment_reference, details)
       select $2, 'reject_payment', p.email, p.payment_reference, jsonb_build_object('note', $3::text)
         from p
     )
     select payment_reference as reference from p`,
    [reference, admin.email, note],
  );
  if (!row) throw new HttpError(409, "not_pending");
  return json(200, { rejected: row.reference });
}

/** POST /api/admin/payments/refund {reference, note?, revoke?} — money sent back. */
export async function refundPayment(ctx: Ctx): Promise<Response> {
  const { user: admin } = await requireAdmin(ctx);
  const body = await readJson(ctx.request);
  const reference = parseReference(body);
  const note = field(body, "note", 1000);
  const revokeAccess = body.revoke === true;
  if ((await paymentState(ctx, reference)) !== "paid") throw new HttpError(409, "not_paid");
  const [row] = await ctx.db.query<{ reference: string }>(
    `with p as (
       update payments set payment_status = 'refunded', note = coalesce(nullif($3, ''), note),
              updated_at = now()
        where payment_reference = $1 and payment_status = 'paid'
       returning *
     ), u as (
       update users set premium_status = 'revoked', plan_type = 'free', updated_at = now()
         from p
        where users.id = p.user_id and $4
       returning users.id
     ), a as (
       insert into admin_actions (admin_email, action, target_email, payment_reference, details)
       select $2, 'refund_payment', p.email, p.payment_reference,
              jsonb_build_object('note', $3::text, 'revoked', $4::boolean)
         from p
     )
     select payment_reference as reference from p`,
    [reference, admin.email, note, revokeAccess],
  );
  if (!row) throw new HttpError(409, "not_paid");
  return json(200, { refunded: row.reference, revoked: revokeAccess });
}
