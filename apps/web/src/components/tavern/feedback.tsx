import type { ReactNode } from "react";
import type { Issue, Operation } from "../../tavern-model";
import type { TavernErrorInfo } from "../../tavern-errors";

type Callbacks = { onRefresh?: () => void; onRetry?: () => void; retryLabel?: string };

function NoticeAction({ action, onRefresh, onRetry, retryLabel }: Callbacks & Pick<Issue, "action">) {
  if (!action) return null;
  switch (action.id) {
    case "refresh":
      return onRefresh ? <button className="notice-button" type="button" onClick={onRefresh}>{action.label}</button> : null;
    case "retry":
      return onRetry ? <button className="notice-button" type="button" data-testid="retry" onClick={onRetry}>{retryLabel || action.label}</button> : null;
    default:
      return (
        <button className="notice-link" type="button" onClick={() => document.getElementById(action.id)?.focus()}>
          {action.label} <svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9 9 3M5 3h4v4" /></svg>
        </button>
      );
  }
}

function NoticeCard({
  info, children, alert, testId = "error", tone = "warning",
}: {
  info: Issue; children?: ReactNode; alert?: boolean; testId?: string; tone?: "warning" | "pending";
}) {
  return (
    <div className={"notice-card " + tone}>
      <span className="notice-mark" aria-hidden="true">{tone === "pending" ? "…" : "!"}</span>
      <div className="notice-copy">
        <div role={alert ? "alert" : undefined}>
          <div className="notice-title">{info.title}</div>
          <p data-testid={testId}>{info.message}</p>
          {info.help && <p className="notice-help">{info.help}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

export function FieldIssue({ id, issue }: { id: string; issue: Issue | null }) {
  // Keep the live region mounted, so entering a value announces a new issue.
  return (
    <div id={id} className="field-issue" data-testid={id} aria-live="polite">
      {issue && <NoticeCard info={issue}><NoticeAction action={issue.action} /></NoticeCard>}
    </div>
  );
}

export function OperationNotice({
  kind, busy, info, onRetry, onRefresh,
}: Callbacks & { kind: Operation["kind"]; busy: boolean; info: TavernErrorInfo | null }) {
  const id = kind + "-notice";
  return (
    <div id={id} data-testid={id} className="operation-feedback">
      {busy && (
        <div className="notice-card working" role="status">
          <span className="notice-mark" aria-hidden="true">…</span>
          <p>Операция выполняется…</p>
        </div>
      )}
      {!busy && info && (
        <NoticeCard info={info} alert tone={onRetry ? "pending" : "warning"}>
          <NoticeAction action={info.action} onRefresh={onRefresh} onRetry={onRetry}
            retryLabel={kind === "order" ? "Повторить покупку" : "Повторить пополнение"} />
        </NoticeCard>
      )}
    </div>
  );
}

export function GlobalNotice({ info, onRefresh }: { info: TavernErrorInfo; onRefresh?: () => void }) {
  return (
    <section className="feedback" aria-label="Обновление данных" data-testid="global-notice">
      <NoticeCard info={info} alert testId="load-error">
        <NoticeAction action={info.action} onRefresh={onRefresh} />
      </NoticeCard>
    </section>
  );
}
