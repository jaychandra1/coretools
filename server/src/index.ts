/**
 * Cloudflare Worker entry: the API under /api/, the account page and admin
 * portal (static files in public/) everywhere else, and a daily clean-up of
 * spent sign-in codes and old sessions.
 */

import { handleApi } from "./app.js";
import { ConfigError, loadConfig, type Env } from "./config.js";
import { neonDb, type Db } from "./db.js";
import { createMailer } from "./email.js";
import { json } from "./http.js";
import { servePage } from "./pages.js";

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export async function cleanUp(db: Db): Promise<void> {
  await db.query(`delete from login_codes where created_at < now() - interval '2 days'`);
  await db.query(`delete from rate_limits where window_start < now() - interval '2 days'`);
  await db.query(
    `delete from sessions
      where expires_at < now() - interval '30 days'
         or revoked_at < now() - interval '30 days'`,
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return servePage(request, env.ASSETS);
    let config;
    try {
      config = loadConfig(env);
    } catch (error) {
      console.error(error instanceof ConfigError ? `config: ${error.message}` : "config failed");
      return json(503, { error: "server_misconfigured" });
    }
    return handleApi(request, {
      db: neonDb(env.DATABASE_URL),
      config,
      mailer: createMailer(config),
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
  },

  async scheduled(_event: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(cleanUp(neonDb(env.DATABASE_URL)));
  },
};
