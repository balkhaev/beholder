import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { DemoResetNotice, DemoResetState } from "../../use-demo-reset";
import { AsyncActionButton } from "./async-action-button";

function ResetNotice({ notice }: { notice: DemoResetNotice }) {
  return (
    <div role="alert">
      <strong>{notice.title}</strong>
      <p>{notice.message}</p>
    </div>
  );
}

export function DemoReset({ reset, disabled, recoveryTarget }: {
  reset: DemoResetState; disabled: boolean; recoveryTarget: RefObject<HTMLDivElement | null>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const retryInDialog = useRef<HTMLButtonElement>(null);
  const retryInRecovery = useRef<HTMLButtonElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const wasRunning = useRef(false);

  function restoreFocus() {
    const recovery = recoveryTarget.current?.firstElementChild ? recoveryTarget.current : null;
    const availableTrigger = trigger.current && !trigger.current.disabled ? trigger.current : null;
    (retryInRecovery.current ?? availableTrigger ?? recovery ?? document.getElementById("activity-heading"))?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (wasRunning.current && !reset.running) {
      if (dialog.current?.open) {
        if (reset.pending) retryInDialog.current?.focus({ preventScroll: true });
        else dialog.current.close();
      } else {
        restoreFocus();
      }
    }
    wasRunning.current = reset.running;
  }, [reset.running, reset.pending]);

  if (!reset.enabled && !reset.notice && !reset.running && !reset.pending) return null;

  function open() {
    dialog.current?.showModal();
    setDialogOpen(true);
    cancel.current?.focus({ preventScroll: true });
  }

  function close() {
    if (!reset.running) dialog.current?.close();
  }

  return (
    <div className="demo-reset">
      {reset.enabled && (
        <button ref={trigger} className="demo-reset-trigger" data-testid="demo-reset-trigger" type="button"
          aria-haspopup="dialog" title="Сбросить демо" disabled={disabled || reset.running || reset.pending} onClick={open}>
          Сбросить
        </button>
      )}
      {!dialogOpen && reset.notice && recoveryTarget.current && createPortal(
        <div className="demo-reset-warning">
          <ResetNotice notice={reset.notice} />
          {reset.pending && (
            <AsyncActionButton ref={retryInRecovery} className="secondary" data-testid="demo-reset-retry" busy={reset.running} onClick={reset.retry}>
              Повторить сброс
            </AsyncActionButton>
          )}
        </div>, recoveryTarget.current,
      )}
      <dialog ref={dialog} className="demo-reset-dialog" aria-labelledby="demo-reset-heading" aria-describedby="demo-reset-description"
        onCancel={event => { if (reset.running) event.preventDefault(); }}
        onClose={() => {
          setDialogOpen(false);
          requestAnimationFrame(restoreFocus);
        }}>
        <h2 id="demo-reset-heading">Сбросить демо?</h2>
        <p id="demo-reset-description">
          Для всех посетителей вернутся исходные балансы, отметки проклятия и остатки товаров.
          История покупок и сдачи лута будет очищена.
        </p>
        {dialogOpen && reset.pending && reset.notice && (
          <div className="demo-reset-warning"><ResetNotice notice={reset.notice} /></div>
        )}
        <div className="demo-reset-actions">
          <button ref={cancel} type="button" data-testid="demo-reset-cancel" className="secondary" disabled={reset.running} onClick={close}>
            {reset.pending ? "Закрыть" : "Отмена"}
          </button>
          {reset.pending ? (
            <AsyncActionButton ref={retryInDialog} type="button" data-testid={dialogOpen ? "demo-reset-retry" : undefined}
              className="danger-button" busy={reset.running} onClick={reset.retry}>Повторить сброс</AsyncActionButton>
          ) : (
            <AsyncActionButton type="button" data-testid="demo-reset-confirm" className="danger-button"
              busy={reset.running} onClick={reset.confirm}>Сбросить демо</AsyncActionButton>
          )}
        </div>
      </dialog>
    </div>
  );
}
