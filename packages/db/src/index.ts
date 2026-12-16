import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { databaseUrl, type DatabaseConfig } from "./config";
import { relations } from "./relations";

export function createDb(env: DatabaseConfig, maintenance = false) {
  const pool = new pg.Pool({
    connectionString: databaseUrl(env.DATABASE_URL),
    max: maintenance ? 2 : 8,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 15_000,
    statement_timeout: maintenance ? 30_000 : 5_000,
    lock_timeout: maintenance ? 10_000 : 1_500,
  });
  // An idle client may disconnect between requests. The pool replaces it;
  // without this listener an otherwise recoverable idle error exits Node.
  pool.on("error", () => console.error("An idle PostgreSQL connection was closed."));
  return drizzle({ client: pool, relations });
}

export type Database = ReturnType<typeof createDb>;
