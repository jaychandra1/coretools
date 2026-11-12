/**
 * Manual payments: no payment provider, no fees. A signed-in buyer asks to
 * pay for a plan and gets a reference (CT-XXXX-XXXX) and the owner's payment
 * details; they pay directly, quoting the reference; the owner confirms the
 * money arrived in the admin portal (admin.ts), which turns Premium on. The
 * app then unlocks at its next check, with nothing to type in.
 *
 * The buyer's email is the account's verified sign-in email, so a payment
 * can't be credited to a mistyped address.
 */

import { authenticate } from "./auth.js";
import type { Ctx } from "./context.js";
import { newPaymentReference } from "./crypto.js";
import { HttpError, field, json, readJson, toIso } from "./http.js";
import type { Config } from "./config.js";
import type { BillingInterval, PaymentRequest, PaymentRow } from "./types.js";

const REQUESTS_PER_DAY = 10;
const REUSE_DAYS = 7;

/** Columns with amount as text, so every driver returns "29.00". */
export const PAYMENT_COLUMNS = `id, user_id, email, amount::text as amount, currency, provider,
  payment_reference, provider_reference, payment_status, plan_type, billing_interval,
  note, confirmed_by, confirmed_at, created_at`;

export function toPaymentRequest(row: PaymentRow, config: Config): PaymentRequest {
  return {
    reference: row.payment_reference,
    plan: row.billing_interval,
    amount: Number(row.amount).toFixed(2),
    currency: row.currency,
    status: row.payment_status,
    createdAt: toIso(row.created_at)!,
    confirmedAt: toIso(row.confirmed_at),
    paymentMethods: row.payment_status === "pending" ? config.paymentMethods : [],
    note: row.payment_status === "pending" ? config.paymentNote : "",
  };
}

function isInterval(value: string): value is BillingInterval {
  return value === "lifetime" || value === "year" || value === "month";
}

/** POST /api/billing/payment-requests */
export async function createPaymentRequest(ctx: Ctx): Promise<Response> {
  const { user } = await authenticate(ctx);
  const body = await readJson(ctx.request);
  const plan = field(body, "plan", 20);
  const price = isInterval(plan) ? ctx.config.prices.get(plan) : undefined;
  if (!isInterval(plan) || price === undefined) throw new HttpError(400, "plan_unavailable");

  // Asking again for the same plan at the same price returns the open request.
  const [open] = await ctx.db.query<PaymentRow>(
    `select ${PAYMENT_COLUMNS} from payments
      where user_id = $1 and billing_interval = $2 and payment_status = 'pending'
        and amount = $3::numeric and currency = $4
        and created_at > now() - make_interval(days => $5)
      order by created_at desc
      limit 1`,
    [user.id, plan, price, ctx.config.currency, REUSE_DAYS],
  );
  if (open) return json(200, toPaymentRequest(open, ctx.config));

  const [recent] = await ctx.db.query<{ count: number }>(
    `select count(*)::int as count from payments
      where user_id = $1 and created_at > now() - interval '1 day'`,
    [user.id],
  );
  if (recent!.count >= REQUESTS_PER_DAY) throw new HttpError(429, "rate_limited", 3600);

  // References are 40 random bits; retry on the rare collision.
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await ctx.db.query<PaymentRow>(
      `insert into payments (user_id, email, amount, currency, provider, payment_reference,
                             payment_status, plan_type, billing_interval)
       values ($1, $2, $3::numeric, $4, 'manual', $5, 'pending', 'premium', $6)
       on conflict (payment_reference) do nothing
       returning ${PAYMENT_COLUMNS}`,
      [user.id, user.email, price, ctx.config.currency, newPaymentReference(), plan],
    );
    if (rows[0]) return json(201, toPaymentRequest(rows[0], ctx.config));
  }
  throw new HttpError(500, "server_error");
}

/** GET /api/billing/payments — the signed-in account's own history. */
export async function listPayments(ctx: Ctx): Promise<Response> {
  const { user } = await authenticate(ctx);
  const rows = await ctx.db.query<PaymentRow>(
    `select ${PAYMENT_COLUMNS} from payments
      where user_id = $1 or email = $2
      order by created_at desc
      limit 50`,
    [user.id, user.email],
  );
  return json(200, { payments: rows.map((row) => toPaymentRequest(row, ctx.config)) });
}
