import { useId, useRef, useState, useSyncExternalStore } from "react";
import { clearTraces, getTraces, subscribeToTraces, traceLimit, traceRequest, type TavernTrace } from "../../tavern-trace";
import "./trace-panel.css";

const layers = [
  ["browser", "Браузер"],
  ["edge", "Прокси"],
  ["upstream", "До ответа API"],
  ["app", "Приложение"],
  ["pg", "База данных"],
] as const;
const time = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const mills = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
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

function TraceDetails({ trace }: { trace: TavernTrace }) {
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
        <h3>{spec.label}</h3>
        <div aria-live="polite"><Status trace={trace} /></div>
      </div>
      <dl className="trace-metadata">
        <div><dt>Запрос</dt><dd>{spec.method} · {time.format(trace.startedAt)}</dd></div>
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
      <div className="trace-waterfall">
        <h4>Длительность по слоям</h4>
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
        <p>Замеры до получения заголовков ответа или ошибки. Время базы входит во время приложения. Строки не надо складывать.</p>
      </div>
    </section>
  );
}

function TraceContents({ focusClose }: { focusClose: () => void }) {
  const traces = useSyncExternalStore(subscribeToTraces, getTraces, getTraces);
  const [selectedKey, setSelectedKey] = useState<number | null>(null);
  const selected = traces.find(trace => trace.key === selectedKey) ?? traces[0];
  return (
    <>
      <div className="trace-summary">
        <span>Запросов: <strong>{traces.length}</strong><span className="trace-muted"> / {traceLimit}</span></span>
        <button type="button" className="trace-text-button" data-testid="trace-clear" disabled={!traces.length} onClick={() => {
          focusClose();
          clearTraces();
        }}>Очистить список</button>
      </div>
      {selected ? (
        <div className="trace-grid">
          <ul className="trace-list" data-testid="trace-list" aria-label="Недавние запросы">
            {traces.map(trace => (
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
          <TraceDetails key={selected.key} trace={selected} />
        </div>
      ) : (
        <div className="trace-empty" data-testid="trace-empty">
          <h3>Запросов пока нет</h3>
          <p>Здесь появятся запросы после обновления списков, покупки или сдачи лута.</p>
        </div>
      )}
    </>
  );
}

export function TracePanel() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const descriptionId = useId();

  function openPanel() {
    dialog.current?.showModal();
    setOpen(true);
    close.current?.focus();
  }

  return (
    <>
      <button ref={trigger} className="trace-trigger" type="button" data-testid="trace-trigger"
        aria-haspopup="dialog" aria-label="Диагностика запросов" title="Диагностика запросов" onClick={openPanel}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12h4l3-7 4 14 3-7h4" />
        </svg>
        <span>Диагностика</span>
      </button>
      <dialog ref={dialog} className="trace-dialog" data-testid="trace-panel"
        aria-labelledby={titleId} aria-describedby={descriptionId} onClose={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}>
        <div className="trace-heading">
          <div>
            <div className="eyebrow">Работа сервиса</div>
            <h2 id={titleId}>Диагностика запросов</h2>
            <p id={descriptionId}>Последние запросы этой страницы. Список исчезает при перезагрузке.</p>
          </div>
          <button ref={close} type="button" className="trace-close" data-testid="trace-close" aria-label="Закрыть диагностику" onClick={() => dialog.current?.close()}>
            <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        {open && <TraceContents focusClose={() => close.current?.focus()} />}
      </dialog>
    </>
  );
}
