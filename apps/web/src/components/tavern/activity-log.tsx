import type { ReactNode } from "react";
import type { ActivityEntry } from "../../tavern-model";
import { SectionTitle } from "./section-title";

const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });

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

function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const purchase = entry.kind === "order";
  return (
    <li className={"activity-row " + entry.kind} data-testid={"activity-" + entry.kind + "-" + entry.id}>
      <span className="entry-icon"><EntryIcon kind={entry.kind} /></span>
      <div className="entry-description">
        <p>{entry.heroName} <span aria-hidden="true">·</span> {purchase ? entry.itemName + " ×" + entry.quantity : "Сдача лута"}</p>
        <time dateTime={new Date(entry.recordedAt).toISOString()}>{timeFormat.format(entry.recordedAt)}</time>
      </div>
      <strong className="entry-amount">
        <span className="visually-hidden">{purchase ? "Списано " : "Зачислено "}</span>
        <span aria-hidden="true">{purchase ? "−" : "+"}</span><span data-testid={purchase ? "receipt-total" : "loot-receipt-total"}>{entry.amount} gp</span>
      </strong>
    </li>
  );
}

export function ActivityLog({ entries, footer }: { entries: ActivityEntry[]; footer?: ReactNode }) {
  return (
    <section className="section activity-log" aria-labelledby="activity-heading" data-testid="activity-log">
      <div className="section-toolbar activity-toolbar">
        <SectionTitle index="05" title="Журнал операций" id="activity-heading" />
        <span className="activity-scope">На этой странице</span>
      </div>
      {entries.length
        ? <ol className="activity-entries" aria-label="Последние операции на этой странице" tabIndex={0}>
            {entries.map((entry) => <ActivityRow key={entry.kind + "-" + entry.id} entry={entry} />)}
          </ol>
        : <p className="activity-empty">Здесь появятся оплаченные покупки и зачисленный лут.</p>}
      {footer && <div className="activity-footer">{footer}</div>}
    </section>
  );
}
