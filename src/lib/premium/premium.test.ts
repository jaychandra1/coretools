import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { importPassKey, verifyPass } from "./pass";
import { ACCOUNT_STORAGE_KEY, createBrowserAccount } from "./browser-account";
import { AccountStore } from "./account.svelte";
import type { AccountBridge, AccountSnapshot } from "./types";

// ---- helpers ------------------------------------------------------------------

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

let keys: CryptoKeyPair;
let publicKeyB64 = "";

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  publicKeyB64 = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("base64");
});

async function makePass(payload: Record<string, unknown>, signer = keys.privateKey): Promise<string> {
  const body = b64url(encoder.encode(JSON.stringify(payload)));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, signer, encoder.encode(body)));
  return `${body}.${b64url(signature)}`;
}

const now = () => Math.floor(Date.now() / 1000);

function passPayload(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    uid: "u1",
    email: "ann@example.com",
    plan: "premium",
    interval: "lifetime",
    premiumUntil: null,
    iat: now(),
    exp: now() + 30 * 86_400,
    ...overrides,
  };
}

class MemoryStorage {
  #map = new Map<string, string>();
  getItem(key: string) {
    return this.#map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#map.set(key, String(value));
  }
  removeItem(key: string) {
    this.#map.delete(key);
  }
  clear() {
    this.#map.clear();
  }
}

beforeEach(() => {
  vi.stubGlobal("localStorage", new MemoryStorage());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ---- the pass -------------------------------------------------------------------

describe("verifyPass", () => {
  it("accepts a pass signed by the server for this email", async () => {
    const key = await importPassKey(publicKeyB64);
    const payload = await verifyPass(await makePass(passPayload()), "ANN@example.com", key);
    expect(payload).toMatchObject({ email: "ann@example.com", plan: "premium" });
  });

  it("refuses tampering, other emails, expiry, the future, other keys and garbage", async () => {
    const key = await importPassKey(publicKeyB64);
    const good = await makePass(passPayload());
    const [, signature] = good.split(".");
    const forged = `${b64url(encoder.encode(JSON.stringify(passPayload({ email: "eve@example.com" }))))}.${signature}`;
    expect(await verifyPass(forged, "eve@example.com", key)).toBeNull();
    expect(await verifyPass(good, "eve@example.com", key)).toBeNull();
    expect(await verifyPass(await makePass(passPayload({ exp: now() - 1 })), "ann@example.com", key)).toBeNull();
    expect(await verifyPass(await makePass(passPayload({ iat: now() + 3600 })), "ann@example.com", key)).toBeNull();
    expect(await verifyPass(await makePass(passPayload({ v: 2 })), "ann@example.com", key)).toBeNull();
    const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    expect(await verifyPass(await makePass(passPayload(), other.privateKey), "ann@example.com", key)).toBeNull();
    expect(await verifyPass("not-a-pass", "ann@example.com", key)).toBeNull();
    expect(await verifyPass(`${good}.extra`, "ann@example.com", key)).toBeNull();
    expect(await verifyPass(good, "ann@example.com", null)).toBeNull();
  });

  it("has no key when none is configured", async () => {
    expect(await importPassKey("")).toBeNull();
    expect(await importPassKey("dG9vIHNob3J0")).toBeNull();
  });
});

// ---- the browser bridge ---------------------------------------------------------------

interface FakeServer {
  premium: boolean;
  status: string;
  pass: string | null;
  respond?: (path: string, init: RequestInit) => Response | null;
  calls: Array<{ path: string; init: RequestInit }>;
}

function fakeFetch(server: FakeServer): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    server.calls.push({ path, init });
    const custom = server.respond?.(path, init);
    if (custom) return custom;
    const json = (status: number, body: unknown) =>
      new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    switch (path) {
      case "/api/auth/request-code":
        return json(200, { sent: true });
      case "/api/auth/verify-code": {
        const body = JSON.parse(String(init.body));
        if (body.code !== "123456") return json(400, { error: "invalid_code" });
        return json(200, { token: "ct_token", expiresAt: new Date().toISOString(), email: body.email });
      }
      case "/api/user/premium-status":
        return json(200, {
          email: "ann@example.com",
          premium: server.premium,
          plan: server.premium ? "premium" : "free",
          status: server.status,
          interval: server.premium ? "lifetime" : null,
          expiresAt: null,
          purchaseDate: null,
          pass: server.pass,
        });
      case "/api/auth/sign-out":
        return json(204, null);
      default:
        return json(404, { error: "not_found" });
    }
  }) as typeof fetch;
}

function newServer(overrides: Partial<FakeServer> = {}): FakeServer {
  return { premium: false, status: "none", pass: null, calls: [], ...overrides };
}

function bridgeFor(server: FakeServer, apiBase = "https://api.example") {
  return createBrowserAccount({ apiBase, passKey: publicKeyB64, fetch: fakeFetch(server) });
}

describe("browser account bridge", () => {
  it("is unavailable without a configured server", async () => {
    const bridge = createBrowserAccount({ apiBase: "", passKey: "" });
    expect(await bridge.available()).toBe(false);
    await expect(bridge.plans()).rejects.toThrow("account_unavailable");
    const insecure = createBrowserAccount({ apiBase: "http://api.example", passKey: "" });
    expect(await insecure.available()).toBe(false);
  });

  it("signs in with a code, keeps the session, and checks Premium with the bearer token", async () => {
    const server = newServer();
    const bridge = bridgeFor(server);
    expect(await bridge.status()).toBeNull();
    await bridge.requestCode(" Ann@Example.com ");
    const snapshot = await bridge.verifyCode("Ann@Example.com", "123456");
    expect(snapshot).toMatchObject({ email: "ann@example.com", premium: false, plan: "free", offline: false });

    const statusCall = server.calls.find((c) => c.path === "/api/user/premium-status")!;
    expect((statusCall.init.headers as Record<string, string>).Authorization).toBe("Bearer ct_token");
    expect(statusCall.init.credentials).toBe("omit");
    expect(JSON.parse(localStorage.getItem(ACCOUNT_STORAGE_KEY)!)).toMatchObject({ email: "ann@example.com", token: "ct_token" });
  });

  it("maps server errors to account tokens", async () => {
    const bridge = bridgeFor(newServer());
    await expect(bridge.verifyCode("ann@example.com", "000000")).rejects.toThrow("account_invalid_code");
    await expect(bridge.verifyCode("ann@example.com", "12")).rejects.toThrow("account_invalid_code");
    await expect(bridge.requestCode("nope")).rejects.toThrow("account_invalid_email");
    const limited = bridgeFor(
      newServer({ respond: () => new Response(JSON.stringify({ error: "rate_limited", retryAfter: 60 }), { status: 429 }) }),
    );
    await expect(limited.requestCode("ann@example.com")).rejects.toThrow("account_rate_limited");
  });

  it("stores a verified pass and falls back to it offline", async () => {
    const server = newServer({ premium: true, status: "active", pass: await makePass(passPayload()) });
    const bridge = bridgeFor(server);
    const online = await bridge.verifyCode("ann@example.com", "123456");
    expect(online).toMatchObject({ premium: true, plan: "premium", interval: "lifetime", offline: false });
    expect(online.validUntil).not.toBeNull();

    // Offline: the server can't be reached.
    server.respond = () => {
      throw new TypeError("Failed to fetch");
    };
    const offline = await bridge.check();
    expect(offline).toMatchObject({ premium: true, offline: true });

    // A fresh start reads the same pass without the network.
    expect(await bridge.status()).toMatchObject({ premium: true, offline: false });
  });

  it("trusts the server's 'no' over a stored pass, and drops the pass", async () => {
    const server = newServer({ premium: true, status: "active", pass: await makePass(passPayload()) });
    const bridge = bridgeFor(server);
    await bridge.verifyCode("ann@example.com", "123456");
    server.premium = false;
    server.status = "revoked";
    server.pass = null;
    expect(await bridge.check()).toMatchObject({ premium: false, status: "revoked", validUntil: null });
    expect(JSON.parse(localStorage.getItem(ACCOUNT_STORAGE_KEY)!).pass).toBeUndefined();
    // …so offline it's free too.
    server.respond = () => {
      throw new TypeError("offline");
    };
    expect(await bridge.check()).toMatchObject({ premium: false, offline: true });
  });

  it("refuses a pass it can't verify, and an answer about someone else", async () => {
    const forgedKey = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const server = newServer({ premium: true, status: "active", pass: await makePass(passPayload(), forgedKey.privateKey) });
    const bridge = bridgeFor(server);
    const snapshot = await bridge.verifyCode("ann@example.com", "123456");
    // Online the server's answer stands, but no offline grace comes of it.
    expect(snapshot).toMatchObject({ premium: true, validUntil: null });
    server.respond = () => {
      throw new TypeError("offline");
    };
    expect(await bridge.check()).toMatchObject({ premium: false, offline: true });

    server.respond = (path) =>
      path === "/api/user/premium-status"
        ? new Response(JSON.stringify({ email: "eve@example.com", premium: true, status: "active" }), { status: 200 })
        : null;
    await expect(bridge.check()).rejects.toThrow("account_bad_response");
  });

  it("forgets the session when the server ends it", async () => {
    const server = newServer();
    const bridge = bridgeFor(server);
    await bridge.verifyCode("ann@example.com", "123456");
    server.respond = (path) => (path === "/api/user/premium-status" ? new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }) : null);
    await expect(bridge.check()).rejects.toThrow("account_signed_out");
    expect(localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBeNull();
    expect(await bridge.status()).toBeNull();
  });

  it("signs out locally even when the server can't be reached", async () => {
    const server = newServer();
    const bridge = bridgeFor(server);
    await bridge.verifyCode("ann@example.com", "123456");
    server.respond = () => {
      throw new TypeError("offline");
    };
    await bridge.signOut();
    expect(await bridge.status()).toBeNull();
  });
});

// ---- the store ---------------------------------------------------------------------------

function snapshot(overrides: Partial<AccountSnapshot> = {}): AccountSnapshot {
  return {
    email: "ann@example.com",
    premium: false,
    plan: "free",
    status: "none",
    interval: null,
    expiresAt: null,
    validUntil: null,
    checkedAt: null,
    offline: false,
    ...overrides,
  };
}

function fakeBridge(overrides: Partial<AccountBridge> = {}): AccountBridge {
  return {
    available: async () => true,
    status: async () => null,
    requestCode: async () => {},
    verifyCode: async () => snapshot(),
    check: async () => snapshot(),
    signOut: async () => {},
    plans: async () => ({ currency: "USD", plans: [], paymentMethods: [], note: "", contact: "" }),
    requestPayment: async () => {
      throw new Error("account_plan_unavailable");
    },
    payments: async () => [],
    openPortal: async () => {},
    ...overrides,
  };
}

describe("account store", () => {
  it("says unavailable without an account server", async () => {
    const store = new AccountStore(() => fakeBridge({ available: async () => false }));
    expect(store.access).toBe("loading");
    await store.init();
    expect(store.access).toBe("unavailable");
    const none = new AccountStore(() => undefined);
    await none.init();
    expect(none.access).toBe("unavailable");
  });

  it("asks for sign-in, then unlocks when the server says Premium", async () => {
    let premium = false;
    const store = new AccountStore(() =>
      fakeBridge({
        verifyCode: async () => snapshot({ premium }),
        check: async () => snapshot({ premium, plan: premium ? "premium" : "free", status: premium ? "active" : "none" }),
      }),
    );
    await store.init();
    expect(store.access).toBe("signed-out");
    await store.verifyCode("ann@example.com", "123456");
    expect(store.access).toBe("locked");

    premium = true; // the admin confirmed the payment
    await store.check();
    expect(store.access).toBe("premium");
    expect(store.premium).toBe(true);
  });

  it("keeps asking (not 'locked') until the server has answered this session", async () => {
    let resolve!: (value: AccountSnapshot) => void;
    const store = new AccountStore(() =>
      fakeBridge({
        status: async () => snapshot(),
        check: () => new Promise((r) => (resolve = r)),
      }),
    );
    await store.init();
    expect(store.access).toBe("checking");
    const pending = store.ensureFresh();
    await vi.waitFor(() => expect(store.checking).toBe(true));
    expect(store.busy).toBe(1);
    resolve(snapshot());
    await pending;
    expect(store.access).toBe("locked");
    expect(store.busy).toBe(0);
  });

  it("opens at once on a valid pass, and closes if the server then says no", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const store = new AccountStore(() =>
      fakeBridge({
        status: async () => snapshot({ premium: true, plan: "premium", status: "active", validUntil: future }),
        check: async () => snapshot({ status: "revoked" }),
      }),
    );
    await store.init();
    expect(store.access).toBe("premium");
    await store.check();
    expect(store.access).toBe("locked");
  });

  it("ignores an expired pass", async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const store = new AccountStore(() =>
      fakeBridge({
        status: async () => snapshot({ premium: true, plan: "premium", status: "active", validUntil: past }),
        check: async () => {
          throw "account_network";
        },
      }),
    );
    await store.init();
    expect(store.premium).toBe(false);
    await store.check();
    expect(store.access).toBe("unreachable");
  });

  it("stays Premium offline on a valid pass", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const store = new AccountStore(() =>
      fakeBridge({
        status: async () => snapshot({ premium: true, validUntil: future }),
        check: async () => snapshot({ premium: true, validUntil: future, offline: true }),
      }),
    );
    await store.init();
    await store.check();
    expect(store.access).toBe("premium");
    expect(store.checkError).toBe("");
  });

  it("signs out when the server ends the session", async () => {
    const store = new AccountStore(() =>
      fakeBridge({
        status: async () => snapshot(),
        check: async () => {
          throw "account_signed_out";
        },
      }),
    );
    await store.init();
    await store.check();
    expect(store.access).toBe("signed-out");
    expect(store.notice).toMatch(/sign in again/);
  });

  it("reuses a recent answer instead of asking again", async () => {
    const check = vi.fn(async () => snapshot({ premium: true, status: "active", plan: "premium" }));
    const store = new AccountStore(() => fakeBridge({ status: async () => snapshot(), check }));
    await store.init();
    await store.ensureFresh();
    await store.ensureFresh();
    await store.ensureFresh();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("turns bridge errors into words", async () => {
    const store = new AccountStore(() =>
      fakeBridge({
        requestCode: async () => {
          throw new Error("account_rate_limited");
        },
      }),
    );
    await store.init();
    await expect(store.requestCode("ann@example.com")).rejects.toThrow(/Too many codes/);
  });
});
