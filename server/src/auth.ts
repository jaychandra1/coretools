/**
 * Email sign-in with one-time codes, and sessions.
 *
 * - A code is 6 random digits, mailed to the address, valid 10 minutes, for
 *   5 attempts, once. Only HMAC(CODE_PEPPER, email:code) is stored, so a
 *   database leak doesn't hand out working codes. Only the newest code for
 *   an email counts.
 * - At most 5 codes per email and 20 per IP (IPv6: per /64) per hour, and
 *   at most 12 code entries per email per day and 30 per IP per hour,
 *   across all codes: someone guessing at one email gets 12 tries a day at
 *   a one-in-a-million code. Limits are atomic counters (limits.ts), so
 *   parallel requests can't slip past them. The price: someone hammering an
 *   email blocks its sign-in for the rest of that day.
 * - Asking for a code answers the same whether or not the email has an
 *   account; the account is created at the first successful sign-in.
 * - A session token is 256 random bits; only its SHA-256 is stored. The
 *   apps send it as a bearer token. The account page and admin portal get it
 *   as an HttpOnly, SameSite=Strict, __Host- cookie, and their state-changing
 *   requests must come from the API's own origin (CSRF).
 */

import type { Ctx } from "./context.js";
import {
  hmacSha256Hex,
  newLoginCode,
  newSessionToken,
  sha256Hex,
  timingSafeEqual,
} from "./crypto.js";
import { HttpError, field, json, readJson, toIso } from "./http.js";
import { enforce, ipKey } from "./limits.js";
import type { SessionClient, UserRow } from "./types.js";

export const SESSION_COOKIE = "__Host-ct_session";
const TOKEN_PATTERN = /^ct_[A-Za-z0-9_-]{43}$/;
const CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const HOUR = 3600;
const DAY = 86_400;
const CODES_PER_EMAIL_PER_HOUR = 5;
const CODES_PER_IP_PER_HOUR = 20;
const ENTRIES_PER_EMAIL_PER_DAY = 12;
const ENTRIES_PER_IP_PER_HOUR = 30;
const SESSION_DAYS: Record<SessionClient, number> = { desktop: 90, web: 30, portal: 7 };

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;
const LOCAL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;

/** Trimmed, lower-cased and checked; anything else is `invalid_email`. */
export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 320) throw new HttpError(400, "invalid_email");
  const email = raw.trim().toLowerCase();
  const at = email.indexOf("@");
  if (email.length > 254 || at < 1 || at !== email.lastIndexOf("@")) {
    throw new HttpError(400, "invalid_email");
  }
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (
    !LOCAL_PATTERN.test(local) ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..") ||
    !DOMAIN_PATTERN.test(domain)
  ) {
    throw new HttpError(400, "invalid_email");
  }
  return email;
}

function codeHash(ctx: Ctx, email: string, code: string): Promise<string> {
  return hmacSha256Hex(ctx.config.codePepper, `${email}:${code}`);
}

export async function requestCode(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  await enforce(ctx.db, [
    { key: `code:email:${email}`, window: HOUR, max: CODES_PER_EMAIL_PER_HOUR },
    { key: `code:ip:${ipKey(ctx.ip)}`, window: HOUR, max: CODES_PER_IP_PER_HOUR },
  ]);

  const code = newLoginCode();
  const [row] = await ctx.db.query<{ id: string }>(
    `insert into login_codes (email, code_hash, ip, expires_at)
     values ($1, $2, $3, now() + make_interval(mins => $4))
     returning id`,
    [email, await codeHash(ctx, email, code), ctx.ip, CODE_TTL_MINUTES],
  );
  try {
    await ctx.mailer.sendLoginCode(email, code);
  } catch (error) {
    // Never usable, but it still counts against the rate limit.
    await ctx.db.query(`update login_codes set consumed_at = now() where id = $1`, [row!.id]);
    throw error;
  }
  return json(200, { sent: true });
}

function parseClient(value: string): SessionClient {
  if (value === "desktop" || value === "web" || value === "portal") return value;
  throw new HttpError(400, "invalid_client");
}

function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

export async function verifyCode(ctx: Ctx): Promise<Response> {
  const body = await readJson(ctx.request);
  const email = normalizeEmail(body.email);
  const code = field(body, "code", 20);
  const client = parseClient(field(body, "client", 20));
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, "invalid_code");
  // Across all codes: a fresh code every few minutes doesn't buy more guesses.
  await enforce(ctx.db, [
    { key: `entry:email:${email}`, window: DAY, max: ENTRIES_PER_EMAIL_PER_DAY },
    { key: `entry:ip:${ipKey(ctx.ip)}`, window: HOUR, max: ENTRIES_PER_IP_PER_HOUR },
  ]);

  const [pending] = await ctx.db.query<{
    id: string;
    code_hash: string;
    attempts: number;
    expired: boolean;
  }>(
    `select id, code_hash, attempts, expires_at <= now() as expired
       from login_codes
      where email = $1 and consumed_at is null and created_at > now() - interval '1 hour'
      order by created_at desc
      limit 1`,
    [email],
  );
  if (!pending) throw new HttpError(400, "invalid_code");
  if (pending.expired) throw new HttpError(400, "code_expired");

  // Count the attempt before comparing, atomically, so parallel guesses
  // can't get past the limit.
  const [counted] = await ctx.db.query<{ attempts: number }>(
    `update login_codes set attempts = attempts + 1
      where id = $1 and consumed_at is null and attempts < $2
      returning attempts`,
    [pending.id, MAX_ATTEMPTS],
  );
  if (!counted) throw new HttpError(429, "too_many_attempts");

  if (!timingSafeEqual(pending.code_hash, await codeHash(ctx, email, code))) {
    throw new HttpError(counted.attempts >= MAX_ATTEMPTS ? 429 : 400, counted.attempts >= MAX_ATTEMPTS ? "too_many_attempts" : "invalid_code");
  }
  const [used] = await ctx.db.query<{ id: string }>(
    `update login_codes set consumed_at = now()
      where id = $1 and consumed_at is null
      returning id`,
    [pending.id],
  );
  if (!used) throw new HttpError(400, "invalid_code");

  const [user] = await ctx.db.query<UserRow>(
    `insert into users (email) values ($1)
     on conflict (email) do update set updated_at = users.updated_at
     returning *`,
    [email],
  );

  const token = newSessionToken();
  const days = SESSION_DAYS[client];
  const [session] = await ctx.db.query<{ expires_at: Date | string }>(
    `insert into sessions (user_id, token_hash, client, ip, user_agent, expires_at)
     values ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
     returning expires_at`,
    [
      user!.id,
      await sha256Hex(token),
      client,
      ctx.ip,
      (ctx.request.headers.get("User-Agent") ?? "").slice(0, 300),
      days,
    ],
  );

  if (client === "portal") {
    return json(200, { email }, { "Set-Cookie": sessionCookie(token, days * 86_400) });
  }
  return json(200, { token, expiresAt: toIso(session!.expires_at), email });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

export interface Session {
  sessionId: string;
  client: SessionClient;
  user: UserRow;
}

/**
 * The signed-in user, or 401. Bearer tokens must belong to an app session
 * (desktop, web) and the cookie to a portal session, so a token can't be
 * replayed through the other door.
 */
export async function authenticate(ctx: Ctx): Promise<Session> {
  const header = ctx.request.headers.get("Authorization");
  let token: string | null;
  let clients: SessionClient[];
  if (header !== null) {
    const match = /^Bearer\s+(\S+)$/.exec(header);
    token = match?.[1] ?? null;
    clients = ["desktop", "web"];
  } else {
    token = readCookie(ctx.request, SESSION_COOKIE);
    clients = ["portal"];
    const method = ctx.request.method;
    if (token && method !== "GET" && method !== "HEAD") {
      // Cookie-authenticated changes must come from our own pages.
      if (ctx.request.headers.get("Origin") !== ctx.url.origin) {
        throw new HttpError(403, "forbidden");
      }
    }
  }
  if (!token || !TOKEN_PATTERN.test(token)) throw new HttpError(401, "unauthorized");

  const [row] = await ctx.db.query<UserRow & { session_id: string; client: SessionClient }>(
    `select s.id as session_id, s.client, u.*
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1
        and s.client = any($2::text[])
        and s.revoked_at is null
        and s.expires_at > now()`,
    [await sha256Hex(token), clients],
  );
  if (!row) throw new HttpError(401, "unauthorized");

  const touch = ctx.db.query(
    `update sessions set last_seen_at = now()
      where id = $1 and last_seen_at < now() - interval '10 minutes'`,
    [row.session_id],
  );
  if (ctx.waitUntil) ctx.waitUntil(touch.catch(() => {}));
  else await touch;

  const { session_id: sessionId, client, ...user } = row;
  return { sessionId, client, user: user as UserRow };
}

export async function signOut(ctx: Ctx): Promise<Response> {
  const session = await authenticate(ctx);
  await ctx.db.query(`update sessions set revoked_at = now() where id = $1`, [session.sessionId]);
  const headers: Record<string, string> =
    session.client === "portal" ? { "Set-Cookie": sessionCookie("", 0) } : {};
  return json(204, null, headers);
}

export async function me(ctx: Ctx): Promise<Response> {
  const { user } = await authenticate(ctx);
  return json(200, {
    email: user.email,
    name: user.name,
    createdAt: toIso(user.created_at),
    admin: ctx.config.admins.has(user.email),
  });
}
