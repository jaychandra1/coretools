/**
 * The account server on your machine, with nothing to set up: the real API
 * handlers and SQL on PGlite (Postgres in WebAssembly, kept in .local-db/),
 * sign-in codes printed here instead of emailed, and the account page and
 * admin portal served exactly as the Worker serves them.
 *
 *   npm run dev:local                 → http://localhost:8787
 *   ADMIN_EMAILS=you@example.com npm run dev:local
 *
 * Point the app at it with VITE_ACCOUNT_API=http://localhost:8787 (web,
 * `npm run dev` in the repository root) or CORETOOLS_ACCOUNT_API (desktop
 * debug build). Development only: never expose it.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { handleApi } from "../src/app.js";
import { loadConfig, type Env } from "../src/config.js";
import type { Db } from "../src/db.js";
import { cleanUp } from "../src/index.js";
import { servePage, type Assets } from "../src/pages.js";

const PORT = Number(process.env.PORT ?? 8787);
const ROOT = resolve(process.argv[2] ?? process.cwd());
const PUBLIC = join(ROOT, "public");
const DATA = process.env.LOCAL_DB_DIR ? resolve(process.env.LOCAL_DB_DIR) : join(ROOT, ".local-db");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** Workers Static Assets' "auto-trailing-slash", for public/. */
const assets: Assets = {
  async fetch(request) {
    const url = new URL(request.url);
    let path = decodeURIComponent(url.pathname);
    const file = normalize(join(PUBLIC, path));
    if (!file.startsWith(PUBLIC + sep) && file !== PUBLIC) return new Response("Not found", { status: 404 });
    if (!path.endsWith("/") && existsSync(join(file, "index.html"))) {
      return Response.redirect(new URL(`${path}/`, url).toString(), 307);
    }
    const target = path.endsWith("/") ? join(file, "index.html") : file;
    try {
      const body = await readFile(target);
      return new Response(body, { headers: { "Content-Type": TYPES[extname(target)] ?? "application/octet-stream" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
};

async function openDatabase(): Promise<{ db: Db; pg: PGlite }> {
  mkdirSync(DATA, { recursive: true });
  const pg = new PGlite(join(DATA, "pg"));
  // Same bookkeeping as scripts/migrate.mjs. A database made before it
  // existed already has 0001 (its users table).
  await pg.exec(
    `create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`,
  );
  const legacy = await pg.query<{ exists: boolean }>(`select to_regclass('public.users') is not null as exists`);
  if (legacy.rows[0]?.exists) {
    await pg.query(`insert into schema_migrations (name) values ('0001_init.sql') on conflict do nothing`);
  }
  const applied = new Set((await pg.query<{ name: string }>(`select name from schema_migrations`)).rows.map((row) => row.name));
  for (const name of readdirSync(join(ROOT, "migrations")).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort()) {
    if (applied.has(name)) continue;
    await pg.exec(readFileSync(join(ROOT, "migrations", name), "utf8"));
    await pg.query(`insert into schema_migrations (name) values ($1)`, [name]);
    console.log(`Applied ${name} to the local database (.local-db/).`);
  }
  const db: Db = {
    query: async <T>(text: string, params: unknown[] = []) => (await pg.query(text, params)).rows as T[],
  };
  return { db, pg };
}

/** One signing key per local database, so passes survive restarts. */
async function signingKey(): Promise<{ pkcs8: string; publicKey: string }> {
  const file = join(DATA, "pass-key.json");
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const keys = {
    pkcs8: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
    publicKey: Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64"),
  };
  writeFileSync(file, JSON.stringify(keys));
  return keys;
}

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(name, v));
    else if (value !== undefined) headers.set(name, value);
  }
  headers.set("CF-Connecting-IP", req.socket.remoteAddress ?? "127.0.0.1");
  const body = chunks.length && req.method !== "GET" && req.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
  return new Request(`http://localhost:${PORT}${req.url ?? "/"}`, { method: req.method, headers, body });
}

async function send(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name === "set-cookie") return;
    headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

const { db } = await openDatabase();
await cleanUp(db);
const keys = await signingKey();
const env: Env = {
  DATABASE_URL: "local",
  PASS_SIGNING_KEY: keys.pkcs8,
  CODE_PEPPER: "local-development-pepper-not-secret-0123456789",
  ENVIRONMENT: "development",
  EMAIL_PROVIDER: "console",
  ADMIN_EMAILS: process.env.ADMIN_EMAILS ?? "admin@example.com",
  ALLOWED_ORIGINS:
    process.env.ALLOWED_ORIGINS ?? "http://localhost:1420,http://localhost:1421,http://localhost:4180",
  PLAN_CURRENCY: process.env.PLAN_CURRENCY ?? "USD",
  PLAN_PRICES: process.env.PLAN_PRICES ?? "lifetime=29,year=12,month=2",
  PAYMENT_METHODS:
    process.env.PAYMENT_METHODS ??
    JSON.stringify([
      { label: "UPI", details: "yourname@bank" },
      { label: "Bank transfer", details: "Account 0000 0000 · IFSC TEST0000000" },
    ]),
  PAYMENT_NOTE: process.env.PAYMENT_NOTE ?? "Put the reference in the payment's note. Premium turns on once it's confirmed.",
  SALES_CONTACT: process.env.SALES_CONTACT ?? "mailto:sales@example.com",
};
const config = loadConfig(env);
const mailer = {
  async sendLoginCode(to: string, code: string) {
    console.log(`\n  ✉  sign-in code for ${to}: ${code}\n`);
  },
};

createServer(async (req, res) => {
  try {
    const request = await toRequest(req);
    const url = new URL(request.url);
    const response = url.pathname.startsWith("/api/")
      ? await handleApi(request, { db, config, mailer })
      : await servePage(request, assets);
    await send(res, response);
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`CoreTools account server (local) on http://localhost:${PORT}`);
  console.log(`  account page  http://localhost:${PORT}/account/`);
  console.log(`  admin portal  http://localhost:${PORT}/admin/   (admins: ${env.ADMIN_EMAILS})`);
  console.log(`  pass key      VITE_PREMIUM_PUBKEY=${keys.publicKey}`);
  console.log("Sign-in codes are printed here.");
});
