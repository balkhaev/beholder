import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  clearTraces, dbOperations, flowResults, getTraces, subscribeToTraces, subscribeToTraceView, traceCauses,
  traceLimit, traceRequest, type TavernTrace,
} from "../../tavern-trace";
import "./trace-panel.css";

const layers = [
  ["browser", "Браузер"],
  ["edge", "Прокси"],
  ["upstream", "Ответ upstream"],
  ["app", "Hono"],
  ["pg", "PostgreSQL"],
] as const;
const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const mills = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const labels = {
  pending: "Ожидаем",
  ok: "Ответ получен",
  "http-error": "Ошибка HTTP",
  "network-error": "Нет ответа",
  timeout: "Тайм-аут",
  cancelled: "Отменён",
};

function duration(milliseconds: number) {
  return milliseconds < 1000 ? mills.format(milliseconds) + " мс" : mills.format(milliseconds / 1000) + " с";
}

function Status({ trace }: { trace: TavernTrace }) {
  return (
    <span className="trace-status" data-outcome={trace.outcome}>
      {labels[trace.outcome]}{trace.status === undefined ? "" : " · " + trace.status}
    </span>
  );
}

type Evidence = "observed" | "pending" | "unknown" | "not-observed";
type Hop = {
  key: "browser" | "nginx" | "hono" | "postgres";
  title: string;
  evidence: Evidence;
  description: string;
  milliseconds?: number;
};

function progression(trace: TavernTrace): Hop[] {
  const waiting = trace.outcome === "pending";
  const { flow, proxy, timing } = trace;
  const honoSeen = !!flow || timing.app !== undefined;
  const databaseSeen = !!flow?.steps.length || timing.pg !== undefined;
  const noDatabaseCalls = !!flow && !flow.truncated && !databaseSeen;
  const negative: Evidence = waiting ? "pending" : "unknown";
  const notConfirmed = waiting ? "Ожидаем ответа" : "Нет подтверждения";
  const upperStatus = proxy?.upstreamStatus;
  return [
    { key: "browser", title: "Браузер", evidence: "observed",
      description: trace.status === undefined ? labels[trace.outcome] : "HTTP " + trace.status,
      milliseconds: timing.browser },
    { key: "nginx", title: "Nginx", evidence: proxy ? "observed" : negative,
      description: !proxy ? notConfirmed
        : upperStatus !== undefined ? "Ответ от API · HTTP " + upperStatus
        : honoSeen ? "Прокси подтверждён" : "Ответ API не получен",
      milliseconds: proxy ? timing.edge : undefined },
    { key: "hono", title: "Hono", evidence: honoSeen ? "observed" : negative,
      description: honoSeen ? "Ответ приложения · HTTP " + (flow?.status ?? upperStatus ?? trace.status)
        : upperStatus !== undefined ? "Upstream ответил, Hono не подтверждён" : notConfirmed,
      milliseconds: timing.app },
    { key: "postgres", title: "PostgreSQL", evidence: databaseSeen ? "observed" : noDatabaseCalls ? "not-observed" : negative,
      description: databaseSeen ? "Вызовы базы зафиксированы" : noDatabaseCalls ? "Приложение не обращалось к базе" : notConfirmed,
      milliseconds: timing.pg },
  ];
}

function RequestProgression({ trace }: { trace: TavernTrace }) {
  const flow = trace.flow;
  return (
    <div className="trace-route">
      <h4>Маршрут запроса</h4>
      <ol className="trace-progression" data-testid="trace-progression" aria-label="Маршрут запроса">
        {progression(trace).map((hop, index) => (
          <li key={hop.key} className="trace-hop" data-testid={"trace-hop-" + hop.key} data-evidence={hop.evidence}>
            <span className="trace-hop-dot" aria-hidden="true">{index + 1}</span>
            <div className="trace-hop-copy"><strong>{hop.title}</strong><span>{hop.description}</span></div>
            {hop.milliseconds !== undefined && <span className="trace-hop-duration">{duration(hop.milliseconds)}</span>}
          </li>
        ))}
      </ol>
      {(flow?.result || flow?.replayed) && (
        <div className="trace-flow-result">
          {flow.result && <p data-testid="trace-flow-result"><strong>Результат:</strong> {flowResults[flow.result]}</p>}
          {flow.replayed && <p className="trace-muted" data-testid="trace-flow-replay">Ответ взят из сохранённого результата.</p>}
        </div>
      )}
      {(flow?.steps.length || flow?.truncated || trace.timing.pg !== undefined) ? (
        <div className="trace-db">
          <h4>Шаги PostgreSQL</h4>
          {flow?.steps.length ? (
            <ol className="trace-db-list" data-testid="trace-db-steps" aria-label="Шаги PostgreSQL">
              {flow.steps.map((step, index) => (
                <li key={index} className="trace-db-step" data-testid="trace-db-step"
                  data-operation={step.operation} data-outcome={step.outcome}>
                  <span className="trace-db-step-name">{dbOperations[step.operation]}</span>
                  <span className="trace-db-duration">{duration(step.durationMs)}</span>
                  <span className="trace-db-offset">+{duration(step.offsetMs)} от входа в Hono</span>
                  <span className="trace-db-outcome">{step.outcome === "ok" ? "Завершён" : "Ошибка"}</span>
                </li>
              ))}
            </ol>
          ) : !flow?.truncated ? <p className="trace-db-hint">Детальные шаги не переданы.</p> : null}
          {flow?.truncated && <p className="trace-db-hint" data-testid="trace-flow-truncated">Показана только часть шагов: журнал достиг лимита.</p>}
          {!!flow?.steps.length && <p className="trace-db-hint">Время транзакции включает её шаги. Статус вызова сам по себе не подтверждает оплату или запись.</p>}
        </div>
      ) : null}
    </div>
  );
}

function TraceDetails({ trace, headingId }: { trace: TavernTrace; headingId: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const max = Math.max(1, ...Object.values(trace.timing));
  const spec = traceRequest(trace.kind);

  async function copyTraceId() {
    if (!trace.serverTraceId) return;
    try {
      await navigator.clipboard.writeText(trace.serverTraceId);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <section className="trace-detail" data-testid="trace-detail" aria-label="Детали запроса">
      <div className="trace-detail-heading">
        <h3 id={headingId} tabIndex={-1}>{spec.label}</h3>
        <div aria-live="polite"><Status trace={trace} /></div>
      </div>
      <dl className="trace-metadata">
        <div><dt>Запрос</dt><dd>{spec.method} · {time.format(trace.startedAt)}</dd></div>
        {trace.cause && <div><dt>Причина</dt><dd data-testid="trace-cause">{traceCauses[trace.cause]}</dd></div>}
        <div><dt>Trace ID</dt><dd>
          {trace.serverTraceId ? (
            <code data-testid="trace-id">{trace.serverTraceId}</code>
          ) : (
            <span className="trace-muted" data-testid="trace-id">{trace.outcome === "pending" ? "Ожидаем ответа" : "Сервер не подтвердил"}</span>
          )}
        </dd></div>
      </dl>
      {trace.serverTraceId && (
        <div className="trace-copy-row">
          <button type="button" className="trace-text-button" data-testid="trace-copy-id" onClick={() => { void copyTraceId(); }}>Копировать Trace ID</button>
          <span className="trace-muted" role="status">{copyState === "copied" ? "Скопировано" : copyState === "failed" ? "Скопируйте ID вручную" : ""}</span>
        </div>
      )}
      <RequestProgression trace={trace} />
      <details className="trace-waterfall">
        <summary>Замеры по слоям</summary>
        <dl aria-label="Длительность по слоям">
          {layers.map(([layer, label]) => {
            const value = trace.timing[layer];
            return (
              <div className="trace-layer" data-layer={layer} key={layer}>
                <dt>{label}</dt>
                <dd data-testid={"trace-timing-" + layer} className={value === undefined ? "trace-timing-missing" : undefined}>
                  {value === undefined ? (trace.outcome === "pending" ? "Ожидаем" : "Нет данных") : duration(value)}
                </dd>
                <span className="trace-bar" aria-hidden="true">
                  {value !== undefined && <span style={{ width: (value / max * 100) + "%" }} />}
                </span>
              </div>
            );
          })}
        </dl>
        <p>Замеры до получения заголовков ответа или ошибки. Время PostgreSQL входит во время Hono, строки не складываются.</p>
      </details>
    </section>
  );
}

function TraceContents({
  focusClose, headingId, selectedKey, setSelectedKey, errorsOnly, setErrorsOnly,
}: {
  focusClose: () => void;
  headingId: string;
  selectedKey: number | null;
  setSelectedKey: (key: number | null) => void;
  errorsOnly: boolean;
  setErrorsOnly: (value: boolean) => void;
}) {
  const traces = useSyncExternalStore(subscribeToTraces, getTraces, getTraces);
  const isFailure = (trace: TavernTrace) => ["http-error", "network-error", "timeout"].includes(trace.outcome);
  const errors = traces.filter(isFailure);
  const visible = errorsOnly ? errors : traces;
  const selected = selectedKey === null ? visible[0] : visible.find(trace => trace.key === selectedKey);
  const missingSelection = selectedKey !== null && !selected;
  return (
    <>
      <div className="trace-summary">
        <span>Запросов: <strong>{traces.length}</strong><span className="trace-muted"> / {traceLimit}</span></span>
        <button type="button" className="trace-text-button" data-testid="trace-clear" disabled={!traces.length} onClick={() => {
          focusClose();
          setErrorsOnly(false);
          setSelectedKey(null);
          clearTraces();
        }}>Очистить список</button>
      </div>
      <div className="trace-filters" aria-label="Фильтр запросов" role="group">
        <button type="button" aria-pressed={!errorsOnly} onClick={() => { setErrorsOnly(false); setSelectedKey(null); }}>Все · {traces.length}</button>
        <button type="button" data-testid="trace-filter-errors" aria-pressed={errorsOnly} onClick={() => { setErrorsOnly(true); setSelectedKey(null); }}>Ошибки · {errors.length}</button>
        {selectedKey !== null && <button className="trace-follow" type="button" onClick={() => setSelectedKey(null)}>К свежему</button>}
      </div>
      {selected ? (
        <div className="trace-grid">
          <ul className="trace-list" data-testid="trace-list" aria-label="Недавние запросы">
            {visible.map(trace => (
              <li key={trace.key}>
                <button type="button" className="trace-entry" data-testid="trace-entry"
                  data-kind={trace.kind} data-outcome={trace.outcome} aria-pressed={selected.key === trace.key} onClick={() => setSelectedKey(trace.key)}>
                  <span className="trace-entry-name">{traceRequest(trace.kind).label}</span>
                  <span className="trace-entry-time">{time.format(trace.startedAt)}</span>
                  <Status trace={trace} />
                  {trace.timing.browser !== undefined && <span className="trace-entry-duration">{duration(trace.timing.browser)}</span>}
                </button>
              </li>
            ))}
          </ul>
          <TraceDetails key={selected.key} trace={selected} headingId={headingId} />
        </div>
      ) : (
        <div className="trace-empty" data-testid="trace-empty">
          <h3>{missingSelection ? "Запрос больше недоступен" : errorsOnly ? "Ошибок нет" : "Запросов пока нет"}</h3>
          <p>{missingSelection ? "История очищена или запрос уже вышел за пределы списка."
            : errorsOnly ? "В журнале нет ошибок HTTP, тайм-аутов или сетевых сбоев."
              : "Здесь появятся запросы после обновления списков, покупки или сдачи лута."}</p>
        </div>
      )}
    </>
  );
}

export function TracePanel() {
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const contents = useRef<HTMLDivElement>(null);
  const openedFrom = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [selectedKey, setSelectedKey] = useState<number | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const sidebarId = useId();
  const titleId = useId();
  const descriptionId = useId();
  const requestHeadingId = useId();

  useEffect(() => subscribeToTraceView(key => {
    openedFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setErrorsOnly(false);
    setSelectedKey(key);
    setCollapsed(false);
    setOpen(true);
    requestAnimationFrame(() => {
      const heading = document.getElementById(requestHeadingId);
      const scroller = contents.current;
      if (!heading || !scroller) {
        close.current?.focus({ preventScroll: true });
        return;
      }
      heading.focus({ preventScroll: true });
      scroller.scrollTop += heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
    });
  }), [requestHeadingId]);

  function closePanel() {
    (openedFrom.current?.isConnected ? openedFrom.current : trigger.current)?.focus({ preventScroll: true });
    setOpen(false);
  }

  function onEscape(event: KeyboardEvent) {
    if (open && event.key === "Escape" && !event.defaultPrevented) {
      event.stopPropagation();
      closePanel();
    }
  }

  return (
    <>
      <button ref={trigger} className="trace-trigger" type="button" data-testid="trace-trigger"
        aria-controls={sidebarId} aria-expanded={open} aria-label="Диагностика запросов"
        title="Диагностика запросов" onKeyDown={onEscape} onClick={() => {
          if (open) closePanel();
          else {
            openedFrom.current = trigger.current;
            setSelectedKey(null);
            setErrorsOnly(false);
            setCollapsed(false);
            setOpen(true);
            // The close button is always mounted and only revealed on open.
            requestAnimationFrame(() => close.current?.focus({ preventScroll: true }));
          }
        }}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12h4l3-7 4 14 3-7h4" />
        </svg>
        <span>Диагностика</span>
      </button>
      {typeof document !== "undefined" && createPortal(
        <aside id={sidebarId} className="trace-sidebar" hidden={!open} data-testid="trace-panel"
          data-collapsed={collapsed} aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={onEscape}>
          <div className="trace-heading">
            <div>
              <div className="eyebrow">Работа сервиса</div>
              <h2 id={titleId}>Диагностика запросов</h2>
              <p id={descriptionId}>Последние запросы этой вкладки. Можно продолжать работу с кассой.</p>
            </div>
            <div className="trace-heading-actions">
              <button type="button" className="trace-close trace-compact" aria-expanded={!collapsed}
                aria-controls={sidebarId + "-contents"} aria-label={collapsed ? "Развернуть диагностику" : "Свернуть диагностику"}
                onClick={() => setCollapsed(value => !value)}>
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d={collapsed ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} /></svg>
              </button>
              <button ref={close} type="button" className="trace-close" data-testid="trace-close" aria-label="Закрыть диагностику" onClick={closePanel}>
                <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </div>
          </div>
          <div ref={contents} id={sidebarId + "-contents"} className="trace-contents">
            {open && <TraceContents focusClose={() => close.current?.focus()} headingId={requestHeadingId}
              selectedKey={selectedKey} setSelectedKey={setSelectedKey} errorsOnly={errorsOnly} setErrorsOnly={setErrorsOnly} />}
          </div>
        </aside>,
        document.body,
      )}
    </>
  );
}
