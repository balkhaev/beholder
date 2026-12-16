import type { DatabaseConfig } from "@beholder/db/config";

export function databaseEnv(): DatabaseConfig {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return { DATABASE_URL: process.env.DATABASE_URL };
}
