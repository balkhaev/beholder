export type DatabaseConfig = { DATABASE_URL: string };

export function databaseUrl(value: string): string {
  // Support the DATABASE_URL already used by the former SQLAlchemy service.
  const url = new URL(value.replace(/^postgresql\+psycopg2?:\/\//, "postgresql://"));
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must refer to PostgreSQL");
  }
  return url.toString();
}
