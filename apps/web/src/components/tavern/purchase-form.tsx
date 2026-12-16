import type { FormEventHandler, ReactNode } from "react";
import type { Hero, Item, Issue } from "../../tavern-model";
import { AsyncActionButton } from "./async-action-button";
import { FieldIssue } from "./feedback";
import { SectionTitle } from "./section-title";

type Props = {
  hero?: Hero; item?: Item; quantity: string; units: number | null;
  estimated: bigint | null; subtotal: bigint | null; saving: bigint;
  issue: Issue | null; locked: boolean; disabled: boolean; busy: boolean; notice: ReactNode;
  onQuantityChange: (value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
};

export function PurchaseForm({ hero, item, quantity, units, estimated, subtotal, saving, issue, locked, disabled, busy, notice, onQuantityChange, onSubmit }: Props) {
  return (
    <section id="checkout" className="section ledger" aria-labelledby="checkout-heading">
      <div className="checkout-heading-row">
        <SectionTitle title="Расчёт покупки" id="checkout-heading" />
        <span className="checkout-stamp" aria-hidden="true">Касса</span>
        <button className="checkout-back" data-testid="back-to-stock" type="button" disabled={locked} onClick={() => {
          const selected = document.querySelector<HTMLElement>('.inventory [aria-pressed="true"]');
          (selected ?? document.getElementById("stock-heading"))?.focus();
        }}>К товарам</button>
      </div>
      <form noValidate onSubmit={onSubmit}>
        <div className="checkout-ticket">
          <p className={"selection" + (item ? " has-item" : "")}>{item ? item.name : "Выберите товар на складе."}</p>
          <div className="checkout-meta">
            <span className="checkout-buyer" data-testid="checkout-buyer">{hero ? hero.name + " · " + hero.gold_pieces + " gp" : "Герой не выбран"}</span>
            {item && <span data-testid="checkout-stock">В наличии {item.stock} · {item.price_gp} gp/шт.</span>}
          </div>
        </div>
        <div className="quantity-row">
          <div className="quantity-caption">
            <label htmlFor="quantity">Количество, шт.</label>
            <p className="hint" id="quantity-help">
              {saving > 0n ? "Скидка 10% · −" + saving + " gp" : units !== null && units >= 3 && item ? "Скидка 10% с округлением." : "От 3 шт. скидка 10%"}
            </p>
          </div>
          <div className="quantity-stepper">
            <button type="button" aria-label="Уменьшить количество" disabled={locked || !item || !units || units <= 1} onClick={() => units && onQuantityChange(String(units - 1))}>−</button>
            <input id="quantity" data-testid="order-quantity" type="number" inputMode="numeric" min="1" max={item?.stock} step="1" required value={quantity} disabled={locked || !item} aria-invalid={issue?.field === "quantity" || undefined} aria-describedby="quantity-help order-validation order-notice" onChange={(event) => onQuantityChange(event.target.value)} />
            <button type="button" aria-label="Увеличить количество" disabled={locked || !item || !units || units >= item.stock} onClick={() => units && onQuantityChange(String(units + 1))}>+</button>
          </div>
        </div>
        <FieldIssue id="order-validation" issue={issue} disabled={locked} />
        <div className="checkout-payment">
          <div className="estimate">
            <span>К оплате</span>
            <div>
              {saving > 0n && subtotal !== null && <del aria-label="До скидки">{subtotal.toString()} gp</del>}
              <strong data-testid="order-total">{estimated !== null ? estimated.toString() + " gp" : "—"}</strong>
            </div>
          </div>
          <AsyncActionButton id="checkout-primary" busy={busy} className="primary" data-testid="order-submit" type="submit"
            aria-label="Подтвердить покупку" disabled={disabled}>Оплатить</AsyncActionButton>
        </div>
      </form>
      {notice}
    </section>
  );
}
