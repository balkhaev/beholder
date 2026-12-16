import { classes, classMarks, type Hero } from "../../tavern-model";
import { SectionTitle } from "./section-title";

type Props = { hero?: Hero; heroes: Hero[]; heroId: string; loading: boolean; locked: boolean; onChange: (id: string) => void };

export function HeroPicker({ hero, heroes, heroId, loading, locked, onChange }: Props) {
  return (
    <section className="section shopper">
      <SectionTitle index="01" title="Гость таверны" />
      <div className="guest-fields">
        <div className="guest-select">
          <label htmlFor="hero">Выберите героя</label>
          <select id="hero" data-testid="hero-select" value={heroId} disabled={locked || heroes.length === 0} onChange={(event) => onChange(event.target.value)}>
            {!heroes.length && <option value="">{loading ? "Загрузка…" : "Нет героев"}</option>}
            {heroes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </div>
        {hero && (
          <div className="hero-details" aria-live="polite">
            <div className={"hero-class " + hero.character_class}><span>Класс</span><strong><i aria-hidden="true">{classMarks[hero.character_class]}</i>{classes[hero.character_class] || hero.character_class}</strong></div>
            <div className="balance"><span>Баланс</span><strong data-testid="hero-balance">{hero.gold_pieces} gp</strong></div>
          </div>
        )}
      </div>
    </section>
  );
}
