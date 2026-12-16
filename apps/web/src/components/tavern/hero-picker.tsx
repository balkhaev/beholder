import { classes, classMarks, type Hero } from "../../tavern-model";

type Props = {
  hero?: Hero;
  heroes: Hero[];
  heroId: string;
  loading: boolean;
  locked: boolean;
  onChange: (id: string) => void;
};

export function HeroPicker({ hero, heroes, heroId, loading, locked, onChange }: Props) {
  return (
    <section className="section shopper" aria-label="Гость таверны">
      <div className="guest-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor"
          strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="8" r="3" /><path d="M5 19v-1a7 5 0 0114 0v1M4 20h16" />
        </svg>
      </div>
      <div className="guest-select">
        <label htmlFor="hero">Гость таверны</label>
        <select id="hero" data-testid="hero-select" value={heroId} disabled={locked || heroes.length === 0} onChange={(event) => onChange(event.target.value)}>
          {!heroes.length && <option value="">{loading ? "Загрузка…" : "Нет героев"}</option>}
          {heroes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>
      </div>
      {hero && (
        <div className={"hero-class " + hero.character_class}>
          <i aria-hidden="true">{classMarks[hero.character_class]}</i>{classes[hero.character_class] || hero.character_class}
        </div>
      )}
      <div className="balance" aria-live="polite">
        <span>Баланс</span>
        {hero ? <strong data-testid="hero-balance">{hero.gold_pieces} gp</strong> : <strong>—</strong>}
      </div>
    </section>
  );
}
