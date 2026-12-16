import { swaggerUI } from "@hono/swagger-ui";
import type { Database } from "@beholder/db";
import { adventurers, items } from "@beholder/db/schema/index";
import { asc, gt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { z } from "zod";
import { id, lootInput, orderInput } from "./inputs";
import { asSafeNumber, depositLoot, idempotent, purchase } from "./ledger";
import { openapi } from "./openapi";

const requestLimit = 8 * 1024;
const invalid = { error: "invalid_request", message: "Expected valid JSON and the documented fields." };
const databaseUnavailable = { error: "temporarily_unavailable", message: "The ledger is temporarily unavailable. Retry with the same key." };

async function readJson<T>(req: { json(): Promise<unknown> }, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    const checked = schema.safeParse(await req.json());
    return checked.success ? checked.data : undefined;
  } catch {
    // Invalid client JSON must not become a 500 or disclose request data.
    return undefined;
  }
}

function databaseFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  while (error instanceof Error && !seen.has(error)) {
    seen.add(error);
    const code = "code" in error ? String(error.code) : "";
    if (
      code.startsWith("08") ||
      ["40001", "40P01", "53300", "55P03", "57014", "57P01", "57P03",
        "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN"].includes(code) ||
      error.message === "timeout exceeded when trying to connect"
    ) return true;
    error = error.cause;
  }
  return false;
}

export function createApp(db: Database) {
  const app = new Hono();
  app.onError((cause, c) => {
    if (databaseFailure(cause)) {
      c.header("Retry-After", "1");
      return c.json(databaseUnavailable, 503);
    }
    // A DB driver error message can include a statement or parameter (a key).
    console.error("Beholder request failed:", cause.name);
    return c.json({ error: "internal_error", message: "The ledger operation could not be completed." }, 500);
  });
  app.use("/api/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use("/api/v1/*", bodyLimit({
    maxSize: requestLimit,
    onError: (c) => c.json({ error: "request_too_large", message: "JSON requests are limited to 8 KiB." }, 413),
  }));

  app.get("/healthz", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      // Ready only if all required tables exist, not merely a live socket.
      await db.execute(sql`
        SELECT (SELECT id FROM adventurers LIMIT 0), (SELECT id FROM items LIMIT 0),
               (SELECT id FROM orders LIMIT 0), (SELECT id FROM loot LIMIT 0),
               (SELECT key FROM idempotency_records LIMIT 0)
      `);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });

  app.get("/api/v1/menu", async (c) => {
    const rows = await db.select().from(items).where(gt(items.stock, 0n)).orderBy(asc(items.id));
    return c.json(rows.map((item) => ({
      id: item.id, name: item.name, category: item.category,
      price_gp: asSafeNumber(item.priceGp), stock: asSafeNumber(item.stock),
    })));
  });

  app.get("/api/v1/adventurers", async (c) => {
    const rows = await db.select().from(adventurers).orderBy(asc(adventurers.id));
    return c.json(rows.map((hero) => ({
      id: hero.id, name: hero.name, character_class: hero.characterClass, gold_pieces: asSafeNumber(hero.goldPieces),
    })));
  });

  app.post("/api/v1/orders", async (c) => {
    const input = await readJson(c.req, orderInput);
    if (!input) return c.json(invalid, 422);
    const result = await idempotent(db, "POST /api/v1/orders", input, (tx) => purchase(tx, input));
    return c.json(result.body, result.status);
  });

  app.post("/api/v1/adventurers/:adventurer_id/loot", async (c) => {
    const param = c.req.param("adventurer_id");
    const hero = id.safeParse(/^\d+$/.test(param) ? Number(param) : NaN);
    const input = await readJson(c.req, lootInput);
    if (!hero.success || !input) return c.json(invalid, 422);
    const result = await idempotent(
      db, `POST /api/v1/adventurers/${hero.data}/loot`, input, (tx) => depositLoot(tx, hero.data, input),
    );
    return c.json(result.body, result.status);
  });

  app.get("/openapi.json", (c) => c.json(openapi));
  app.get("/docs", swaggerUI({ url: "/openapi.json" }));
  return app;
}
