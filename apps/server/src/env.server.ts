import type { DatabaseConfig } from "@beholder/db/config";

export function databaseEnv(): DatabaseConfig {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  return { DATABASE_URL: process.env.DATABASE_URL };
}

export function publicOriginEnv(): string | undefined {
  const value = process.env.BEHOLDER_PUBLIC_ORIGIN;
  if (value === undefined) return undefined;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:")
      && !parsed.username && !parsed.password && parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      return parsed.origin;
    }
  } catch {
    // Report only the variable name, not raw (possibly sensitive) input.
  }
  throw new Error("BEHOLDER_PUBLIC_ORIGIN must be an HTTP(S) origin with no path, query or fragment");
}
