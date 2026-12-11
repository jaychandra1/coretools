import type { BrowserContext, Route } from "@playwright/test";

/**
 * A stand-in for the account server (server/), so the web build's Premium
 * gate can be driven in a real browser. playwright.config.ts builds the app
 * with VITE_ACCOUNT_API pointing here; nothing leaves the machine.
 */
export const ACCOUNT_API = "https://api.coretools.test";
export const EMAIL = "e2e@example.com";
export const CODE = "123456";
const TOKEN = "ct_e2e0000000000000000000000000000000000000000";

export interface MockAccount {
  premium: boolean;
  status: "none" | "active" | "revoked" | "expired";
  /** Payment requests made, in order. */
  requests: string[];
}

const PLANS = {
  currency: "USD",
  plans: [
    { id: "lifetime", name: "Premium — Lifetime", interval: "lifetime", price: "29.00", priceLabel: "$29.00 once" },
    { id: "year", name: "Premium — Yearly", interval: "year", price: "12.00", priceLabel: "$12.00 / year" },
  ],
  paymentMethods: [{ label: "UPI", details: "owner@bank" }],
  note: "Put the reference in the payment's note.",
  contact: "",
};

/**
 * Route the account server for every page in `context`. With `signedIn`,
 * the session is already in localStorage, as after a sign-in.
 */
export async function mockAccount(
  context: BrowserContext,
  options: { signedIn?: boolean; premium?: boolean } = {},
): Promise<MockAccount> {
  const state: MockAccount = {
    premium: options.premium ?? false,
    status: options.premium ? "active" : "none",
    requests: [],
  };
  if (options.signedIn) {
    await context.addInitScript(
      ([key, value]) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, value);
      },
      ["coretools.account", JSON.stringify({ email: EMAIL, token: TOKEN })],
    );
  }

  const cors = (origin: string | undefined) => ({
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    Vary: "Origin",
  });

  await context.route(`${ACCOUNT_API}/**`, async (route: Route) => {
    const request = route.request();
    const origin = request.headers()["origin"];
    const path = new URL(request.url()).pathname;
    const reply = (status: number, body?: unknown) =>
      route.fulfill({
        status,
        headers: { ...cors(origin), "Content-Type": "application/json" },
        body: body === undefined ? "" : JSON.stringify(body),
      });
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors(origin) });

    const authorized = request.headers()["authorization"] === `Bearer ${TOKEN}`;
    switch (path) {
      case "/api/plans":
        return reply(200, PLANS);
      case "/api/auth/request-code":
        return reply(200, { sent: true });
      case "/api/auth/verify-code": {
        const body = request.postDataJSON();
        if (body.code !== CODE) return reply(400, { error: "invalid_code" });
        return reply(200, { token: TOKEN, email: body.email.toLowerCase(), expiresAt: new Date(Date.now() + 864e5).toISOString() });
      }
      case "/api/auth/sign-out":
        return reply(204);
      case "/api/user/premium-status":
        if (!authorized) return reply(401, { error: "unauthorized" });
        return reply(200, {
          email: EMAIL,
          premium: state.premium,
          plan: state.premium ? "premium" : "free",
          status: state.status,
          interval: state.premium ? "lifetime" : null,
          expiresAt: null,
          purchaseDate: state.premium ? new Date().toISOString() : null,
          // No signing key in the e2e build: the server's answer is what counts.
          pass: null,
        });
      case "/api/billing/payment-requests": {
        if (!authorized) return reply(401, { error: "unauthorized" });
        const plan = request.postDataJSON().plan;
        const reference = `CT-E2E${state.requests.length}-TEST`.slice(0, 12);
        state.requests.push(plan);
        return reply(201, {
          reference,
          plan,
          amount: plan === "lifetime" ? "29.00" : "12.00",
          currency: "USD",
          status: "pending",
          createdAt: new Date().toISOString(),
          confirmedAt: null,
          paymentMethods: PLANS.paymentMethods,
          note: PLANS.note,
        });
      }
      case "/api/billing/payments":
        if (!authorized) return reply(401, { error: "unauthorized" });
        return reply(200, { payments: [] });
      default:
        return reply(404, { error: "not_found" });
    }
  });
  return state;
}
