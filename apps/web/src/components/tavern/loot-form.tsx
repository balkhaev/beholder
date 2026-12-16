import type { FormEventHandler, ReactNode } from "react";
import type { Hero, Issue } from "../../tavern-model";
import { AsyncActionButton } from "./async-action-button";
import { FieldIssue } from "./feedback";
import { SectionTitle } from "./section-title";

type Props = {
  hero?: Hero; earned: string; issue: Issue | null; locked: boolean; disabled: boolean; busy: boolean;
  notice: ReactNode; onAmountChange: (value: string) => void;
  onTouch: () => void; onSubmit: FormEventHandler<HTMLFormElement>;
};

export function LootForm({ hero, earned, issue, locked, disabled, busy, notice, onAmountChange, onTouch, onSubmit }: Props) {
  return (
    <section className="section loot" aria-labelledby="loot-heading">
      <SectionTitle title="Сдача лута" id="loot-heading" />
      <form noValidate onSubmit={onSubmit}>
        <label htmlFor="earned">Найденное золото, gp</label>
        <div className="loot-controls">
          <input id="earned" data-testid="loot-amount" type="number" inputMode="numeric" min="1" step="1" required placeholder="Например, 12" value={earned} disabled={locked || !hero}
          aria-invalid={issue?.field === "earned" || undefined} aria-describedby="loot-target loot-validation loot-notice"
            onBlur={onTouch} onChange={(event) => onAmountChange(event.target.value)} />
          <AsyncActionButton busy={busy} data-testid="loot-submit" className="secondary" type="submit" disabled={disabled}>Зачислить</AsyncActionButton>
        </div>
        <p id="loot-target" className="hint">{hero ? "Зачислится на счёт: " + hero.name : "Выберите героя, чтобы пополнить кошелёк."}</p>
        <FieldIssue id="loot-validation" issue={issue} disabled={locked} />
      </form>
      {notice}
    </section>
  );
}
