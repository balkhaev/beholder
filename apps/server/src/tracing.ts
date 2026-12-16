import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

type TraceState = { pgMs: number; pgCalls: number };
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

function routeKind(path: string) {
  // These are static categories, not an input string taken from the URL.
  switch (path) {
    case "/api/v1/menu": return "menu";
    case "/api/v1/adventurers": return "adventurers";
    case "/api/v1/orders": return "order";
    case "/api/v1/demo/reset": return "demo_reset";
    case "/healthz": return "health";
    case "/openapi.json": return "openapi";
    case "/docs":
    case "/docs/init.js":
    case "/docs/assets/swagger-ui-5.36.0/swagger-ui.css":
    case "/docs/assets/swagger-ui-5.36.0/swagger-ui-bundle.js": return "docs";
  }
  return /^\/api\/v1\/adventurers\/[^/]+\/loot$/.test(path) ? "loot" : "unmatched";
}

function methodKind(method: string) {
  return method === "GET" || method === "POST" || method === "HEAD" || method === "OPTIONS" ? method : "OTHER";
}

const formatMs = (ms: number) => ms.toFixed(2);
const requestLogLimit = 60; // Per API process in a one-minute diagnostic window.
const requestLogWindowMs = 60_000;

export function traceRequests(logEnabled = false) {
  let windowStart = -requestLogWindowMs;
  let logsInWindow = 0;
  return createMiddleware<TraceEnv>(async (c, next) => {
    const start = performance.now();
    const traceId = requestTraceId(c.req.header("traceparent"));
    const trace: TraceState = { pgMs: 0, pgCalls: 0 };
    c.set("requestTrace", trace);
    await next();

    // Hono's onError and normal responses both reach this point. These
    // timings stop at response construction, not transfer or browser decode.
    const end = performance.now();
    const app = formatMs(end - start);
    const pg = trace.pgCalls > 0 ? formatMs(trace.pgMs) : undefined;
    c.header("X-Trace-Id", traceId);
    c.header("Server-Timing", `app;dur=${app}${pg === undefined ? "" : `, pg;dur=${pg}`}`);

    if (!logEnabled) return;
    if (end - windowStart >= requestLogWindowMs) {
      windowStart = end;
      logsInWindow = 0;
    }
    if (logsInWindow >= requestLogLimit) return;
    logsInWindow++;
    console.info(JSON.stringify({
      event: "beholder.request", trace_id: traceId, method: methodKind(c.req.method),
      route: routeKind(c.req.path), status: c.res.status, app_ms: Number(app),
      ...(pg === undefined ? {} : { pg_ms: Number(pg) }),
    }));
  });
}

// Count only explicit, awaited PostgreSQL operations. A transaction is
// inclusive of its statements, pool/lock waits and transaction callback;
// no nested per-query double counting, and no SQL, parameters or results.
export async function measurePg<T>(c: Context<TraceEnv>, query: () => PromiseLike<T>): Promise<T> {
  const trace = c.get("requestTrace");
  const start = performance.now();
  try { return await query(); }
  finally {
    trace.pgMs += performance.now() - start;
    trace.pgCalls++;
  }
}
