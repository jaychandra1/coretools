/**
 * Applies server/migrations/*.sql to the database in DATABASE_URL, in
 * order, each once and in its own transaction.
 *
 *   DATABASE_URL='postgres://…' npm run migrate
 */
import { Pool } from "@neondatabase/serverless";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to the Neon connection string first.");
  process.exit(1);
}

const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
const files = readdirSync(dir).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();

const pool = new Pool({ connectionString: url });
const client = await pool.connect();
try {
  await client.query(
    `create table if not exists schema_migrations (
       name text primary key,
       applied_at timestamptz not null default now()
     )`,
  );
  const { rows } = await client.query(`select name from schema_migrations`);
  const applied = new Set(rows.map((row) => row.name));
  for (const name of files) {
    if (applied.has(name)) continue;
    process.stdout.write(`applying ${name}… `);
    await client.query("begin");
    try {
      await client.query(readFileSync(dir + name, "utf8"));
      await client.query(`insert into schema_migrations (name) values ($1)`, [name]);
      await client.query("commit");
      console.log("done");
    } catch (error) {
      await client.query("rollback");
      console.log("failed");
      throw error;
    }
  }
  console.log("Database is up to date.");
} finally {
  client.release();
  await pool.end();
}
