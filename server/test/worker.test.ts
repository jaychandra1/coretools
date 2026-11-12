import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import type { Env } from "../src/config.js";

const ctx = { waitUntil: () => {} };
const assets = {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    return path === "/admin/" || path === "/account/"
      ? new Response("<!doctype html><title>page</title>", { headers: { "Content-Type": "text/html" } })
      : new Response("Not found", { status: 404 });
  },
};

describe("worker entry", () => {
  it("sends / to the account page", async () => {
    const response = await worker.fetch(new Request("https://api.example/"), { ASSETS: assets } as unknown as Env, ctx);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://api.example/account/");
  });

  it("serves the portal pages with a locked-down CSP, admin never cached", async () => {
    const env = { ASSETS: assets } as unknown as Env;
    const admin = await worker.fetch(new Request("https://api.example/admin/"), env, ctx);
    expect(admin.status).toBe(200);
    const csp = admin.headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(admin.headers.get("X-Frame-Options")).toBe("DENY");
    expect(admin.headers.get("Cache-Control")).toBe("no-store");

    const account = await worker.fetch(new Request("https://api.example/account/"), env, ctx);
    expect(account.headers.get("Content-Security-Policy")).toBe(csp);
  });

  it("answers 503 instead of running with broken settings", async () => {
    const env = { DATABASE_URL: "x", PASS_SIGNING_KEY: "x", CODE_PEPPER: "short" } as Env;
    const response = await worker.fetch(new Request("https://api.example/api/plans"), env, ctx);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "server_misconfigured" });
  });
});
