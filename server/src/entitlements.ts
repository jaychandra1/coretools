/**
 * Who has Premium. This is the only place that decides it: the apps ask
 * GET /api/user/premium-status, and server-side Premium endpoints use
 * requirePremium(). Nothing the client sends can turn Premium on.
 */

import { authenticate, type Session } from "./auth.js";
import type { Ctx } from "./context.js";
import { signPass } from "./crypto.js";
import { HttpError, json, toIso } from "./http.js";
import type { BillingInterval, PlanType, PremiumStatus, UserRow } from "./types.js";

/** How long a pass lets an app treat Premium as active without asking again. */
export const PASS_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

export interface Entitlement {
  premium: boolean;
  status: PremiumStatus;
  plan: PlanType;
  interval: BillingInterval | null;
  expiresAt: string | null;
  purchaseDate: string | null;
}

export function entitlementOf(user: UserRow, now = new Date()): Entitlement {
  const expiresAt = toIso(user.premium_expires_at);
  const lapsed = expiresAt !== null && new Date(expiresAt).getTime() <= now.getTime();
  const premium = user.premium_status === "active" && !lapsed;
  const status: PremiumStatus =
    user.premium_status === "active" ? (lapsed ? "expired" : "active") : user.premium_status;
  return {
    premium,
    status,
    plan: premium ? user.plan_type : "free",
    interval: premium ? user.billing_interval : null,
    expiresAt: premium ? expiresAt : null,
    purchaseDate: toIso(user.purchase_date),
  };
}

/** A signed pass for a Premium account (server/API.md, "The Premium pass"). */
export async function passFor(ctx: Ctx, user: UserRow, entitlement: Entitlement): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const premiumUntil = entitlement.expiresAt
    ? Math.floor(new Date(entitlement.expiresAt).getTime() / 1000)
    : null;
  const exp = Math.min(iat + PASS_LIFETIME_SECONDS, premiumUntil ?? Number.POSITIVE_INFINITY);
  return signPass(ctx.config.passSigningKey, {
    v: 1,
    uid: user.id,
    email: user.email,
    plan: entitlement.plan,
    interval: entitlement.interval,
    premiumUntil,
    iat,
    exp,
  });
}

/** GET /api/user/premium-status */
export async function premiumStatus(ctx: Ctx): Promise<Response> {
  const { user } = await authenticate(ctx);
  const entitlement = entitlementOf(user);
  return json(200, {
    email: user.email,
    premium: entitlement.premium,
    plan: entitlement.plan,
    status: entitlement.status,
    interval: entitlement.interval,
    expiresAt: entitlement.expiresAt,
    purchaseDate: entitlement.purchaseDate,
    pass: entitlement.premium ? await passFor(ctx, user, entitlement) : null,
  });
}

/**
 * The gate for every server-side Premium endpoint: a valid session AND
 * active Premium, checked against the database on each request.
 */
export async function requirePremium(ctx: Ctx): Promise<Session & { entitlement: Entitlement }> {
  const session = await authenticate(ctx);
  const entitlement = entitlementOf(session.user);
  if (!entitlement.premium) throw new HttpError(403, "premium_required");
  return { ...session, entitlement };
}

/** GET /api/premium/pass — a fresh pass, Premium accounts only. */
export async function premiumPass(ctx: Ctx): Promise<Response> {
  const { user, entitlement } = await requirePremium(ctx);
  return json(200, { pass: await passFor(ctx, user, entitlement) });
}
