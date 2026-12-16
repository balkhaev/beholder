import type { FormEventHandler, ReactNode } from "react";
import type { Hero, Item, Issue, PurchaseResult } from "../../tavern-model";
import { FieldIssue } from "./feedback";
import { SectionTitle } from "./section-title";

function Receipt({ result }: { result: PurchaseResult }) {
  return (
    <div className="receipt" role="status">
      <span className="receipt-badge"><span aria-hidden="true">✓</span> Оплачено</span>
      <p>{result.heroName} · {result.itemName} × {result.quantity}</p>
      <strong data-testid="receipt-total">{result.total_gp} gp</strong>
    </div>
  );
}

type Props = {
  hero?: Hero; item?: Item; quantity: string; units: number | null;
  estimated: bigint | null; subtotal: bigint | null; saving: bigint;
  issue: Issue | null; locked: boolean; disabled: boolean; notice: ReactNode;
  receipt: PurchaseResult | null; onQuantityChange: (value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
};

export function PurchaseForm({ hero, item, quantity, units, estimated, subtotal, saving, issue, locked, disabled, notice, receipt, onQuantityChange, onSubmit }: Props) {
  return (
    <section id="checkout" className="section ledger" aria-labelledby="checkout-heading">
      <SectionTitle index="03" title="Расчёт покупки" id="checkout-heading" />
      <form noValidate onSubmit={onSubmit}>
        <div className="checkout-ticket">
          <span>{hero ? "Покупатель: " + hero.name : "Герой не выбран"}</span>
          <p className={"selection" + (item ? " has-item" : "")}>{item ? item.name : "Выберите товар на складе."}</p>
        </div>
        <label htmlFor="quantity">Количество, шт.</label>
        <div className="quantity-stepper">
          <button type="button" aria-label="Уменьшить количество" disabled={locked || !item || !units || units <= 1} onClick={() => units && onQuantityChange(String(units - 1))}>−</button>
          <input id="quantity" data-testid="order-quantity" type="number" inputMode="numeric" min="1" max={item?.stock} step="1" required value={quantity} disabled={locked || !item} aria-invalid={issue?.field === "quantity" || undefined} aria-describedby="quantity-help order-validation order-notice" onChange={(event) => onQuantityChange(event.target.value)} />
          <button type="button" aria-label="Увеличить количество" disabled={locked || !item || !units || units >= item.stock} onClick={() => units && onQuantityChange(String(units + 1))}>+</button>
        </div>
        <p className="hint" id="quantity-help">{saving > 0n ? "Скидка 10% · экономия " + saving + " gp" : units !== null && units >= 3 && item ? "Скидка 10% с округлением вверх." : "От трёх единиц одного товара: скидка 10%."}</p>
        <FieldIssue id="order-validation" issue={issue} />
        <div className="estimate">
          <span>К оплате <small>предварительно</small></span>
          <div>
            {saving > 0n && subtotal !== null && <del aria-label="До скидки">{subtotal.toString()} gp</del>}
            <strong data-testid="order-total">{estimated !== null ? estimated.toString() + " gp" : "—"}</strong>
          </div>
        </div>
        <button className="primary" data-testid="order-submit" type="submit" disabled={disabled}>Подтвердить покупку</button>
      </form>
      {notice}
      {receipt && <Receipt result={receipt} />}
    </section>
  );
}
