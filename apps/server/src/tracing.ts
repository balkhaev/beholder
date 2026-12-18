import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

const operationNames = [
  "pg.transaction", "pg.health", "pg.menu.list", "pg.adventurers.list",
  "pg.receipt.lock", "pg.receipt.claim", "pg.receipt.lookup", "pg.receipt.store",
  "pg.item.lock", "pg.item.decrement", "pg.adventurer.lock", "pg.adventurer.debit",
  "pg.adventurer.credit", "pg.order.insert", "pg.loot.insert", "pg.reset.lock",
  "pg.reset.adventurers.read", "pg.reset.items.read", "pg.reset.orders.clear", "pg.reset.loot.clear",
  "pg.reset.adventurers.restore", "pg.reset.items.restore", "pg.reset.receipts.stale",
] as const;
export type PgOperation = typeof operationNames[number];
type Span = [PgOperation, startMs: number, durationMs: number, outcome: "ok" | "error"];
type Query<T> = () => PromiseLike<T>;
export type PgStepObserver = <T>(operation: PgOperation, query: Query<T>) => Promise<T>;
export type LedgerObserver = Readonly<{
  transaction: <T>(query: Query<T>) => Promise<T>;
  step: PgStepObserver;
}>;

const resultCodes = new Set([
  "ok", "paid", "loot_applied", "reset", "idempotent_replay",
  "out_of_stock", "cannot_read_magic", "cursed_no_potions", "not_enough_gold", "idempotency_key_reused",
  "stale_idempotency_key", "item_not_found", "adventurer_not_found", "balance_limit_exceeded",
  "demo_reset_disabled", "demo_reset_not_pristine", "invalid_request", "unsupported_media_type",
  "forbidden_origin", "request_too_large", "temporarily_unavailable", "internal_error", "not_found",
]);
type TraceState = {
  start: number;
  pgMs: number;
  pgCalls: number;
  spans: (Span | undefined)[];
  truncated: boolean;
  result?: string;
  replayed?: true;
};
export type TraceEnv = { Variables: { requestTrace: TraceState } };

const traceparentV00 = /^00-([a-f0-9]{32})-([a-f0-9]{16})-[a-f0-9]{2}$/;
const zeroTrace = "0".repeat(32);
const zeroParent = "0".repeat(16);

function requestTraceId(header: string | undefined): string {
  // Support the canonical v00 format only. Never copy other fields, combined
  // header values, all-zero IDs, flags or trace state into a response/log.
  const match = header?.length === 55 ? traceparentV00.exec(header) : null;
  if (match && match[1] !== zeroTrace && match[2] !== zeroParent) return match[1]!;
  let id: string;
  do { id = randomBytes(16).toString("hex"); } while (id === zeroTrace);
  return id;
}

function routeKind(path: string, method: string) {
  // Match static method/path categories only, never raw request strings.
  if (method === "GET" || method === "HEAD") {
    switch (path) {
      case "/api/v1/menu": return "menu";
      case "/api/v1/adventurers": return "adventurers";
      case "/api/v1/demo/reset": return "reset-check";
      case "/healthz": return "health";
      case "/openapi.json": return "openapi";
      case "/docs":
      case "/docs/init.js":
      case "/docs/assets/swagger-ui-5.36.0/swagger-ui.css":
      case "/docs/assets/swagger-ui-5.36.0/swagger-ui-bundle.js": return "docs";
    }
  } else if (method === "POST") {
    if (path === "/api/v1/orders") return "order";
    if (path === "/api/v1/demo/reset") return "reset";
    if (/^\/api\/v1\/adventurers\/[^/]+\/loot$/.test(path)) return "loot";
  }
  return "unmatched";
}

function methodKind(method: string) {
  return method === "GET" || method === "POST" || method === "HEAD" || method === "OPTIONS" ? method : "OTHER";
}

const formatMs = (ms: number) => ms.toFixed(2);
const roundMs = (ms: number) => Number(formatMs(ms));
const flowSpanLimit = 24;
const flowByteLimit = 3072;

export function traceResult(c: Context<TraceEnv>, candidate: unknown, replayed?: true): void {
  const trace = c.get("requestTrace");
  if (typeof candidate === "string" && resultCodes.has(candidate)) trace.result = candidate;
  if (replayed === true) trace.replayed = true;
}

function encodeFlow(trace: TraceState, route: ReturnType<typeof routeKind>, method: ReturnType<typeof methodKind>, status: number) {
  const spans = trace.spans.filter((span): span is Span => span !== undefined);
  const result = trace.result ?? (status < 300 && status >= 200 ? "ok" : status === 404 ? "not_found" : undefined);
  const body = {
    v: 1, route, method, status,
    ...(result === undefined ? {} : { result }),
    ...(trace.replayed === true ? { replayed: true } : {}),
    spans, truncated: trace.truncated,
  };
  let encoded = JSON.stringify(body);
  // Cap both event count and byte size. Fixed ASCII labels and numbers are
  // the only inputs; this fallback still preserves the route and outcome.
  while (Buffer.byteLength(encoded) > flowByteLimit && spans.length) {
    spans.pop();
    body.truncated = true;
    encoded = JSON.stringify(body);
  }
  return encoded;
}
const requestLogLimit = 60; // Per API process in a one-minute diagnostic window.
const requestLogWindowMs = 60_000;

export function traceRequests(logEnabled = false) {
  let windowStart = -requestLogWindowMs;
  let logsInWindow = 0;
  return createMiddleware<TraceEnv>(async (c, next) => {
    const start = performance.now();
    const traceId = requestTraceId(c.req.header("traceparent"));
    const trace: TraceState = { start, pgMs: 0, pgCalls: 0, spans: [], truncated: false };
    c.set("requestTrace", trace);
    await next();

    // Hono's onError and normal responses both reach this point. These
    // timings stop at response construction, not transfer or browser decode.
    const end = performance.now();
    const app = formatMs(end - start);
    const pg = trace.pgCalls > 0 ? formatMs(trace.pgMs) : undefined;
    c.header("X-Trace-Id", traceId);
    c.header("Server-Timing", `app;dur=${app}${pg === undefined ? "" : `, pg;dur=${pg}`}`);

    const method = methodKind(c.req.method);
    const route = routeKind(c.req.path, method);
    const status = c.res.status;
    c.header("X-Beholder-Flow", encodeFlow(trace, route, method, status));

    if (!logEnabled) return;
    if (end - windowStart >= requestLogWindowMs) {
      windowStart = end;
      logsInWindow = 0;
    }
    if (logsInWindow >= requestLogLimit) return;
    logsInWindow++;
    console.info(JSON.stringify({
      event: "beholder.request", trace_id: traceId, method,
      route: route === "reset" || route === "reset-check" ? "demo_reset" : route, status, app_ms: Number(app),
      ...(pg === undefined ? {} : { pg_ms: Number(pg) }),
    }));
  });
}

// Reserve an array slot at start (including for outer spans) so finished
// measurements are listed chronologically even when entry/exit overlap.
async function observe<T>(trace: TraceState, operation: PgOperation, query: Query<T>, aggregate: boolean): Promise<T> {
  const start = performance.now();
  const slot = trace.spans.length < flowSpanLimit ? trace.spans.length : undefined;
  if (slot === undefined) trace.truncated = true;
  else trace.spans.push(undefined);
  let outcome: Span[3] = "error";
  try {
    const value = await query();
    outcome = "ok";
    return value;
  } finally {
    const elapsed = performance.now() - start;
    if (slot !== undefined) trace.spans[slot] = [operation, roundMs(start - trace.start), roundMs(elapsed), outcome];
    // Existing Server-Timing stays inclusive: a transaction aggregates actual
    // end-to-end wait once, never plus its child query awaits.
    if (aggregate) {
      trace.pgMs += elapsed;
      trace.pgCalls++;
    }
  }
}

export function measurePg<T>(c: Context<TraceEnv>, operation: PgOperation, query: Query<T>): Promise<T> {
  return observe(c.get("requestTrace"), operation, query, true);
}

export function observeLedger(c: Context<TraceEnv>): LedgerObserver {
  const trace = c.get("requestTrace");
  return {
    transaction: (query) => observe(trace, "pg.transaction", query, true),
    step: (operation, query) => observe(trace, operation, query, false),
  };
}
