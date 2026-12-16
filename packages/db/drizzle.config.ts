import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./src/config";

export default defineConfig({
  schema: "./src/schema/index.ts",
  out: "./src/migrations/generated",
  dialect: "postgresql",
  schemaFilter: ["public"],
  dbCredentials: {
    url: process.env.DATABASE_URL ? databaseUrl(process.env.DATABASE_URL) : "",
  },
});
