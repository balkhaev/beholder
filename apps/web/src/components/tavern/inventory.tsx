import { categories, type Category, type Item } from "../../tavern-model";
import { AsyncActionButton } from "./async-action-button";
import { SectionTitle } from "./section-title";

function ItemMark({ category }: { category: Category }) {
  return (
    <svg viewBox="0 0 36 36" width="29" height="29" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {category === "potion" ? (
        <path d="M14 6h8m-7 0v9L8 25c-1 2 0 4 2 4h16c2 0 3-2 2-4l-7-10V6m-10 16h14m-9 3h.1m4 1h.1" />
      ) : category === "scroll" ? (
        <path d="M11 8h13a4 4 0 014 4v13a4 4 0 01-8 0H8a4 4 0 004 4h12M11 8a3 3 0 00-3 3v2h12v-2a3 3 0 00-3-3m-6 5v8m5-4h7m-7 4h7" />
      ) : (
        <path d="M14 25l9-10m-9 10 5 5m-5-5-5-5m6 11-2 2-4-4 2-2M23 15l4-9 3 3-4 9-7 5m4-8 3 3" />
      )}
    </svg>
  );
}

type MenuItemProps = { row: Item; selected: boolean; disabled: boolean; onSelect: (id: number) => void };

function MenuItem({ row, selected, disabled, onSelect }: MenuItemProps) {
  return (
    <button className="item" type="button" data-testid={"item-" + row.id} aria-pressed={selected} aria-controls="checkout" disabled={disabled} onClick={() => onSelect(row.id)}>
      <span className={"item-icon " + row.category}><ItemMark category={row.category} /></span>
      <span className="item-title">
        <strong>{row.name}</strong>
        <small>{categories[row.category] || row.category}</small>
        {row.category === "scroll" && <span className="magic-tag">Только магам</span>}
      </span>
      <span className="item-numbers">
        <span className="item-price">{row.price_gp} gp</span>
        <span className={"item-stock" + (row.stock <= 2 ? " low" : "")}><span>в наличии </span><b data-testid={"stock-" + row.id}>{row.stock}</b></span>
      </span>
      <span className="item-select-mark" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          {selected ? <path d="m3.5 8 3 3 6-6" /> : <path d="M8 3.5v9M3.5 8h9" />}
        </svg>
      </span>
    </button>
  );
}

type Props = { loading: boolean; refreshing: boolean; locked: boolean; unavailable: boolean; itemId: string; items: Item[]; onSelect: (id: number) => void; onRefresh: () => void };

export function Inventory({ loading, refreshing, locked, unavailable, itemId, items, onSelect, onRefresh }: Props) {
  return (
    <section className="section menu" aria-labelledby="stock-heading">
      <div className="section-toolbar">
        <div className="stock-heading">
          <SectionTitle title="Товары на складе" id="stock-heading" />
          <p>Выберите товар для покупки</p>
        </div>
        <AsyncActionButton className="quiet-button" busy={refreshing} disabled={locked} onClick={onRefresh} aria-label="Обновить склад и баланс">
          <span aria-hidden="true">↻</span> Обновить
        </AsyncActionButton>
      </div>
      {loading && !items.length ? (
        <div className="inventory shelf-placeholder" role="status">
          <div className="item shelf-placeholder-row"><p>Загружаем меню…</p></div>
          <div className="item shelf-placeholder-row" aria-hidden="true"><span /></div>
          <div className="item shelf-placeholder-row" aria-hidden="true"><span /></div>
        </div>
      ) : items.length === 0 ? (
        <div className="shelf-state">
          <span className="shelf-symbol" aria-hidden="true">{unavailable ? "!" : "◇"}</span>
          <div><strong>{unavailable ? "Меню недоступно." : "Склад пуст."}</strong>
            <p>{unavailable ? "Попробуйте обновить список." : "Если был завоз, обновите список."}</p></div>
        </div>
      ) : (
        <ul className="inventory">
          {items.map((row) => (
            <li key={row.id}>
              <MenuItem row={row} selected={itemId === String(row.id)} disabled={locked} onSelect={onSelect} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
