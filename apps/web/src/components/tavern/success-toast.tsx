import { useEffect, useState } from "react";

export type Toast = { key: string; title: string; message: string; showJournal?: boolean };

export function SuccessToast({ toast, onDismiss }: { toast: Toast | null; onDismiss: (key: string) => void }) {
  const [hovering, setHovering] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!toast || hovering || focused) return;
    const timeout = window.setTimeout(() => onDismiss(toast.key), 6000);
    return () => window.clearTimeout(timeout);
  }, [toast, hovering, focused, onDismiss]);

  return (
    <>
      <p className="visually-hidden" role="status" aria-atomic="true">{toast ? toast.title + ". " + toast.message : ""}</p>
      {toast && <aside className="success-toast" data-testid="success-toast" aria-label="Уведомление"
      onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovering(true); }}
      onPointerLeave={() => setHovering(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
      <span className="toast-check" aria-hidden="true">
        <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round"><path d="m4 10 4 4 8-8" /></svg>
      </span>
      <div role="status" aria-live="off" aria-atomic="true" className="toast-message">
        <strong>{toast.title}</strong>
        <p>{toast.message}</p>
      </div>
      {toast.showJournal && (
        <button className="toast-journal" type="button" onClick={() => {
          document.getElementById("activity-heading")?.focus();
          setFocused(false);
          setHovering(false);
          onDismiss(toast.key);
        }}>
          Журнал
        </button>
      )}
      <button className="toast-close" type="button" aria-label="Закрыть уведомление" onClick={() => { setFocused(false); setHovering(false); onDismiss(toast.key); }}>
        <svg aria-hidden="true" viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round"><path d="m5 5 10 10M15 5 5 15" /></svg>
      </button>
    </aside>}
    </>
  );
}
