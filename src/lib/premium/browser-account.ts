/**
 * The account bridge for the browser build (/app on the website): fetch to
 * the account server, which lives on another origin and allows this one by
 * CORS. Requests never carry cookies (credentials: "omit"); the session is a
 * bearer token kept in localStorage with the last Premium pass.
 *
 * Mirrors src-tauri/src/account.rs: same endpoints, same error tokens, and
 * the server is the only judge of Premium — a pass only stands in for it
 * while the server can't be reached.
 */

import { readSetting, writeSetting } from "../local-setting";
import { importPassKey, verifyPass, type PassPayload } from "./pass";
import type {
  AccountBridge,
  AccountError,
  AccountSnapshot,
  BillingInterval,
  PaymentRequest,
  PlanCatalog,
  PremiumStatus,
} from "./types";

/** Where the session is kept (shown to the user as "kept on this device"). */
export const ACCOUNT_STORAGE_KEY = "coretools.account";
const REQUEST_TIMEOUT_MS = 20_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLANS: readonly BillingInterval[] = ["lifetime", "year", "month"];

interface StoredSession {
  email: string;
  token: string;
  pass?: string;
  checkedAt?: string;
}

export interface BrowserAccountOptions {
  /** The server's origin; "" = not configured. */
  apiBase: string;
  /** Raw Ed25519 public key, base64; "" = no offline passes. */
  passKey: string;
  fetch?: typeof fetch;
  openWindow?: (url: string) => void;
}

function fail(token: AccountError): never {
  throw new Error(token);
}

function load(): StoredSession | null {
  const raw = readSetting(ACCOUNT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as StoredSession;
    if (typeof value.email === "string" && typeof value.token === "string") return value;
  } catch {
    // fall through
  }
  writeSetting(ACCOUNT_STORAGE_KEY, null);
  return null;
}

function save(session: StoredSession | null): void {
  writeSetting(ACCOUNT_STORAGE_KEY, session ? JSON.stringify(session) : null);
}

const ERRORS: Record<string, AccountError> = {
  invalid_email: "account_invalid_email",
  invalid_code: "account_invalid_code",
  code_expired: "account_code_expired",
  rate_limited: "account_rate_limited",
  too_many_attempts: "account_too_many_attempts",
  plan_unavailable: "account_plan_unavailable",
};

function snapshotFromPass(
  session: StoredSession,
  payload: PassPayload | null,
  offline: boolean,
): AccountSnapshot {
  return {
    email: session.email,
    premium: payload !== null,
    plan: payload ? payload.plan : "free",
    status: payload ? "active" : "none",
    interval: payload?.interval ?? null,
    expiresAt: payload?.premiumUntil ? new Date(payload.premiumUntil * 1000).toISOString() : null,
    validUntil: payload ? new Date(payload.exp * 1000).toISOString() : null,
    checkedAt: session.checkedAt ?? null,
    offline,
  };
}

export function createBrowserAccount(options: BrowserAccountOptions): AccountBridge {
  const base = options.apiBase.replace(/\/+$/, "");
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const configured = (() => {
    try {
      const url = new URL(base);
      return url.origin === base && (url.protocol === "https:" || url.hostname === "localhost");
    } catch {
      return false;
    }
  })();

  async function call<T>(
    path: string,
    init: { method?: "GET" | "POST"; body?: unknown; token?: string } = {},
  ): Promise<T> {
    if (!configured) fail("account_unavailable");
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    if (init.token) headers.Authorization = `Bearer ${init.token}`;
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        credentials: "omit",
        mode: "cors",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      fail("account_network");
    }
    if (response.status === 204) return undefined as T;
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // handled below
    }
    if (response.ok) {
      if (data === null || typeof data !== "object") fail("account_bad_response");
      return data as T;
    }
    if (response.status === 401) fail("account_signed_out");
    const token = (data as { error?: unknown } | null)?.error;
    const mapped = typeof token === "string" ? ERRORS[token] : undefined;
    if (mapped) fail(mapped);
    fail(response.status >= 500 ? "account_server" : "account_bad_response");
  }

  async function offlineSnapshot(session: StoredSession): Promise<AccountSnapshot> {
    const key = await importPassKey(options.passKey);
    const payload = session.pass ? await verifyPass(session.pass, session.email, key) : null;
    return snapshotFromPass(session, payload, true);
  }

  const bridge: AccountBridge = {
    async available() {
      return configured;
    },

    async status() {
      const session = load();
      if (!session) return null;
      const key = await importPassKey(options.passKey);
      const payload = session.pass ? await verifyPass(session.pass, session.email, key) : null;
      return snapshotFromPass(session, payload, false);
    },

    async requestCode(email) {
      const trimmed = email.trim();
      if (trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) fail("account_invalid_email");
      await call("/api/auth/request-code", { method: "POST", body: { email: trimmed } });
    },

    async verifyCode(email, code) {
      const trimmed = email.trim().toLowerCase();
      if (!/^\d{6}$/.test(code.trim())) fail("account_invalid_code");
      const result = await call<{ token?: unknown; email?: unknown }>("/api/auth/verify-code", {
        method: "POST",
        body: { email: trimmed, code: code.trim(), client: "web" },
      });
      if (typeof result.token !== "string" || result.email !== trimmed) fail("account_bad_response");
      const previous = load();
      save({ email: trimmed, token: result.token });
      if (previous && previous.token !== result.token) {
        call("/api/auth/sign-out", { method: "POST", body: {}, token: previous.token }).catch(() => {});
      }
      return bridge.check();
    },

    async check() {
      const session = load();
      if (!session) fail("account_signed_out");
      let status: {
        email?: unknown;
        premium?: unknown;
        plan?: unknown;
        status?: unknown;
        interval?: unknown;
        expiresAt?: unknown;
        pass?: unknown;
      };
      try {
        status = await call("/api/user/premium-status", { token: session.token });
      } catch (error) {
        const token = error instanceof Error ? error.message : "";
        if (token === "account_signed_out") {
          // Only forget the session this answer was about.
          if (load()?.token === session.token) save(null);
          throw error;
        }
        if (token === "account_unavailable") throw error;
        return offlineSnapshot(session);
      }
      if (status.email !== session.email || typeof status.premium !== "boolean") {
        fail("account_bad_response");
      }
      const premium = status.premium;
      const statuses: PremiumStatus[] = ["none", "active", "revoked", "expired"];
      const premiumStatus = statuses.includes(status.status as PremiumStatus)
        ? (status.status as PremiumStatus)
        : premium
          ? "active"
          : "none";
      if (premium && premiumStatus !== "active") fail("account_bad_response");

      const key = await importPassKey(options.passKey);
      const payload =
        premium && typeof status.pass === "string"
          ? await verifyPass(status.pass, session.email, key)
          : null;
      const checkedAt = new Date().toISOString();
      // Still the same session? (A sign-out or new sign-in may have raced us.)
      if (load()?.token === session.token) {
        save({
          email: session.email,
          token: session.token,
          pass: payload ? (status.pass as string) : undefined,
          checkedAt,
        });
      }
      const interval = PLANS.includes(status.interval as BillingInterval)
        ? (status.interval as BillingInterval)
        : null;
      return {
        email: session.email,
        premium,
        plan: premium && status.plan !== "free" ? (status.plan as AccountSnapshot["plan"]) : "free",
        status: premiumStatus,
        interval: premium ? interval : null,
        expiresAt: premium && typeof status.expiresAt === "string" ? status.expiresAt : null,
        validUntil: payload ? new Date(payload.exp * 1000).toISOString() : null,
        checkedAt,
        offline: false,
      };
    },

    async signOut() {
      const session = load();
      save(null);
      if (session) {
        await call("/api/auth/sign-out", { method: "POST", body: {}, token: session.token }).catch(
          () => {},
        );
      }
    },

    async plans() {
      return call<PlanCatalog>("/api/plans");
    },

    async requestPayment(plan) {
      if (!PLANS.includes(plan)) fail("account_plan_unavailable");
      const session = load();
      if (!session) fail("account_signed_out");
      return call<PaymentRequest>("/api/billing/payment-requests", {
        method: "POST",
        body: { plan },
        token: session.token,
      });
    },

    async payments() {
      const session = load();
      if (!session) fail("account_signed_out");
      const result = await call<{ payments?: PaymentRequest[] }>("/api/billing/payments", {
        token: session.token,
      });
      return Array.isArray(result.payments) ? result.payments : [];
    },

    async openPortal() {
      if (!configured) fail("account_unavailable");
      const url = `${base}/account/`;
      if (options.openWindow) options.openWindow(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    },
  };
  return bridge;
}
