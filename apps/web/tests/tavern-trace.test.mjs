import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  clearTraces, createTraceLinks, getTraces, requestTraceView, subscribeToTraceView, subscribeToTraces, traceLimit, tracedFetch,
} from "../src/tavern-trace.ts";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
  clearTraces();
});

test("sanitizes records and preserves API bodies and caller headers", async () => {
  const traces = [];
  const stop = subscribeToTraces(() => traces.push(getTraces().at(0)?.outcome));
  const traceIds = [];
  const payload = JSON.stringify({ idempotency_key: "test-private-key", gold_earned: 3 });
  globalThis.fetch = async (path, options) => {
    assert.equal(path, "/api/v1/adventurers/40819/loot");
    assert.equal(options.body, payload);
    assert.equal(options.mode, "same-origin");
    assert.equal(options.headers.get("content-type"), "application/json");
    const parent = options.headers.get("traceparent");
    assert.match(parent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
    const [, id, span] = parent.split("-");
    assert.notEqual(id, "0".repeat(32));
    assert.notEqual(span, "0".repeat(16));
    traceIds.push(id);
    return new Response('{"private":"not kept"}', {
      status: 201, headers: {
        "X-Trace-Id": id, "Server-Timing": "app;dur=2.15, pg;dur=0.07, unknown;dur=239",
        "X-Edge-Time": "0.012", "X-Upstream-Time": "0.008", "Authorization": "not kept",
      },
    });
  };
  const makeRequest = () => tracedFetch("loot", "/api/v1/adventurers/40819/loot", {
    method: "POST", headers: { "content-type": "application/json" }, body: payload,
  });
  const result = await makeRequest();
  assert.deepEqual(await result.json(), { private: "not kept" });
  await makeRequest();
  stop();
  assert.deepEqual(traces, ["pending", "ok", "pending", "ok"]);
  const [trace] = getTraces();
  assert.deepEqual(Object.keys(trace).sort(), ["key", "kind", "outcome", "serverTraceId", "startedAt", "status", "timing"].sort());
  assert.equal(trace.kind, "loot");
  assert.equal(trace.status, 201);
  assert.notEqual(traceIds[0], traceIds[1]);
  assert.equal(trace.serverTraceId, traceIds[1]);
  const { browser, ...timing } = trace.timing;
  assert(browser >= 0);
  assert.deepEqual(timing, { app: 2.15, pg: 0.07, edge: 12, upstream: 8 });
  assert.doesNotMatch(JSON.stringify(getTraces()), /test-private-key|not kept|adventurers\/40819/);
});

test("does not invent API timings or trace ID on HTTP errors", async () => {
  globalThis.fetch = async () => new Response("no", { status: 503, headers: {
    "X-Trace-Id": "0".repeat(32), "X-Edge-Time": "-", "X-Upstream-Time": "Infinity",
    "Server-Timing": "app;dur=5, app;dur=7, pg;dur=0",
  } });
  assert.equal((await tracedFetch("menu", "/api/v1/menu")).status, 503);
  const [trace] = getTraces();
  assert.equal(trace.outcome, "http-error");
  assert.equal(trace.status, 503);
  assert.equal(trace.serverTraceId, undefined);
  const { browser, ...timing } = trace.timing;
  assert(browser >= 0);
  assert.deepEqual(timing, { pg: 0 });
});

test("distinguishes timeout, cancellation and connection failure without recording exception text", async () => {
  let failure;
  globalThis.fetch = async () => { throw failure; };
  for (const [error, outcome] of [
    [new TypeError("private URL"), "network-error"],
    [new DOMException("private URL", "TimeoutError"), "timeout"],
    [new DOMException("private URL", "AbortError"), "cancelled"],
  ]) {
    failure = error;
    await assert.rejects(tracedFetch("menu", "/api/v1/menu"), value => value === error);
    const [trace] = getTraces();
    assert.equal(trace.outcome, outcome);
    assert.equal(trace.serverTraceId, undefined);
    assert.doesNotMatch(JSON.stringify(trace), /private URL/);
    assert.deepEqual(Object.keys(trace.timing), ["browser"]);
  }
});

test("bounds history, ignores other destinations and does not restore cleared in-flight records", async () => {
  globalThis.fetch = async () => new Response("[]");
  await Promise.all(Array.from({ length: traceLimit + 5 }, () => tracedFetch("menu", "/api/v1/menu")));
  assert.equal(getTraces().length, traceLimit);
  const [latest] = getTraces();
  assert.equal(getTraces().at(-1).key, latest.key - traceLimit + 1);
  let requestHeaders;
  globalThis.fetch = async (_, options) => {
    requestHeaders = options?.headers;
    return new Response("[]");
  };
  await tracedFetch("menu", "https://example.invalid/api/v1/menu");
  assert.equal(getTraces()[0].key, latest.key);
  assert.equal(requestHeaders, undefined);

  let finish;
  globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
  const waiting = tracedFetch("menu", "/api/v1/menu");
  assert.equal(getTraces()[0].outcome, "pending");
  clearTraces();
  finish(new Response("[]"));
  await waiting;
  assert.deepEqual(getTraces(), []);
});

test("uses scoped edge evidence and stores only validated Hono and PostgreSQL metadata", async () => {
  const flow = {
    v: 1, route: "order", method: "POST", status: 201, result: "paid", truncated: true, replayed: true,
    spans: [["pg.transaction", 0.41, 12.85, "ok"], ["pg.receipt.lookup", 0.92, 0.57, "ok"]],
    user: "private-name", query: "private SQL", path: "private URL", payload: "private key",
  };
  globalThis.fetch = async () => new Response("{}", { status: 201, headers: {
    "X-Beholder-Proxy": "nginx", "X-Upstream-Status": "201", "X-Beholder-Flow": JSON.stringify(flow),
  } });
  await tracedFetch("order", "/api/v1/orders", { method: "POST" });
  const [trace] = getTraces();
  assert.deepEqual(trace.proxy, { kind: "nginx", upstreamStatus: 201 });
  assert.deepEqual(trace.flow, {
    status: 201, result: "paid", truncated: true, replayed: true,
    steps: [
      { operation: "pg.transaction", offsetMs: 0.41, durationMs: 12.85, outcome: "ok" },
      { operation: "pg.receipt.lookup", offsetMs: 0.92, durationMs: 0.57, outcome: "ok" },
    ],
  });
  assert.doesNotMatch(JSON.stringify(trace), /private/);
});

test("rejects oversized, mismatched and malformed flow headers without masking responses", async () => {
  const base = { v: 1, route: "menu", method: "GET", status: 200, truncated: false, spans: [] };
  for (const header of [
    ...[
      { ...base, route: "/api/v1/adventurers/40819" },
      { ...base, method: "POST" },
      { ...base, status: 201 },
      { ...base, result: "private SQL" },
      { ...base, truncated: "true" },
      { ...base, spans: [["pg.menu.list", 0, -1, "ok"]] },
      { ...base, spans: [["toString", 0, 1, "ok"]] },
      { ...base, spans: [["pg.menu.list", 2, 1, "ok"], ["pg.menu.list", 1, 1, "ok"]] },
      { ...base, spans: Array(25).fill(["pg.menu.list", 0, 1, "ok"]) },
      { ...base, extra: "x".repeat(3072) },
    ].map(value => JSON.stringify(value)),
    "malformed flow",
  ]) {
    globalThis.fetch = async () => new Response("[]", { headers: { "X-Beholder-Flow": header } });
    assert.deepEqual(await (await tracedFetch("menu", "/api/v1/menu")).json(), []);
    assert.equal(getTraces().at(0).flow, undefined);
  }
});

test("keeps a proxy-only error distinct from direct Hono and records only explicit refresh causes", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 502, headers: {
    "X-Beholder-Proxy": "nginx", "X-Upstream-Status": "-", "X-Edge-Time": "0.124",
  } });
  await tracedFetch("menu", "/api/v1/menu");
  const [edge] = getTraces();
  assert.deepEqual(edge.proxy, { kind: "nginx" });
  assert.equal(edge.flow, undefined);
  assert.equal(edge.timing.edge, 124);
  assert.equal(edge.timing.app, undefined);
  assert.equal(edge.cause, undefined);

  globalThis.fetch = async () => new Response("[]", { headers: {
    "X-Upstream-Status": "201", "X-Beholder-Flow": JSON.stringify({
      v: 1, route: "menu", method: "GET", status: 200,
      truncated: false, result: "ok", spans: [["pg.menu.list", 0.1, 1.5, "ok"]],
    }),
  } });
  await tracedFetch("menu", "/api/v1/menu", {}, { cause: "order" });
  const [direct] = getTraces();
  assert.equal(direct.proxy, undefined);
  assert.equal(direct.flow?.steps[0].operation, "pg.menu.list");
  assert.equal(direct.cause, "order");
});


test("links only explicit attempts and reloads, bounds references, and never opens an unrelated request", async () => {
  globalThis.fetch = async () => new Response("[]");
  const links = createTraceLinks();
  const requests = [];
  const stop = subscribeToTraceView(key => requests.push(key));
  try {
    for (let n = 0; n < 15; n++) {
      if (n % 3 === 0) await tracedFetch("order", "/api/v1/orders", { method:"POST" }, { links });
      else await tracedFetch("menu", "/api/v1/menu", undefined, { cause: "order", links });
    }
    const originalKey = getTraces().at(-1).key;
    assert.equal(links.keys[0], originalKey);
    assert.equal(links.keys.length, 12);
    assert.equal(links.omitted, 3);
    const latestKey = links.keys.at(-1);
    await tracedFetch("adventurers", "/api/v1/adventurers");
    const unrelated = getTraces()[0].key;
    assert(!links.keys.includes(unrelated));
    assert.equal(requestTraceView(latestKey), true);
    assert.deepEqual(requests, [latestKey]);
    clearTraces();
    await tracedFetch("menu", "/api/v1/menu");
    assert.equal(requestTraceView(latestKey), false);
    assert.deepEqual(requests, [latestKey]);
  } finally { stop(); }
});
