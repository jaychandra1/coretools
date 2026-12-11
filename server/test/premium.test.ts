import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";
import { ADMIN, createHarness, verifyPass, type Harness } from "./harness.js";

let h: Harness;
let admin: string;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.pg.close();
});
beforeEach(async () => {
  await h.reset();
  admin = await h.signInPortal(ADMIN);
});

const DAY = 86_400_000;

async function requestPayment(token: string, plan: string) {
  const response = await h.post("/api/billing/payment-requests", { plan }, { token });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function confirm(reference: string, extra: Record<string, unknown> = {}) {
  return h.post("/api/admin/payments/confirm", { reference, ...extra }, { cookie: admin });
}

async function status(token: string) {
  return (await (await h.get("/api/user/premium-status", { token })).json()) as Record<string, unknown>;
}

describe("plans", () => {
  it("lists the configured plans and payment methods without sign-in", async () => {
    const response = await h.get("/api/plans");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      currency: "USD",
      plans: [
        { id: "lifetime", name: "Premium — Lifetime", interval: "lifetime", price: "29.00", priceLabel: "$29.00 once" },
        { id: "year", name: "Premium — Yearly", interval: "year", price: "12.00", priceLabel: "$12.00 / year" },
        { id: "month", name: "Premium — Monthly", interval: "month", price: "2.00", priceLabel: "$2.00 / month" },
      ],
      paymentMethods: [{ label: "UPI", details: "owner@bank" }],
      note: "Quote the reference.",
      contact: "",
    });
  });
});

describe("manual payment → Premium", () => {
  it("unlocks Premium when the admin confirms the payment", async () => {
    const token = await h.signIn("buyer@example.com");
    const request = await requestPayment(token, "lifetime");
    expect(request.status).toBe(201);
    expect(request.body).toMatchObject({
      plan: "lifetime",
      amount: "29.00",
      currency: "USD",
      status: "pending",
      confirmedAt: null,
      paymentMethods: [{ label: "UPI", details: "owner@bank" }],
    });
    const reference = request.body.reference as string;
    expect(reference).toMatch(/^CT-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    // Nothing the buyer does turns Premium on.
    expect(await status(token)).toMatchObject({ premium: false, plan: "free" });

    const confirmed = await confirm(reference, { providerReference: "UPI-123", receivedAmount: "29" });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ confirmed: reference, email: "buyer@example.com" });

    const after = await status(token);
    expect(after).toMatchObject({
      email: "buyer@example.com",
      premium: true,
      plan: "premium",
      status: "active",
      interval: "lifetime",
      expiresAt: null,
    });
    expect(Date.now() - new Date(after.purchaseDate as string).getTime()).toBeLessThan(60_000);

    const [user] = await h.db.query(
      `select premium_status, plan_type, payment_reference, purchase_date from users where email = 'buyer@example.com'`,
    );
    expect(user).toMatchObject({ premium_status: "active", plan_type: "premium", payment_reference: reference });

    const payload = await verifyPass(after.pass as string, h.publicKey);
    expect(payload).toMatchObject({ v: 1, email: "buyer@example.com", plan: "premium", interval: "lifetime", premiumUntil: null });
    expect((payload.exp as number) - (payload.iat as number)).toBe(30 * 86_400);

    const history = (await (await h.get("/api/billing/payments", { token })).json()) as { payments: Array<Record<string, unknown>> };
    expect(history.payments).toHaveLength(1);
    expect(history.payments[0]).toMatchObject({ reference, status: "paid", paymentMethods: [] });
  });

  it("returns the open request again instead of making another", async () => {
    const token = await h.signIn("buyer@example.com");
    const first = await requestPayment(token, "year");
    const second = await requestPayment(token, "year");
    expect(second.status).toBe(200);
    expect(second.body.reference).toBe(first.body.reference);
    const other = await requestPayment(token, "month");
    expect(other.status).toBe(201);
    expect(other.body.reference).not.toBe(first.body.reference);
  });

  it("refuses plans that aren't on sale and requests without sign-in", async () => {
    const token = await h.signIn("buyer@example.com");
    expect((await requestPayment(token, "forever")).body).toEqual({ error: "plan_unavailable" });
    const anonymous = await h.post("/api/billing/payment-requests", { plan: "lifetime" });
    expect(anonymous.status).toBe(401);
  });

  it("extends a yearly plan from its current end", async () => {
    const token = await h.signIn("buyer@example.com");
    await confirm((await requestPayment(token, "year")).body.reference as string);
    const once = new Date((await status(token)).expiresAt as string).getTime();
    expect(Math.abs(once - (Date.now() + 365 * DAY))).toBeLessThan(2 * DAY);

    // The reuse window would hand back the paid request; the next one is new.
    await confirm((await requestPayment(token, "year")).body.reference as string);
    const twice = new Date((await status(token)).expiresAt as string).getTime();
    expect(Math.abs(twice - (Date.now() + 730 * DAY))).toBeLessThan(3 * DAY);
  });

  it("keeps an active lifetime account lifetime when a monthly payment is confirmed", async () => {
    const token = await h.signIn("buyer@example.com");
    await confirm((await requestPayment(token, "lifetime")).body.reference as string);
    await confirm((await requestPayment(token, "month")).body.reference as string);
    expect(await status(token)).toMatchObject({ premium: true, interval: "lifetime", expiresAt: null });
  });

  it("ends a time-limited plan when its period is over", async () => {
    const token = await h.signIn("buyer@example.com");
    await confirm((await requestPayment(token, "month")).body.reference as string);
    await h.db.query(`update users set premium_expires_at = now() - interval '1 minute'`);
    expect(await status(token)).toMatchObject({ premium: false, plan: "free", status: "expired", pass: null });
  });

  it("caps a pass at the plan's end", async () => {
    const token = await h.signIn("buyer@example.com");
    await confirm((await requestPayment(token, "month")).body.reference as string);
    await h.db.query(`update users set premium_expires_at = now() + interval '5 days'`);
    const payload = await verifyPass((await status(token)).pass as string, h.publicKey);
    expect(payload.exp).toBe(payload.premiumUntil);
    expect((payload.exp as number) - (payload.iat as number)).toBeLessThanOrEqual(5 * 86_400 + 5);
  });

  it("refuses to confirm twice", async () => {
    const token = await h.signIn("buyer@example.com");
    const reference = (await requestPayment(token, "lifetime")).body.reference as string;
    await confirm(reference);
    const again = await confirm(reference);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "not_pending" });
    expect((await confirm("CT-0000-0000")).status).toBe(404);
  });
});

describe("Premium-only endpoints", () => {
  it("serve Premium accounts only", async () => {
    const token = await h.signIn("buyer@example.com");
    const free = await h.get("/api/premium/pass", { token });
    expect(free.status).toBe(403);
    expect(await free.json()).toEqual({ error: "premium_required" });

    await confirm((await requestPayment(token, "lifetime")).body.reference as string);
    const premium = await h.get("/api/premium/pass", { token });
    expect(premium.status).toBe(200);
    await verifyPass(((await premium.json()) as { pass: string }).pass, h.publicKey);

    await h.post("/api/admin/users/revoke", { email: "buyer@example.com", note: "chargeback" }, { cookie: admin });
    expect((await h.get("/api/premium/pass", { token })).status).toBe(403);
  });
});

describe("admin", () => {
  it("is closed to non-admins and to app tokens", async () => {
    const user = await h.signInPortal("someone@example.com");
    expect((await h.get("/api/admin/users", { cookie: user })).status).toBe(403);
    const adminAppToken = await h.signIn(ADMIN);
    expect((await h.get("/api/admin/users", { token: adminAppToken })).status).toBe(403);
    expect((await h.get("/api/admin/users")).status).toBe(401);
    expect((await h.get("/api/admin/users", { cookie: admin })).status).toBe(200);
  });

  it("grants lifetime Premium to an email with no account yet; it unlocks at sign-in", async () => {
    const granted = await h.post(
      "/api/admin/users/grant",
      { email: "Friend@Example.com", interval: "lifetime", note: "beta tester" },
      { cookie: admin },
    );
    expect(granted.status).toBe(200);
    expect(((await granted.json()) as { user: Record<string, unknown> }).user).toMatchObject({
      email: "friend@example.com",
      premium: true,
      plan: "premium",
      interval: "lifetime",
    });
    const token = await h.signIn("friend@example.com", "web");
    expect(await status(token)).toMatchObject({ premium: true, plan: "premium" });
  });

  it("grants months of Premium", async () => {
    await h.post("/api/admin/users/grant", { email: "a@example.com", interval: "month", months: 3 }, { cookie: admin });
    const detail = (await (await h.get("/api/admin/users/detail?email=a@example.com", { cookie: admin })).json()) as {
      user: { expiresAt: string };
    };
    const months = (new Date(detail.user.expiresAt).getTime() - Date.now()) / (30.4 * DAY);
    expect(months).toBeGreaterThan(2.9);
    expect(months).toBeLessThan(3.1);
    const bad = await h.post("/api/admin/users/grant", { email: "a@example.com", interval: "month", months: 0 }, { cookie: admin });
    expect(bad.status).toBe(400);
  });

  it("never turns lifetime Premium into a time-limited one, and audits the before-state", async () => {
    await h.post("/api/admin/users/grant", { email: "a@example.com", interval: "lifetime" }, { cookie: admin });
    await h.post("/api/admin/users/grant", { email: "a@example.com", interval: "year" }, { cookie: admin });
    const detail = (await (await h.get("/api/admin/users/detail?email=a@example.com", { cookie: admin })).json()) as {
      user: { interval: string; expiresAt: string | null };
    };
    expect(detail.user).toMatchObject({ interval: "lifetime", expiresAt: null });
    const [audit] = await h.db.query<{ details: { before: { billing_interval: string } } }>(
      `select details from admin_actions where action = 'grant' order by id desc limit 1`,
    );
    expect(audit!.details.before.billing_interval).toBe("lifetime");
  });

  it("revokes Premium", async () => {
    await h.post("/api/admin/users/grant", { email: "a@example.com", interval: "lifetime" }, { cookie: admin });
    const token = await h.signIn("a@example.com");
    const revoked = await h.post("/api/admin/users/revoke", { email: "a@example.com", note: "refund" }, { cookie: admin });
    expect(revoked.status).toBe(200);
    expect(await status(token)).toMatchObject({ premium: false, plan: "free", status: "revoked", pass: null });
    const missing = await h.post("/api/admin/users/revoke", { email: "ghost@example.com" }, { cookie: admin });
    expect(missing.status).toBe(404);
  });

  it("searches users by email and filters Premium ones", async () => {
    await h.signIn("alice@example.com");
    await h.signIn("bob@example.com");
    await h.post("/api/admin/users/grant", { email: "bob@example.com", interval: "lifetime" }, { cookie: admin });

    const search = (await (await h.get("/api/admin/users?q=ALI", { cookie: admin })).json()) as {
      users: Array<{ email: string }>;
      total: number;
    };
    expect(search.users.map((u) => u.email)).toEqual(["alice@example.com"]);
    expect(search.total).toBe(1);

    const premium = (await (await h.get("/api/admin/users?filter=premium", { cookie: admin })).json()) as {
      users: Array<{ email: string }>;
    };
    expect(premium.users.map((u) => u.email)).toEqual(["bob@example.com"]);

    // LIKE wildcards are literal.
    const wildcard = (await (await h.get("/api/admin/users?q=%25", { cookie: admin })).json()) as { users: unknown[] };
    expect(wildcard.users).toHaveLength(0);
  });

  it("shows payment history and the audit trail, and rejects and refunds payments", async () => {
    const token = await h.signIn("buyer@example.com");
    const lifetime = (await requestPayment(token, "lifetime")).body.reference as string;
    const monthly = (await requestPayment(token, "month")).body.reference as string;

    expect((await h.post("/api/admin/payments/reject", { reference: monthly, note: "never arrived" }, { cookie: admin })).status).toBe(200);
    await confirm(lifetime, { providerReference: "BANK-9" });

    const pending = (await (await h.get("/api/admin/payments?status=pending", { cookie: admin })).json()) as { payments: unknown[] };
    expect(pending.payments).toHaveLength(0);
    const all = (await (await h.get("/api/admin/payments?q=buyer", { cookie: admin })).json()) as {
      payments: Array<{ reference: string; status: string; providerReference: string | null; confirmedBy: string | null }>;
    };
    expect(all.payments.map((p) => [p.reference, p.status]).sort()).toEqual(
      [
        [lifetime, "paid"],
        [monthly, "rejected"],
      ].sort(),
    );
    expect(all.payments.find((p) => p.reference === lifetime)).toMatchObject({ providerReference: "BANK-9", confirmedBy: ADMIN });

    const refunded = await h.post("/api/admin/payments/refund", { reference: lifetime, revoke: true }, { cookie: admin });
    expect(refunded.status).toBe(200);
    expect(await status(token)).toMatchObject({ premium: false, status: "revoked" });

    const detail = (await (await h.get("/api/admin/users/detail?email=buyer@example.com", { cookie: admin })).json()) as {
      payments: Array<{ status: string }>;
      actions: Array<{ action: string; admin: string }>;
    };
    expect(detail.payments.map((p) => p.status).sort()).toEqual(["refunded", "rejected"]);
    expect(detail.actions.map((a) => a.action)).toEqual(["refund_payment", "confirm_payment", "reject_payment"]);
    expect(detail.actions.every((a) => a.admin === ADMIN)).toBe(true);
  });

  it("counts users, Premium accounts and pending payments", async () => {
    const token = await h.signIn("buyer@example.com");
    await requestPayment(token, "lifetime");
    await h.post("/api/admin/users/grant", { email: "vip@example.com", interval: "lifetime" }, { cookie: admin });
    const stats = await (await h.get("/api/admin/stats", { cookie: admin })).json();
    // The admin, the buyer and the VIP.
    expect(stats).toEqual({ users: 3, premium: 1, pending: 1 });
  });
});

describe("configuration", () => {
  const base = {
    DATABASE_URL: "x",
    PASS_SIGNING_KEY: "x",
    CODE_PEPPER: "p".repeat(32),
    EMAIL_PROVIDER: "brevo",
    BREVO_API_KEY: "k",
    EMAIL_FROM: "codes@example.com",
  };

  it("accepts a complete production setup", () => {
    const config = loadConfig({ ...base, PLAN_PRICES: "lifetime=29.5", ADMIN_EMAILS: " Admin@Example.com " });
    expect(config.prices.get("lifetime")).toBe("29.50");
    expect(config.admins.has("admin@example.com")).toBe(true);
    expect(config.development).toBe(false);
  });

  it("refuses settings that would misbehave", () => {
    expect(() => loadConfig({ ...base, EMAIL_PROVIDER: "console" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, PLAN_PRICES: "forever=1" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, PLAN_PRICES: "lifetime=-1" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, PAYMENT_METHODS: '[{"label":"PayPal","details":"me","url":"http://x"}]' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, CODE_PEPPER: "short" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, EMAIL_FROM: "" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ALLOWED_ORIGINS: "https://x.example/app" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SALES_CONTACT: "javascript:alert(1)" })).toThrow(ConfigError);
  });
});
