/**
 * Rate limits on atomic counters (table rate_limits, migration 0002).
 *
 * Every limit is a fixed window: `hits` counts requests for a key since the
 * window started. All of a request's counters go up in ONE statement before
 * the request does anything, so a burst of parallel requests can't get past
 * a limit, and a refused request still counts.
 */

import type { Db } from "./db.js";
import { HttpError } from "./http.js";

export interface Limit {
  key: string;
  /** Window length in seconds. */
  window: number;
  /** Most hits allowed per window. */
  max: number;
}

/** Count one hit on every limit; 429 `rate_limited` if any is over. */
export async function enforce(db: Db, limits: Limit[]): Promise<void> {
  const rows = await db.query<{ key: string; hits: number; start: number; now: number }>(
    `insert into rate_limits (key, window_start, hits)
     select t.key, to_timestamp(floor(extract(epoch from now()) / t.win) * t.win), 1
       from unnest($1::text[], $2::int[]) as t(key, win)
     on conflict (key, window_start) do update set hits = rate_limits.hits + 1
     returning key, hits, extract(epoch from window_start)::float8 as start,
               extract(epoch from now())::float8 as now`,
    [limits.map((limit) => limit.key), limits.map((limit) => limit.window)],
  );
  let retryAfter = 0;
  for (const row of rows) {
    const limit = limits.find((candidate) => candidate.key === row.key);
    if (limit && row.hits > limit.max) {
      retryAfter = Math.max(retryAfter, Math.ceil(Number(row.start) + limit.window - Number(row.now)));
    }
  }
  if (retryAfter > 0) throw new HttpError(429, "rate_limited", Math.max(60, retryAfter));
}

/**
 * The key an address is limited by. IPv6 by its /64, the block one
 * subscriber usually gets: rotating addresses inside it counts as one.
 */
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const lower = ip.toLowerCase().split("%")[0]!;
  const [head = "", tail] = lower.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups
    .slice(0, 4)
    .map((group) => group.padStart(4, "0"))
    .join(":")}::/64`;
}
