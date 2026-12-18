import type { Database } from "@beholder/db";
import { adventurers, items } from "@beholder/db/schema/index";
import { asc, gt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { z } from "zod";
import { registerDocs } from "./docs";
import { demoResetInput, id, lootInput, orderInput } from "./inputs";
import { asSafeNumber, depositLoot, idempotent, purchase, resetDemo, type Outcome } from "./ledger";
import { openapi } from "./openapi";
import { measurePg, observeLedger, traceRequests, traceResult, type TraceEnv } from "./tracing";

const requestLimit = 8 * 1024;
const invalid = { error: "invalid_request", message: "Expected valid JSON and the documented fields." };
const unsupportedMediaType = { error: "unsupported_media_type", message: "Mutation requests must use an application/json content type." };
const forbiddenOrigin = { error: "forbidden_origin", message: "Browser writes must come from the same origin as the tavern." };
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

function isJsonMediaType(value?: string): boolean {
  const mediaType = value?.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json"
    || (mediaType !== undefined && /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType));
}

type AppOptions = { publicOrigin?: string; demoResetEnabled?: boolean; traceLogEnabled?: boolean };

function ledgerResponse(c: Context<TraceEnv>, result: Outcome, success: "paid" | "loot_applied" | "reset") {
  const code = result.status < 400 ? (result.replayed ? "idempotent_replay" : success) : result.body.error;
  traceResult(c, code, result.replayed);
  return c.json(result.body, result.status);
}

export function createApp(db: Database, { publicOrigin, demoResetEnabled = false, traceLogEnabled = false }: AppOptions = {}) {
  const app = new Hono<TraceEnv>();
  app.use("*", traceRequests(traceLogEnabled));
  const protectMutation = createMiddleware<TraceEnv>(async (c, next) => {
    // When set, the public origin is deployment configuration rather than
    // request data. Local Compose/Vite preserve Host and serve plain HTTP.
    // Forwarded headers are deliberately not trusted here.
    const expectedOrigin = publicOrigin ?? new URL(c.req.url).origin;
    const origin = c.req.header("origin");
    if (c.req.header("sec-fetch-site") === "cross-site"
      || (origin !== undefined && origin !== expectedOrigin)) {
      traceResult(c, "forbidden_origin");
      return c.json(forbiddenOrigin, 403);
    }
    // A JSON parser does not imply a JSON Content-Type. Enforce it explicitly
    // before parsing so ordinary cross-origin browser media types cannot write.
    if (!isJsonMediaType(c.req.header("content-type"))) {
      traceResult(c, "unsupported_media_type");
      return c.json(unsupportedMediaType, 415);
    }
    await next();
  });
  app.onError((cause, c) => {
    if (databaseFailure(cause)) {
      traceResult(c, "temporarily_unavailable");
      c.header("Retry-After", "1");
      return c.json(databaseUnavailable, 503);
    }
    // The opt-in request logger records the outcome without inspecting the error.
    traceResult(c, "internal_error");
    return c.json({ error: "internal_error", message: "The ledger operation could not be completed." }, 500);
  });
  app.use("/api/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use("/api/v1/*", bodyLimit({
    maxSize: requestLimit,
    onError: (c) => {
      traceResult(c as Context<TraceEnv>, "request_too_large");
      return c.json({ error: "request_too_large", message: "JSON requests are limited to 8 KiB." }, 413);
    },
  }));

  app.get("/healthz", async (c) => {
    c.header("Cache-Control", "no-store");
    try {
      // Check the required columns/permissions without reading ledger rows.
      await measurePg(c, "pg.health", () => db.execute(sql`
        SELECT (SELECT ROW(id, name, character_class, gold_pieces, is_cursed) FROM adventurers LIMIT 0),
               (SELECT ROW(id, name, category, price_gp, stock) FROM items LIMIT 0),
               (SELECT ROW(id, adventurer_id, item_id, quantity, total_gp, status, created_at) FROM orders LIMIT 0),
               (SELECT ROW(id, adventurer_id, gold_earned, created_at) FROM loot LIMIT 0),
               (SELECT ROW(key, fingerprint, status_code, response_body, created_at) FROM idempotency_records LIMIT 0)
      `));
      return c.json({ status: "ok" });
    } catch {
      traceResult(c, "temporarily_unavailable");
      return c.json({ status: "unavailable" }, 503);
    }
  });

  app.get("/api/v1/menu", async (c) => {
    const rows = await measurePg(c, "pg.menu.list", () => db.select().from(items).where(gt(items.stock, 0n)).orderBy(asc(items.id)));
    return c.json(rows.map((item) => ({
      id: item.id, name: item.name, category: item.category,
      price_gp: asSafeNumber(item.priceGp), stock: asSafeNumber(item.stock),
    })));
  });

  app.get("/api/v1/adventurers", async (c) => {
    const rows = await measurePg(c, "pg.adventurers.list", () => db.select().from(adventurers).orderBy(asc(adventurers.id)));
    return c.json(rows.map((hero) => ({
      id: hero.id, name: hero.name, character_class: hero.characterClass, gold_pieces: asSafeNumber(hero.goldPieces),
      is_cursed: hero.isCursed,
    })));
  });

  app.post("/api/v1/orders", protectMutation, async (c) => {
    const input = await readJson(c.req, orderInput);
    if (!input) {
      traceResult(c, "invalid_request");
      return c.json(invalid, 422);
    }
    const result = await idempotent(
      db, "POST /api/v1/orders", input, (tx, observe) => purchase(tx, input, observe), false, observeLedger(c),
    );
    return ledgerResponse(c, result, "paid");
  });

  app.post("/api/v1/adventurers/:adventurer_id/loot", protectMutation, async (c) => {
    const param = c.req.param("adventurer_id");
    const hero = id.safeParse(/^\d+$/.test(param) ? Number(param) : NaN);
    const input = await readJson(c.req, lootInput);
    if (!hero.success || !input) {
      traceResult(c, "invalid_request");
      return c.json(invalid, 422);
    }
    const result = await idempotent(
      db, `POST /api/v1/adventurers/${hero.data}/loot`, input,
      (tx, observe) => depositLoot(tx, hero.data, input, observe), false, observeLedger(c),
    );
    return ledgerResponse(c, result, "loot_applied");
  });

  app.get("/api/v1/demo/reset", (c) => c.json({ enabled: demoResetEnabled }));

  app.post("/api/v1/demo/reset", protectMutation, async (c) => {
    if (!demoResetEnabled) {
      traceResult(c, "demo_reset_disabled");
      return c.json({ error: "demo_reset_disabled", message: "This deployment does not allow demo reset." }, 404);
    }
    const input = await readJson(c.req, demoResetInput);
    if (!input) {
      traceResult(c, "invalid_request");
      return c.json(invalid, 422);
    }
    const result = await idempotent(
      db, "POST /api/v1/demo/reset", input, (tx, observe) => resetDemo(tx, input, observe), true, observeLedger(c),
    );
    return ledgerResponse(c, result, "reset");
  });

  app.get("/openapi.json", (c) => c.json(openapi));
  registerDocs(app);
  return app;
}
