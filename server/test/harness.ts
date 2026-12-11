import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { handleApi } from "../src/app.js";
import { loadConfig, type Env } from "../src/config.js";
import { base64ToBytes } from "../src/crypto.js";
import type { Db } from "../src/db.js";

export const API = "https://api.example";
export const WEB_APP = "https://app.example";
export const ADMIN = "admin@example.com";

// Every migration, in order, as production gets them.
const migrations = new URL("../migrations/", import.meta.url);
const schema = readdirSync(migrations)
  .filter((name) => /^\d{4}_.+\.sql$/.test(name))
  .sort()
  .map((name) => readFileSync(new URL(name, migrations), "utf8"))
  .join("\n");

function toBase64(buffer: ArrayBuffer): string {
  return Buffer.from(buffer).toString("base64");
}

export interface Harness {
  pg: PGlite;
  db: Db;
  sent: Array<{ to: string; code: string }>;
  publicKey: CryptoKey;
  publicKeyRaw: Uint8Array;
  env: Env;
  request(path: string, init?: RequestInit & { token?: string; cookie?: string }): Promise<Response>;
  post(path: string, body: unknown, auth?: { token?: string; cookie?: string; origin?: string | null }): Promise<Response>;
  get(path: string, auth?: { token?: string; cookie?: string }): Promise<Response>;
  /** Sign in through the real flow; returns the bearer token. */
  signIn(email: string, client?: "desktop" | "web"): Promise<string>;
  /** Sign in to the portal; returns the Cookie header value. */
  signInPortal(email: string): Promise<string>;
  lastCode(email: string): string;
  reset(): Promise<void>;
}

export async function createHarness(overrides: Partial<Env> = {}): Promise<Harness> {
  const pg = new PGlite();
  await pg.exec(schema);
  const db: Db = {
    query: async <T>(text: string, params: unknown[] = []) => (await pg.query(text, params)).rows as T[],
  };
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const env: Env = {
    DATABASE_URL: "unused",
    PASS_SIGNING_KEY: toBase64(await crypto.subtle.exportKey("pkcs8", keys.privateKey)),
    CODE_PEPPER: "test-pepper-0123456789abcdefghijklmnop",
    ENVIRONMENT: "development",
    EMAIL_PROVIDER: "console",
    ADMIN_EMAILS: ADMIN,
    ALLOWED_ORIGINS: WEB_APP,
    PLAN_CURRENCY: "USD",
    PLAN_PRICES: "lifetime=29,year=12,month=2",
    PAYMENT_METHODS: JSON.stringify([{ label: "UPI", details: "owner@bank" }]),
    PAYMENT_NOTE: "Quote the reference.",
    ...overrides,
  };
  const config = loadConfig(env);
  const sent: Array<{ to: string; code: string }> = [];
  const mailer = {
    async sendLoginCode(to: string, code: string) {
      sent.push({ to, code });
    },
  };

  const request: Harness["request"] = (path, init = {}) => {
    const { token, cookie, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (cookie) headers.set("Cookie", cookie);
    return handleApi(new Request(`${API}${path}`, { ...rest, headers }), { db, config, mailer });
  };

  const post: Harness["post"] = (path, body, auth = {}) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    // The portal's own pages send their origin; tests opt out with origin: null.
    const origin = auth.origin === undefined ? (auth.cookie ? API : undefined) : auth.origin;
    if (origin) headers.Origin = origin;
    return request(path, { method: "POST", headers, body: JSON.stringify(body), token: auth.token, cookie: auth.cookie });
  };

  const get: Harness["get"] = (path, auth = {}) => request(path, { method: "GET", ...auth });

  const lastCode = (email: string) => {
    const match = sent.filter((item) => item.to === email).at(-1);
    if (!match) throw new Error(`no code sent to ${email}`);
    return match.code;
  };

  const signIn: Harness["signIn"] = async (email, client = "desktop") => {
    const asked = await post("/api/auth/request-code", { email });
    if (asked.status !== 200) throw new Error(`request-code ${asked.status}`);
    const verified = await post("/api/auth/verify-code", { email, code: lastCode(email.trim().toLowerCase()), client });
    if (verified.status !== 200) throw new Error(`verify-code ${verified.status}`);
    return ((await verified.json()) as { token: string }).token;
  };

  const signInPortal: Harness["signInPortal"] = async (email) => {
    await post("/api/auth/request-code", { email });
    const verified = await post("/api/auth/verify-code", { email, code: lastCode(email), client: "portal" });
    if (verified.status !== 200) throw new Error(`verify-code ${verified.status}`);
    const cookie = verified.headers.get("Set-Cookie") ?? "";
    return cookie.split(";")[0]!;
  };

  const reset = async () => {
    await pg.exec(`truncate users, payments, login_codes, sessions, admin_actions, rate_limits restart identity cascade`);
    sent.length = 0;
  };

  const publicKeyRaw = new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
  return { pg, db, sent, publicKey: keys.publicKey, publicKeyRaw, env, request, post, get, signIn, signInPortal, lastCode, reset };
}

/** Verify a pass the way the apps do; returns its payload or throws. */
export async function verifyPass(pass: string, publicKey: CryptoKey): Promise<Record<string, unknown>> {
  const [body, signature] = pass.split(".");
  if (!body || !signature) throw new Error("malformed pass");
  const ok = await crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    base64ToBytes(signature),
    new TextEncoder().encode(body),
  );
  if (!ok) throw new Error("bad signature");
  return JSON.parse(new TextDecoder().decode(base64ToBytes(body)));
}
