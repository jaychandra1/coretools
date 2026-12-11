/**
 * The one thing the handlers need from Postgres: run a parameterized
 * statement and get its rows. Production: Neon's HTTP driver (no
 * connection to hold open, which suits a Worker). Tests: PGlite.
 *
 * There are no interactive transactions over HTTP, so every change that
 * must happen together is ONE statement (CTEs), which Postgres runs
 * atomically.
 */

import { neon } from "@neondatabase/serverless";

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export function neonDb(connectionString: string): Db {
  const sql = neon(connectionString);
  return {
    query: <T>(text: string, params: unknown[] = []) =>
      sql.query(text, params) as unknown as Promise<T[]>,
  };
}
