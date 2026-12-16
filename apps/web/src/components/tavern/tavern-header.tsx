import type { ReactNode } from "react";
import { InnkeeperPortrait, type InnkeeperCue } from "./innkeeper-portrait";
import "./tavern-header-controls.css";

function EyeMark() {
  return (
    <svg viewBox="0 0 56 56" width="56" height="56" fill="none" aria-hidden="true">
      <path d="M28 2.5 53.5 28 28 53.5 2.5 28Z" stroke="currentColor" />
      <path d="M28 7 49 28 28 49 7 28Z" stroke="currentColor" opacity=".26" />
      <path d="M12 28c6-8 12-10 16-10s10 2 16 10c-6 8-12 10-16 10s-10-2-16-10Z" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="28" cy="28" r="6" fill="currentColor" />
      <path d="M28 22c3 3 3 9 0 12-3-3-3-9 0-12Z" fill="#211915" />
      <path d="M24 13h8m-8 30h8" stroke="currentColor" opacity=".65" />
    </svg>
  );
}

export function TavernHeader({ actions, innkeeperCue }: { actions?: ReactNode; innkeeperCue: InnkeeperCue | null }) {
  return (
    <header className="masthead masthead-with-controls">
      <div className="masthead-art" aria-hidden="true" />
      <div className="masthead-copy">
        <span className="ornament"><EyeMark /></span>
        <div>
          <div className="eyebrow">Книга трактирщика</div>
          <h1><span>У Одноглазого</span> Бехолдера</h1>
        </div>
      </div>
      <InnkeeperPortrait cue={innkeeperCue} />
      {actions && <div className="masthead-actions">{actions}</div>}
    </header>
  );
}
