import type { ComponentPropsWithRef } from "react";

type Props = ComponentPropsWithRef<"button"> & { busy?: boolean };

export function AsyncActionButton({ busy = false, children, className = "", disabled, onClick, type = "button", ...props }: Props) {
  return (
    <button {...props} type={type} className={("async-action " + className).trim()}
      disabled={disabled && !busy} aria-disabled={busy || undefined} aria-busy={busy || undefined}
      onClick={event => {
        if (busy) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}>
      <span className="async-action-label">{children}</span>
      {busy && <span className="async-action-indicator" data-async-spinner="" aria-hidden="true"><span /></span>}
    </button>
  );
}
