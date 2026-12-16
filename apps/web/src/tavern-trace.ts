export const traceLimit = 25;

const requests = {
  menu: { method: "GET", path: /^\/api\/v1\/menu$/, label: "Остатки товаров" },
  adventurers: { method: "GET", path: /^\/api\/v1\/adventurers$/, label: "Балансы героев" },
  order: { method: "POST", path: /^\/api\/v1\/orders$/, label: "Оплата покупки" },
  loot: { method: "POST", path: /^\/api\/v1\/adventurers\/\d+\/loot$/, label: "Сдача лута" },
  "reset-check": { method: "GET", path: /^\/api\/v1\/demo\/reset$/, label: "Доступность сброса" },
  reset: { method: "POST", path: /^\/api\/v1\/demo\/reset$/, label: "Сброс демо" },
} as const;

export type TraceKind = keyof typeof requests;
type Outcome = "pending" | "ok" | "http-error" | "network-error" | "timeout" | "cancelled";
type Timings = Partial<Record<"browser" | "edge" | "upstream" | "app" | "pg", number>>;
export type TavernTrace = Readonly<{
  key: number;
  kind: TraceKind;
  startedAt: number;
  outcome: Outcome;
  status?: number;
  timing: Timings;
  serverTraceId?: string;
}>;

export const traceRequest = (kind: TraceKind) => requests[kind];

let history: readonly TavernTrace[] = [];
let nextKey = 0;
const listeners = new Set<() => void>();

export function subscribeToTraces(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const getTraces = () => history;

function publish(next: readonly TavernTrace[]) {
  history = next;
  listeners.forEach(listener => listener());
}
export function clearTraces() {
  publish([]);
}
function complete(key: number, patch: Partial<TavernTrace>) {
  if (history.some(trace => trace.key === key)) {
    publish(history.map(trace => trace.key === key ? { ...trace, ...patch } : trace));
  }
}

function hexId(size: number) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(size));
  if (bytes.every(byte => byte === 0)) bytes[size - 1] = 1;
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

const decimal = /^\d+(?:\.\d+)?$/;
function measure(value: string | null | undefined, multiplier = 1) {
  if (!value || !decimal.test(value.trim())) return undefined;
  const milliseconds = Number(value) * multiplier;
  return Number.isFinite(milliseconds) && milliseconds <= Number.MAX_SAFE_INTEGER ? milliseconds : undefined;
}

function readServerMetrics(headers: Headers): Timings {
  const timing: Timings = {};
  const measured = new Map<string, number | undefined>();
  for (const member of (headers.get("server-timing") ?? "").split(",")) {
    const matched = /^\s*(app|pg)\s*;\s*dur\s*=\s*(\d+(?:\.\d+)?)\s*$/.exec(member);
    if (!matched) continue;
    measured.set(matched[1], measured.has(matched[1]) ? undefined : measure(matched[2]));
  }
  for (const kind of ["app", "pg"] as const) {
    const duration = measured.get(kind);
    if (duration !== undefined) timing[kind] = duration;
  }
  for (const [kind, name] of [["edge", "x-edge-time"], ["upstream", "x-upstream-time"]] as const) {
    const duration = measure(headers.get(name), 1000);
    if (duration !== undefined) timing[kind] = duration;
  }
  return timing;
}

const traceId = /^[a-f0-9]{32}$/;
function requestFailure(error: unknown, signal: AbortSignal | null | undefined): Outcome {
  const reason = signal?.aborted ? signal.reason : error;
  const name = reason && typeof reason === "object" && "name" in reason ? reason.name : undefined;
  if (name === "TimeoutError") return "timeout";
  if (signal?.aborted || name === "AbortError") return "cancelled";
  return "network-error";
}

// Neither an HTTP payload nor the resolved URL becomes trace history. The caller still owns
// response parsing, product errors and idempotent retries. Record only the round trip to headers.
export async function tracedFetch(kind: TraceKind, path: string, init?: RequestInit): Promise<Response> {
  const spec = requests[kind];
  if (!spec.path.test(path) || (init?.method ?? "GET").toUpperCase() !== spec.method) return fetch(path, init);
  const headers = new Headers(init?.headers);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    headers.set("traceparent", "00-" + hexId(16) + "-" + hexId(8) + "-01");
  }
  const key = ++nextKey;
  const start = performance.now();
  const entry: TavernTrace = { key, kind, startedAt: Date.now(), outcome: "pending", timing: {} };
  publish([entry, ...history].slice(0, traceLimit));
  try {
    const response = await fetch(path, { ...init, headers, mode: "same-origin" });
    const browser = Math.max(0, performance.now() - start);
    const received = response.headers.get("x-trace-id");
    complete(key, {
      status: response.status,
      outcome: response.ok ? "ok" : "http-error",
      serverTraceId: received && traceId.test(received) && !/^0+$/.test(received) ? received : undefined,
      timing: { browser, ...readServerMetrics(response.headers) },
    });
    return response;
  } catch (error) {
    complete(key, { outcome: requestFailure(error, init?.signal), timing: { browser: Math.max(0, performance.now() - start) } });
    throw error;
  }
}
