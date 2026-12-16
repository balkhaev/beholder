import { useRef } from "react";
import type { DemoResetState } from "../../use-demo-reset";

export function DemoReset({ reset, disabled }: { reset: DemoResetState; disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  if (!reset.enabled && !reset.notice && !reset.running && !reset.pending) return null;

  function open() {
    dialog.current?.showModal();
    cancel.current?.focus();
  }

  function close() {
    dialog.current?.close();
    trigger.current?.focus();
  }

  return (
    <div className="demo-reset">
      {reset.enabled && !reset.pending && !reset.running && (
        <button ref={trigger} className="demo-reset-trigger" data-testid="demo-reset-trigger" type="button" disabled={disabled} onClick={open}>
          Сбросить демо
        </button>
      )}
      {reset.running && <p className="demo-reset-progress" role="status">Сбрасываем демо…</p>}
      {reset.notice && (
        <div className="demo-reset-warning">
          <div role="alert">
            <strong>{reset.notice.title}</strong>
            <p>{reset.notice.message}</p>
          </div>
          {reset.pending && !reset.running && (
            <button type="button" className="secondary" data-testid="demo-reset-retry" onClick={reset.retry}>Повторить сброс</button>
          )}
        </div>
      )}
      <dialog ref={dialog} className="demo-reset-dialog" aria-labelledby="demo-reset-heading" aria-describedby="demo-reset-description">
        <h2 id="demo-reset-heading">Сбросить демо?</h2>
        <p id="demo-reset-description">
          Для всех посетителей вернутся исходные балансы героев и остатки товаров.
          История покупок и сдачи лута будет очищена.
        </p>
        <div className="demo-reset-actions">
          <button ref={cancel} type="button" data-testid="demo-reset-cancel" className="secondary" onClick={close}>Отмена</button>
          <button type="button" data-testid="demo-reset-confirm" className="danger-button" onClick={() => {
            dialog.current?.close();
            reset.confirm();
          }}>Сбросить демо</button>
        </div>
      </dialog>
    </div>
  );
}
