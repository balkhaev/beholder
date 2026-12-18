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
export type TraceCause = "order" | "loot" | "reset";
export type TraceLinks = { keys: number[]; omitted: number };
export type TraceContext = { cause?: TraceCause; links?: TraceLinks };
const linkedTraceLimit = 12;
export const createTraceLinks = (): TraceLinks => ({ keys: [], omitted: 0 });

export const dbOperations = {
  "pg.transaction": "Транзакция",
  "pg.health": "Проверка соединения",
  "pg.menu.list": "Чтение остатков",
  "pg.adventurers.list": "Чтение балансов героев",
  "pg.receipt.lock": "Блокировка ключа повтора",
  "pg.receipt.claim": "Резервирование ключа повтора",
  "pg.receipt.lookup": "Поиск сохранённого результата",
  "pg.receipt.store": "Сохранение результата",
  "pg.item.lock": "Блокировка товара для проверки",
  "pg.item.decrement": "Уменьшение остатка",
  "pg.adventurer.lock": "Блокировка кошелька для проверки",
  "pg.adventurer.debit": "Списание золота",
  "pg.adventurer.credit": "Зачисление золота",
  "pg.order.insert": "Запись покупки",
  "pg.loot.insert": "Запись сдачи лута",
  "pg.reset.lock": "Блокировки перед сбросом",
  "pg.reset.adventurers.read": "Проверка героев перед сбросом",
  "pg.reset.items.read": "Проверка товаров перед сбросом",
  "pg.reset.orders.clear": "Очистка истории покупок",
  "pg.reset.loot.clear": "Очистка истории сдачи лута",
  "pg.reset.adventurers.restore": "Восстановление исходных балансов и проклятий",
  "pg.reset.items.restore": "Восстановление исходных остатков",
  "pg.reset.receipts.stale": "Пометка прежних ключей как устаревших",
} as const;

export const flowResults = {
  ok: "Данные получены",
  paid: "Покупка оплачена",
  loot_applied: "Золото зачислено",
  reset: "Демо сброшено",
  idempotent_replay: "Возвращён сохранённый результат",
  out_of_stock: "На складе не хватает товара",
  cannot_read_magic: "Свиток доступен только магу",
  cursed_no_potions: "Проклятый герой не может купить зелье",
  not_enough_gold: "Не хватает золота",
  idempotency_key_reused: "Этот ключ уже использован для другого запроса",
  stale_idempotency_key: "Ключ устарел после сброса демо",
  item_not_found: "Товар не найден",
  adventurer_not_found: "Герой не найден",
  balance_limit_exceeded: "Превышен допустимый баланс",
  demo_reset_disabled: "Сброс демо отключён",
  demo_reset_not_pristine: "Сброс отклонён: состав демо изменён",
  invalid_request: "Некорректный запрос",
  unsupported_media_type: "Формат запроса не поддерживается",
  forbidden_origin: "Источник запроса не разрешён",
  request_too_large: "Запрос слишком большой",
  temporarily_unavailable: "Сервис временно недоступен",
  internal_error: "Ошибка приложения",
  not_found: "Маршрут не найден",
} as const;

type DbOperation = keyof typeof dbOperations;
type FlowResult = keyof typeof flowResults;
export type DbStep = Readonly<{
  operation: DbOperation;
  offsetMs: number;
  durationMs: number;
  outcome: "ok" | "error";
}>;
type Flow = Readonly<{
  status: number;
  steps: readonly DbStep[];
  truncated: boolean;
  result?: FlowResult;
  replayed?: true;
}>;
type Proxy = Readonly<{ kind: "nginx"; upstreamStatus?: number }>;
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
  proxy?: Proxy;
  flow?: Flow;
  cause?: TraceCause;
}>;

export const traceRequest = (kind: TraceKind) => requests[kind];
export const traceCauses = {
  order: "После запроса покупки",
  loot: "После сдачи лута",
  reset: "После сброса демо",
} as const;

let history: readonly TavernTrace[] = [];
let nextKey = 0;
const listeners = new Set<() => void>();
const views = new Set<(key: number) => void>();

export function subscribeToTraceView(listener: (key: number) => void) {
  views.add(listener);
  return () => { views.delete(listener); };
}
export function requestTraceView(key: number): boolean {
  if (!views.size || !history.some(trace => trace.key === key)) return false;
  views.forEach(listener => listener(key));
  return true;
}
function linkTrace(links: TraceLinks | undefined, key: number) {
  if (!links) return;
  if (links.keys.length >= linkedTraceLimit) {
    // Preserve the first attempt and the most recent eleven observations.
    links.keys.splice(1, 1);
    links.omitted += 1;
  }
  links.keys.push(key);
}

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

const flowHeaderLimit = 3072;
const stepLimit = 24;
const maxTraceMs = 3_600_000;

function ownKey<T extends object>(dictionary: T, key: unknown): key is keyof T {
  return typeof key === "string" && Object.hasOwn(dictionary, key);
}
function diagnosticMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maxTraceMs;
}
function readFlow(header: string | null, kind: TraceKind, expectedStatus: number): Flow | undefined {
  if (!header || header.length > flowHeaderLimit || !/^[\x20-\x7e]+$/.test(header)) return undefined;
  try {
    const value: unknown = JSON.parse(header);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const flow = value as Record<string, unknown>;
    if (flow.v !== 1 || flow.route !== kind || flow.method !== requests[kind].method || flow.status !== expectedStatus ||
        typeof flow.truncated !== "boolean" || !Array.isArray(flow.spans) || flow.spans.length > stepLimit ||
        (flow.result !== undefined && !ownKey(flowResults, flow.result)) ||
        (flow.replayed !== undefined && flow.replayed !== true)) return undefined;
    const steps: DbStep[] = [];
    let lastOffset = 0;
    for (const step of flow.spans) {
      if (!Array.isArray(step) || step.length !== 4) return undefined;
      const [operation, offsetMs, durationMs, outcome]: unknown[] = step;
      if (!ownKey(dbOperations, operation) || !diagnosticMs(offsetMs) || !diagnosticMs(durationMs) ||
          offsetMs < lastOffset || (outcome !== "ok" && outcome !== "error")) return undefined;
      steps.push({ operation, offsetMs, durationMs, outcome });
      lastOffset = offsetMs;
    }
    const result = ownKey(flowResults, flow.result) ? flow.result : undefined;
    return {
      status: expectedStatus,
      steps,
      truncated: flow.truncated,
      ...(result ? { result } : {}),
      ...(flow.replayed === true ? { replayed: true } : {}),
    };
  } catch {
    return undefined;
  }
}
function readProxy(headers: Headers): Proxy | undefined {
  if (headers.get("x-beholder-proxy") !== "nginx") return undefined;
  const status = headers.get("x-upstream-status");
  return status && /^[1-5][0-9]{2}$/.test(status) ? { kind: "nginx", upstreamStatus: Number(status) } : { kind: "nginx" };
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
export async function tracedFetch(kind: TraceKind, path: string, init?: RequestInit, context?: TraceContext): Promise<Response> {
  const spec = requests[kind];
  if (!spec.path.test(path) || (init?.method ?? "GET").toUpperCase() !== spec.method) return fetch(path, init);
  const headers = new Headers(init?.headers);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    headers.set("traceparent", "00-" + hexId(16) + "-" + hexId(8) + "-01");
  }
  const key = ++nextKey;
  const start = performance.now();
  const isList = kind === "menu" || kind === "adventurers";
  const { cause, links } = context ?? {};
  const entry: TavernTrace = {
    key, kind, startedAt: Date.now(), outcome: "pending", timing: {},
    ...(isList && ownKey(traceCauses, cause) ? { cause } : {}),
  };
  linkTrace(links, key);
  publish([entry, ...history].slice(0, traceLimit));
  try {
    const response = await fetch(path, { ...init, headers, mode: "same-origin" });
    const browser = Math.max(0, performance.now() - start);
    const proxy = readProxy(response.headers);
    const flow = readFlow(response.headers.get("x-beholder-flow"), kind, proxy?.upstreamStatus ?? response.status);
    const received = response.headers.get("x-trace-id");
    complete(key, {
      status: response.status,
      outcome: response.ok ? "ok" : "http-error",
      serverTraceId: received && traceId.test(received) && !/^0+$/.test(received) ? received : undefined,
      timing: { browser, ...readServerMetrics(response.headers) },
      ...(proxy ? { proxy } : {}),
      ...(flow ? { flow } : {}),
    });
    return response;
  } catch (error) {
    complete(key, { outcome: requestFailure(error, init?.signal), timing: { browser: Math.max(0, performance.now() - start) } });
    throw error;
  }
}
