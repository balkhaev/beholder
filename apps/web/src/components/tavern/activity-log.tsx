import { useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ActivityEntry } from "../../tavern-model";
import { getTraces, requestTraceView, subscribeToTraces, traceRequest } from "../../tavern-trace";
import { SectionTitle } from "./section-title";
import "./activity-log.css";

const shortTime = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const exactTime = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const outcomes = {
  pending: "Ожидаем",
  ok: "Ответ получен",
  "http-error": "Ошибка HTTP",
  "network-error": "Нет ответа",
  timeout: "Тайм-аут",
  cancelled: "Отменён",
};

function EntryIcon({ kind }: Pick<ActivityEntry, "kind">) {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor"
      strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === "order"
        ? <path d="M5 3.5h14v17l-3.5-2-3.5 2-3.5-2-3.5 2zM9 8h6M9 12h6" />
        : <><circle cx="12" cy="12" r="8" /><path d="M12 8.5v7m-3.5-3.5h7" /></>}
    </svg>
  );
}

function EntryDetail({ entry }: { entry: ActivityEntry }) {
  const traces = useSyncExternalStore(subscribeToTraces, getTraces, getTraces);
  const links = entry.traceLinks.keys.flatMap(key => {
    const trace = traces.find(row => row.key === key);
    return trace ? [trace] : [];
  });
  const missing = entry.traceLinks.keys.length - links.length + entry.traceLinks.omitted;
  const [unavailable, setUnavailable] = useState(false);
  const firstAttempt = entry.traceLinks.keys[0];
  return (
    <>
      <dl className="activity-receipt" aria-label="Детали операции">
        <div><dt>Чек</dt><dd>№ {entry.id} · {entry.kind === "order" ? "Оплачено" : "Зачислено"}</dd></div>
        <div><dt>Герой</dt><dd>{entry.heroName}</dd></div>
        {entry.kind === "order"
          ? <div><dt>Товар</dt><dd>{entry.itemName} × {entry.quantity}</dd></div>
          : <div><dt>Баланс после зачисления</dt><dd>{entry.balanceAfter} gp</dd></div>}
        <div><dt>{entry.kind === "order" ? "Списано" : "Начислено"}</dt><dd>{entry.amount} gp</dd></div>
        <div><dt>Ответ получен</dt><dd><time dateTime={new Date(entry.recordedAt).toISOString()}>{exactTime.format(entry.recordedAt)}</time></dd></div>
      </dl>
      <h3 className="activity-requests-title">Связанные запросы</h3>
      {links.length > 0 && (
        <ul className="activity-requests">
          {links.map(trace => (
            <li key={trace.key}>
              <button type="button" className="activity-trace-link" data-testid="activity-trace-link"
                data-kind={trace.kind} data-outcome={trace.outcome}
                onClick={() => setUnavailable(!requestTraceView(trace.key))}>
                <span>{traceRequest(trace.kind).label}{trace.kind === entry.kind && trace.key !== firstAttempt ? " · повтор" : ""}</span>
                <span>{trace.status === undefined ? outcomes[trace.outcome] : "HTTP " + trace.status} <span aria-hidden="true">↗</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {(missing > 0 || !links.length || unavailable) && (
        <p className="activity-trace-unavailable" role="status">
          {links.length ? "Часть запросов больше не хранится в диагностике." : "Для этой операции в диагностике не осталось запросов."}
        </p>
      )}
    </>
  );
}

function ActivityRow({ entry, expanded, onToggle }: { entry: ActivityEntry; expanded: boolean; onToggle: () => void }) {
  const purchase = entry.kind === "order";
  const detailsId = useId();
  return (
    <li className={"activity-row " + entry.kind} data-testid={"activity-" + entry.kind + "-" + entry.id}>
      <button type="button" className="activity-entry-trigger" aria-expanded={expanded} aria-controls={detailsId}
        data-testid="activity-toggle" onClick={onToggle}>
        <span className="entry-icon"><EntryIcon kind={entry.kind} /></span>
        <span className="entry-description">
          <span>{entry.heroName} <span aria-hidden="true">·</span> {purchase ? entry.itemName + " ×" + entry.quantity : "Сдача лута"}</span>
          <time dateTime={new Date(entry.recordedAt).toISOString()}>{shortTime.format(entry.recordedAt)}</time>
        </span>
        <strong className="entry-amount">
          <span className="visually-hidden">{purchase ? "Списано " : "Зачислено "}</span>
          <span aria-hidden="true">{purchase ? "−" : "+"}</span><span data-testid={purchase ? "receipt-total" : "loot-receipt-total"}>{entry.amount} gp</span>
        </strong>
        <svg className="activity-chevron" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={expanded ? "m5 12 5-5 5 5" : "m5 8 5 5 5-5"} />
        </svg>
      </button>
      <div id={detailsId} className="activity-detail" hidden={!expanded} data-testid="activity-detail">
        {expanded && <EntryDetail entry={entry} />}
      </div>
    </li>
  );
}

export function ActivityLog({ entries, footer }: { entries: ActivityEntry[]; footer?: ReactNode }) {
  const [selection, setSelection] = useState<ActivityEntry | null>(null);
  const expanded = selection && entries.includes(selection) ? selection : null;
  return (
    <section className="section activity-log" aria-labelledby="activity-heading" data-testid="activity-log">
      <div className="section-toolbar activity-toolbar">
        <SectionTitle title="Журнал операций" id="activity-heading" />
        <span className="activity-scope">На этой странице</span>
      </div>
      {entries.length
        ? <ol className="activity-entries" aria-label="Последние операции на этой странице" tabIndex={0} data-expanded={expanded !== null}>
            {entries.map(entry => {
              const key = entry.kind + "-" + entry.id + "-" + entry.recordedAt;
              return <ActivityRow key={key} entry={entry} expanded={expanded === entry}
                onToggle={() => setSelection(current => current === entry ? null : entry)} />;
            })}
          </ol>
        : <p className="activity-empty">Здесь появятся оплаченные покупки и зачисленный лут.</p>}
      {footer && <div className="activity-footer">{footer}</div>}
    </section>
  );
}
