import { classes, type Hero } from "../../tavern-model";
import "./hero-picker.css";

type Props = {
  hero?: Hero;
  heroes: Hero[];
  heroId: string;
  loading: boolean;
  locked: boolean;
  onChange: (id: string) => void;
};

function ClassMark({ character }: { character?: Hero["character_class"] }) {
  return (
    <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor"
      strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {character === "fighter"
        ? <path d="M12 3.5 19 6v5.5c0 3.7-2.9 6.7-7 9-4.1-2.3-7-5.3-7-9V6l7-2.5Zm0 4v8m-3-4h6" />
        : character === "wizard"
          ? <path d="M12 3 14.5 9.5 21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Zm6 1.5v4m-2-2h4" />
          : character === "rogue"
            ? <path d="m12 4 7 8-7 8-7-8 7-8Zm-3 8h6M12 9v6" />
            : <><circle cx="12" cy="8" r="3" /><path d="M5 19v-1a7 5 0 0 1 14 0v1" /></>}
    </svg>
  );
}

export function HeroPicker({ hero, heroes, heroId, loading, locked, onChange }: Props) {
  const name = hero?.name ?? (loading ? "Загрузка…" : "Нет героев");
  const character = hero ? classes[hero.character_class] || hero.character_class : "Гость таверны";
  return (
    <section className="shopper" aria-label="Гость таверны">
      <div className="guest-select">
        <label className="visually-hidden" htmlFor="hero">Гость таверны</label>
        <div className="guest-face" aria-hidden="true">
          <span className="guest-mark" data-character={hero?.character_class}><ClassMark character={hero?.character_class} /></span>
          <div className="guest-identity">
            <strong title={name}>{name}</strong>
            <div className="hero-details">
              <span className="hero-class" data-character={hero?.character_class}>{character}</span>
              {hero?.is_cursed ? <span className="hero-curse">Проклят</span> : null}
            </div>
          </div>
          <svg className="guest-chevron" viewBox="0 0 16 16" width="15" height="15" fill="none"
            stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="m4 6 4 4 4-4" />
          </svg>
        </div>
        <select id="hero" data-testid="hero-select" value={heroId}
          disabled={locked || heroes.length === 0} onChange={(event) => onChange(event.target.value)}>
          {!heroes.length && <option value="">{loading ? "Загрузка…" : "Нет героев"}</option>}
          {heroes.map(row => (
            <option key={row.id} value={row.id}>{row.name} · {classes[row.character_class] || row.character_class}{row.is_cursed ? " · Проклят" : ""}</option>
          ))}
        </select>
      </div>
      <div className="balance" aria-live="polite">
        <svg className="wallet-mark" viewBox="0 0 24 24" width="19" height="19" fill="none"
          stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8" /><path d="M12 8.5v7m-2.5-5h5m-5 3h5" />
        </svg>
        <div>
          <span>Баланс</span>
          {hero ? <strong data-testid="hero-balance">{hero.gold_pieces} gp</strong> : <strong>—</strong>}
        </div>
      </div>
    </section>
  );
}
