import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { normalizeEmail } from "../src/auth.js";
import { API, WEB_APP, createHarness, type Harness } from "./harness.js";

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.pg.close();
});
beforeEach(async () => {
  await h.reset();
});

describe("email sign-in", () => {
  it("mails a code, signs in with it, and starts on the free plan", async () => {
    const asked = await h.post("/api/auth/request-code", { email: "Ann@Example.com " });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toEqual({ sent: true });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.to).toBe("ann@example.com");
    expect(h.sent[0]!.code).toMatch(/^\d{6}$/);

    const verified = await h.post("/api/auth/verify-code", {
      email: "ANN@example.com",
      code: h.sent[0]!.code,
      client: "desktop",
    });
    expect(verified.status).toBe(200);
    const session = (await verified.json()) as { token: string; expiresAt: string; email: string };
    expect(session.email).toBe("ann@example.com");
    expect(session.token).toMatch(/^ct_[A-Za-z0-9_-]{43}$/);
    const days = (new Date(session.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);

    const status = await h.get("/api/user/premium-status", { token: session.token });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      email: "ann@example.com",
      premium: false,
      plan: "free",
      status: "none",
      pass: null,
    });
  });

  it("stores only a hash of the code and of the session token", async () => {
    const token = await h.signIn("ann@example.com");
    const codes = await h.db.query<{ code_hash: string }>(`select code_hash from login_codes`);
    expect(codes[0]!.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(codes[0]!.code_hash).not.toContain(h.lastCode("ann@example.com"));
    const sessions = await h.db.query<{ token_hash: string }>(`select token_hash from sessions`);
    expect(sessions[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sessions[0]!.token_hash).not.toContain(token.slice(3));
  });

  it("answers the same for an email with or without an account", async () => {
    await h.signIn("ann@example.com");
    const known = await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const unknown = await h.post("/api/auth/request-code", { email: "nobody@example.com" });
    expect(known.status).toBe(unknown.status);
    expect(await known.json()).toEqual(await unknown.json());
  });

  it("refuses invalid emails and non-JSON bodies", async () => {
    for (const email of ["", "no-at-sign", "a@b", "a@@b.com", "a b@c.com", "x".repeat(250) + "@e.com", 42]) {
      const response = await h.post("/api/auth/request-code", { email });
      expect(response.status, String(email)).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_email" });
    }
    const form = await h.request("/api/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "email=ann@example.com",
    });
    expect(form.status).toBe(415);
  });

  it("refuses a wrong code, and spends the code after 5 attempts", async () => {
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const right = h.lastCode("ann@example.com");
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 1; i <= 4; i++) {
      const response = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: wrong, client: "web" });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_code" });
    }
    const fifth = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: wrong, client: "web" });
    expect(await fifth.json()).toEqual({ error: "too_many_attempts" });
    const late = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: right, client: "web" });
    expect(late.status).toBe(429);
    expect(await late.json()).toEqual({ error: "too_many_attempts" });
  });

  it("uses a code once, and only the newest one", async () => {
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const first = h.lastCode("ann@example.com");
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const second = h.lastCode("ann@example.com");
    if (first !== second) {
      const old = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: first, client: "web" });
      expect(await old.json()).toEqual({ error: "invalid_code" });
    }
    const ok = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: second, client: "web" });
    expect(ok.status).toBe(200);
    const again = await h.post("/api/auth/verify-code", { email: "ann@example.com", code: second, client: "web" });
    expect(await again.json()).toEqual({ error: "invalid_code" });
  });

  it("refuses an expired code", async () => {
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    await h.db.query(`update login_codes set expires_at = now() - interval '1 second'`);
    const response = await h.post("/api/auth/verify-code", {
      email: "ann@example.com",
      code: h.lastCode("ann@example.com"),
      client: "web",
    });
    expect(await response.json()).toEqual({ error: "code_expired" });
  });

  it("limits codes per email per hour", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await h.post("/api/auth/request-code", { email: "ann@example.com" })).status).toBe(200);
    }
    const sixth = await h.post("/api/auth/request-code", { email: "ann@example.com" });
    expect(sixth.status).toBe(429);
    const body = (await sixth.json()) as { error: string; retryAfter: number };
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfter).toBeGreaterThan(0);
    expect(sixth.headers.get("Retry-After")).toBe(String(body.retryAfter));
    expect(h.sent).toHaveLength(5);
  });

  it("holds the code limit when the requests arrive together", async () => {
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => h.post("/api/auth/request-code", { email: "ann@example.com" })),
    );
    expect(responses.filter((response) => response.status === 200)).toHaveLength(5);
    expect(h.sent).toHaveLength(5);
  });

  it("caps code entries per email per day across fresh codes", async () => {
    const wrong = async () => {
      const right = h.lastCode("ann@example.com");
      return h.post("/api/auth/verify-code", { email: "ann@example.com", code: right === "000000" ? "111111" : "000000", client: "web" });
    };
    // 12 guesses over three codes (4 each, under the per-code limit of 5)…
    for (let code = 0; code < 3; code++) {
      await h.post("/api/auth/request-code", { email: "ann@example.com" });
      for (let i = 0; i < 4; i++) expect((await wrong()).status).toBe(400);
    }
    // …and a fourth code buys no more: not even the right code gets in today.
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const blocked = await h.post("/api/auth/verify-code", {
      email: "ann@example.com",
      code: h.lastCode("ann@example.com"),
      client: "web",
    });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: "rate_limited" });
  });

  it("limits code requests per IPv6 /64, not per address", async () => {
    const from = (ip: string, email: string) =>
      h.request("/api/auth/request-code", {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({ email }),
      });
    for (let i = 0; i < 20; i++) {
      expect((await from(`2001:db8:1:2::${(i + 1).toString(16)}`, `u${i}@example.com`)).status).toBe(200);
    }
    expect((await from("2001:db8:1:2:ffff::1", "late@example.com")).status).toBe(429);
    expect((await from("2001:db8:1:3::1", "other@example.com")).status).toBe(200);
  });

  it("ends the session on sign-out", async () => {
    const token = await h.signIn("ann@example.com");
    expect((await h.post("/api/auth/sign-out", {}, { token })).status).toBe(204);
    const after = await h.get("/api/user/premium-status", { token });
    expect(after.status).toBe(401);
    expect(await after.json()).toEqual({ error: "unauthorized" });
  });

  it("refuses expired, malformed and missing sessions", async () => {
    const token = await h.signIn("ann@example.com");
    await h.db.query(`update sessions set expires_at = now() - interval '1 second'`);
    expect((await h.get("/api/user/premium-status", { token })).status).toBe(401);
    expect((await h.get("/api/user/premium-status", { token: "ct_short" })).status).toBe(401);
    expect((await h.get("/api/user/premium-status")).status).toBe(401);
  });

  it("keeps app tokens and portal cookies apart", async () => {
    const token = await h.signIn("ann@example.com");
    const asCookie = await h.get("/api/user/me", { cookie: `__Host-ct_session=${token}` });
    expect(asCookie.status).toBe(401);

    const cookie = await h.signInPortal("ann@example.com");
    expect(cookie).toMatch(/^__Host-ct_session=ct_/);
    const asBearer = await h.get("/api/user/me", { token: cookie.split("=")[1] });
    expect(asBearer.status).toBe(401);
    expect((await h.get("/api/user/me", { cookie })).status).toBe(200);
  });

  it("sets a hardened portal cookie and refuses cross-site changes with it", async () => {
    await h.post("/api/auth/request-code", { email: "ann@example.com" });
    const verified = await h.post("/api/auth/verify-code", {
      email: "ann@example.com",
      code: h.lastCode("ann@example.com"),
      client: "portal",
    });
    const setCookie = verified.headers.get("Set-Cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Strict");
    expect(setCookie).toContain("Path=/");
    expect(await verified.json()).toEqual({ email: "ann@example.com" });

    const cookie = setCookie.split(";")[0]!;
    const crossSite = await h.post("/api/billing/payment-requests", { plan: "lifetime" }, { cookie, origin: "https://evil.example" });
    expect(crossSite.status).toBe(403);
    const noOrigin = await h.post("/api/billing/payment-requests", { plan: "lifetime" }, { cookie, origin: null });
    expect(noOrigin.status).toBe(403);
    const sameSite = await h.post("/api/billing/payment-requests", { plan: "lifetime" }, { cookie, origin: API });
    expect(sameSite.status).toBe(201);
  });

  it("allows only the configured web app origin, and never for admin", async () => {
    const preflight = await h.request("/api/user/premium-status", {
      method: "OPTIONS",
      headers: { Origin: WEB_APP, "Access-Control-Request-Method": "GET" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(WEB_APP);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
    expect(preflight.headers.get("Access-Control-Allow-Credentials")).toBeNull();

    const other = await h.request("/api/user/premium-status", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(other.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const admin = await h.request("/api/admin/users", { method: "OPTIONS", headers: { Origin: WEB_APP } });
    expect(admin.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("answers unknown routes and wrong methods with tokens", async () => {
    expect(await (await h.get("/api/nope")).json()).toEqual({ error: "not_found" });
    const wrong = await h.get("/api/auth/request-code");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("Allow")).toBe("POST");
    expect(wrong.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("normalizeEmail", () => {
  it("trims and lower-cases", () => {
    expect(normalizeEmail("  Mixed.Case+tag@Example.ORG ")).toBe("mixed.case+tag@example.org");
  });
  it("refuses dots in the wrong places", () => {
    expect(() => normalizeEmail(".a@example.com")).toThrow();
    expect(() => normalizeEmail("a..b@example.com")).toThrow();
    expect(() => normalizeEmail("a@example")).toThrow();
  });
});
