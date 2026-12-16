import type { FormEventHandler, ReactNode } from "react";
import type { Hero, Issue, LootResult } from "../../tavern-model";
import { FieldIssue } from "./feedback";
import { SectionTitle } from "./section-title";

type Props = {
  hero?: Hero; earned: string; issue: Issue | null; locked: boolean; disabled: boolean;
  notice: ReactNode; lootResult: LootResult | null; onAmountChange: (value: string) => void;
  onTouch: () => void; onSubmit: FormEventHandler<HTMLFormElement>;
};

export function LootForm({ hero, earned, issue, locked, disabled, notice, lootResult, onAmountChange, onTouch, onSubmit }: Props) {
  return (
    <section className="section loot">
      <SectionTitle index="04" title="Сдача лута" />
      <form noValidate onSubmit={onSubmit}>
        <label htmlFor="earned">Найденное золото, gp</label>
        <input id="earned" data-testid="loot-amount" type="number" inputMode="numeric" min="1" step="1" required placeholder="Например, 12" value={earned} disabled={locked || !hero}
          aria-invalid={issue?.field === "earned" || undefined} aria-describedby="loot-target loot-validation loot-notice"
          onBlur={onTouch} onChange={(event) => onAmountChange(event.target.value)} />
        <p id="loot-target" className="hint">{hero ? "Зачислится на счёт: " + hero.name : "Выберите героя, чтобы пополнить кошелёк."}</p>
        <FieldIssue id="loot-validation" issue={issue} />
        <button data-testid="loot-submit" className="secondary" type="submit" disabled={disabled}>Пополнить кошелёк</button>
      </form>
      {notice}
      {lootResult && <div className="loot-result" role="status"><strong>Золото зачислено</strong><p>{lootResult.heroName}: начислено {lootResult.gold_earned} gp.</p></div>}
    </section>
  );
}
