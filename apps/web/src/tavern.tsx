import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";

type CharacterClass = "fighter" | "wizard" | "rogue";
type Category = "potion" | "scroll" | "gear";
type Hero = { id: number; name: string; character_class: CharacterClass; gold_pieces: number };
type Item = { id: number; name: string; category: Category; price_gp: number; stock: number };
type Lists = { adventurers: Hero[]; menu: Item[] };
type OrderReceipt = { id: number; status: "paid"; adventurer_id: number; item_id: number; quantity: number; total_gp: number };
type LootReceipt = { id: number; adventurer_id: number; gold_earned: number; gold_pieces: number };
type RequestPayload = Record<string, string | number>;
type Operation = { path: string; heroName: string; payload: RequestPayload } & (
  | { kind: "order"; itemName: string }
  | { kind: "loot" }
);
type Issue = { message: string; help?: string; field?: "quantity" | "earned"; action?: { id: string; label: string } };
type NoticeProps = {
  kind: Operation["kind"];
  busy: boolean;
  pending: Operation | null;
  message: string;
  messageKind: Operation["kind"] | null;
  send: (op: Operation) => Promise<void>;
};

const classes = { fighter: "Воин", wizard: "Маг", rogue: "Плут" };
const categories = { potion: "Зелье", scroll: "Свиток", gear: "Снаряжение" };
const classMarks = { fighter: "♜", wizard: "✦", rogue: "◆" };
const maxAmount = BigInt(Number.MAX_SAFE_INTEGER);
const errors: Record<string, string> = {
  out_of_stock: "На складе уже нет нужного количества. Остатки обновлены.",
  cannot_read_magic: "Свитки может покупать только маг.",
  not_enough_gold: "У героя не хватает золота.",
  balance_limit_exceeded: "В кошельке не хватит места для такой суммы.",
  idempotency_key_reused: "Этот ключ уже занят другим запросом. Новая операция получит новый ключ.",
};

function integer(input: string) {
  if (!/^\d+$/.test(input)) return null;
  const number = Number(input);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}


function idempotencyKey() {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  // Compose's isolated HTTP test network is not a secure context in Chromium.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function purchaseTotal(price: number, quantity: number) {
  const full = BigInt(price) * BigInt(quantity);
  return quantity >= 3 ? (full * 9n + 9n) / 10n : full;
}

async function getList<K extends keyof Lists>(path: K): Promise<Lists[K]> {
  const response = await fetch('/api/v1/' + path, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Не удалось получить данные.');
  const result = await response.json();
  if (!Array.isArray(result)) throw new Error('Неверный формат данных.');
  return result;
}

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

function FieldIssue({ id, issue }: { id: string; issue: Issue | null }) {
  return (
    <div id={id} className="field-issue" data-testid={id} aria-live="polite">
      {issue && (
        <div className="field-issue-content">
          <span className="issue-icon" aria-hidden="true">!</span>
          <div>
            <p data-testid="error">{issue.message}</p>
            {issue.help && <small>{issue.help}</small>}
            {issue.action && (
              <a className="issue-link" href={"#" + issue.action.id} onClick={(event) => {
                const target = issue.action && document.getElementById(issue.action.id);
                if (target) {
                  event.preventDefault();
                  target.focus();
                }
              }}>{issue.action.label}</a>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function orderPrecheck({ hero, item, units, estimated }: { hero?: Hero; item?: Item; units: number | null; estimated: bigint | null }): Issue | null {
  if (!hero) return { message: "Выберите героя." };
  if (!item) return { message: "Выберите товар на складе." };
  if (!units) return { field: "quantity", message: "Введите целое количество от 1." };
  if (units > item.stock) return {
    field: "quantity",
    message: "На складе только " + item.stock + " шт. Уменьшите количество.",
  };
  if (item.category === "scroll" && hero.character_class !== "wizard") {
    return { message: errors.cannot_read_magic, action: { id: "hero", label: "Выбрать мага" } };
  }
  if (estimated !== null && estimated > BigInt(hero.gold_pieces)) {
    return {
      message: errors.not_enough_gold,
      help: "Не хватает " + (estimated - BigInt(hero.gold_pieces)) + " gp. Можно уменьшить количество.",
      action: { id: "earned", label: "Перейти к сдаче лута" },
    };
  }
  return null;
}

function lootPrecheck({ hero, amount }: { hero?: Hero; amount: number | null }): Issue | null {
  if (!hero) return { message: "Выберите героя." };
  if (!amount) return { field: "earned", message: "Введите положительное целое число монет." };
  if (BigInt(hero.gold_pieces) + BigInt(amount) > maxAmount) {
    return { field: "earned", message: errors.balance_limit_exceeded, help: "Введите меньшую сумму." };
  }
  return null;
}

function Heading({ index, title, id }: { index: string; title: string; id?: string }) {
  return <h2 id={id} tabIndex={id ? -1 : undefined} className="section-title"><span aria-hidden="true">{index}</span>{title}</h2>;
}

function ActionNotice({ kind, busy, pending, message, messageKind, send }: NoticeProps) {
  if (messageKind !== kind) return null;
  return (
    <div className="action-notice">
      {busy && <p role="status">Операция выполняется…</p>}
      {message && <p data-testid="error" role="alert">{message}</p>}
      {pending && !busy && (
        <button className="secondary" type="button" data-testid="retry" onClick={() => send(pending)}>
          Повторить {kind === "order" ? "покупку" : "пополнение"}
        </button>
      )}
    </div>
  );
}

export function App() {
  const [heroes, setHeroes] = useState<Hero[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [heroId, setHeroId] = useState("");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [earned, setEarned] = useState("");
  const [earnedTouched, setEarnedTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<Operation["kind"] | null>(null);
  const [receipt, setReceipt] = useState<(OrderReceipt & { itemName: string; heroName: string }) | null>(null);
  const [lootResult, setLootResult] = useState<(LootReceipt & { heroName: string }) | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const inFlight = useRef(false);

  const hero = heroes.find((row) => String(row.id) === heroId);
  const item = items.find((row) => String(row.id) === itemId);
  const units = integer(quantity);
  const amount = integer(earned);
  const estimated = item && units ? purchaseTotal(item.price_gp, units) : null;
  const locked = busy || !!pending || loading;
  const orderIssue = orderPrecheck({ hero, item, units, estimated });
  const lootIssue = lootPrecheck({ hero, amount });
  const orderServerMessage = messageKind === "order" && message;
  const lootServerMessage = messageKind === "loot" && message;
  const shownOrderIssue = !locked && !loadError && !orderServerMessage && item ? orderIssue : null;
  const shownLootIssue = !locked && !loadError && !lootServerMessage && (earnedTouched || earned !== "") ? lootIssue : null;
  const subtotal = item && units ? BigInt(item.price_gp) * BigInt(units) : null;
  const saving = subtotal !== null && estimated !== null ? subtotal - estimated : 0n;

  async function refresh(scope: "all" | keyof Lists = "all") {
    const tasks: Promise<void>[] = [];
    if (scope === "all" || scope === "adventurers") {
      tasks.push(getList("adventurers").then((list) => {
        setHeroes(list);
        setHeroId((selected) => list.some((row) => String(row.id) === selected) ? selected : list[0] ? String(list[0].id) : "");
      }));
    }
    if (scope === "all" || scope === "menu") {
      tasks.push(getList("menu").then((list) => {
        setItems(list);
        setItemId((selected) => list.some((row) => String(row.id) === selected) ? selected : "");
      }));
    }
    const results = await Promise.allSettled(tasks);
    if (results.some((result) => result.status === "rejected")) throw new Error("refresh failed");
  }

  async function load() {
    setLoading(true);
    setLoadError("");
    try {
      await refresh();
    } catch {
      setLoadError("Не удалось загрузить данные. Попробуйте обновить список.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function send(operation: Operation) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessageKind(operation.kind);
    setMessage("");
    setLoadError("");
    try {
      const response = await fetch(operation.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(operation.payload),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (response.status >= 500) throw new Error("unknown outcome");
      setPending(null);
      if (!response.ok) {
        const code = typeof result.error === "string" ? result.error : result.error?.code;
        let errorMessage = errors[code] || "Операция отклонена. Проверьте данные и попробуйте снова.";
        if (code === "out_of_stock") {
          try {
            await refresh("menu");
          } catch {
            errorMessage = "На складе уже нет нужного количества. Не удалось обновить остатки.";
          }
        } else if (code === "not_enough_gold" || code === "cannot_read_magic" || code === "balance_limit_exceeded") {
          try {
            await refresh("adventurers");
          } catch {
            setLoadError("Не удалось обновить данные героя. Обновите список перед следующей операцией.");
          }
        }
        setMessage(errorMessage);
      } else {
        if (operation.kind === "order") {
          const orderReceipt = result as OrderReceipt;
          setReceipt({ ...orderReceipt, itemName: operation.itemName, heroName: operation.heroName });
        } else {
          const lootReceipt = result as LootReceipt;
          setLootResult({ ...lootReceipt, heroName: operation.heroName });
          setEarned("");
          setEarnedTouched(false);
          // Use the server's value immediately, even if the following GET fails.
          setHeroes((list) => list.map((row) => row.id === lootReceipt.adventurer_id ? { ...row, gold_pieces: lootReceipt.gold_pieces } : row));
        }
        try {
          await refresh(operation.kind === "order" ? "all" : "adventurers");
        } catch {
          setLoadError("Операция выполнена, но не удалось обновить данные. Обновите список перед следующей операцией.");
        }
      }
    } catch {
      setPending(operation);
      setMessage("Ответ не получен. Повторите тот же запрос: нового списания не будет.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function order(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current || loadError) return;
    if (orderIssue || !hero || !item || !units) return;
    setReceipt(null);
    void send({
      kind: "order",
      path: "/api/v1/orders",
      heroName: hero.name,
      itemName: item.name,
      payload: { idempotency_key: idempotencyKey(), adventurer_id: hero.id, item_id: item.id, quantity: units },
    });
  }

  function loot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current || loadError) return;
    if (lootIssue || !hero || !amount) {
      setEarnedTouched(true);
      return;
    }
    setLootResult(null);
    void send({
      kind: "loot",
      path: "/api/v1/adventurers/" + encodeURIComponent(hero.id) + "/loot",
      heroName: hero.name,
      payload: { idempotency_key: idempotencyKey(), gold_earned: amount },
    });
  }

  function clearMessage(kind: Operation["kind"]) {
    if (messageKind === kind) setMessage("");
  }

  function changeHero(event: ChangeEvent<HTMLSelectElement>) {
    setHeroId(event.target.value);
    setMessage("");
  }

  function changeQuantity(value: string) {
    setQuantity(value);
    clearMessage("order");
  }

  function selectItem(id: number) {
    if (itemId !== String(id)) changeQuantity("1");
    setItemId(String(id));
    if (window.matchMedia("(max-width: 760px)").matches) {
      requestAnimationFrame(() => {
        const heading = document.getElementById("checkout-heading");
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView({
          block: "start",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        });
      });
    }
  }

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead-art" aria-hidden="true" />
        <div className="masthead-copy">
          <div className="eyebrow"><span className="ornament"><EyeMark /></span> Книга трактирщика</div>
          <h1>У Одноглазого Бехолдера</h1>
          <p>Торгуйте с героями, проверяйте запасы и ведите счёт в золотых.</p>
        </div>
      </header>

      <main className="counter">
        {loadError && (
          <section className="feedback" aria-label="Обновление данных">
            <p role="alert">{loadError}</p>
            {!pending && <button className="secondary" type="button" disabled={busy || loading} onClick={load}>Обновить список</button>}
          </section>
        )}
        <div className="main-column">
          <section className="section shopper">
            <Heading index="01" title="Гость таверны" />
            <div className="guest-fields">
              <div className="guest-select">
                <label htmlFor="hero">Выберите героя</label>
                <select id="hero" data-testid="hero-select" value={heroId} disabled={locked || heroes.length === 0} onChange={changeHero}>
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

          <section className="section menu">
            <div className="section-toolbar">
              <Heading index="02" title="Товары на складе" />
              <button className="quiet-button" type="button" disabled={locked} onClick={load} aria-label="Обновить склад и баланс">
                <span aria-hidden="true">↻</span> Обновить
              </button>
            </div>
            {loading && !items.length ? <p role="status">Загружаем меню…</p> : items.length === 0 ? <p>{loadError ? 'Меню недоступно.' : 'Склад пуст.'}</p> : (
              <ul className="inventory">
                {items.map((row) => (
                  <li key={row.id}>
                    <button className="item" type="button" data-testid={"item-" + row.id} aria-pressed={itemId === String(row.id)} aria-controls="checkout" disabled={locked} onClick={() => selectItem(row.id)}>
                      <span className={"item-icon " + row.category}><ItemMark category={row.category} /></span>
                      <span className="item-title">
                        <strong>{row.name}</strong>
                        <small>{categories[row.category] || row.category}</small>
                        {row.category === "scroll" && <span className="magic-tag">Только магам</span>}
                      </span>
                      <span className={"item-stock" + (row.stock <= 2 ? " low" : "")}>Остаток <b data-testid={"stock-" + row.id}>{row.stock}</b></span>
                      <span className="item-price">{row.price_gp} gp<small>за шт.</small></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="aside-column">
          <section id="checkout" className="section ledger" aria-labelledby="checkout-heading">
            <Heading index="03" title="Расчёт покупки" id="checkout-heading" />
            <form noValidate onSubmit={order}>
              <div className="checkout-ticket">
                <span>{hero ? "Покупатель: " + hero.name : "Герой не выбран"}</span>
                <p className={"selection" + (item ? " has-item" : "")}>{item ? item.name : "Выберите товар на складе."}</p>
              </div>
              <label htmlFor="quantity">Количество, шт.</label>
              <div className="quantity-stepper">
                <button type="button" aria-label="Уменьшить количество" disabled={locked || !item || !units || units <= 1} onClick={() => units && changeQuantity(String(units - 1))}>−</button>
                <input id="quantity" data-testid="order-quantity" type="number" inputMode="numeric" min="1" max={item?.stock} step="1" required value={quantity} disabled={locked || !item} aria-invalid={shownOrderIssue?.field === "quantity" || undefined} aria-describedby="order-validation quantity-help" onChange={(event) => changeQuantity(event.target.value)} />
                <button type="button" aria-label="Увеличить количество" disabled={locked || !item || !units || units >= item.stock} onClick={() => units && changeQuantity(String(units + 1))}>+</button>
              </div>
              <p className="hint" id="quantity-help">{saving > 0n ? "Скидка 10% · экономия " + saving + " gp" : units !== null && units >= 3 && item ? "Скидка 10% с округлением вверх." : "От трёх единиц одного товара: скидка 10%."}</p>
              <div className="estimate">
                <span>К оплате <small>предварительно</small></span>
                <div>
                  {saving > 0n && subtotal !== null && <del aria-label="До скидки">{subtotal.toString()} gp</del>}
                  <strong data-testid="order-total">{estimated !== null ? estimated.toString() + " gp" : "—"}</strong>
                </div>
              </div>
              <FieldIssue id="order-validation" issue={shownOrderIssue} />
              <button className="primary" data-testid="order-submit" type="submit" disabled={locked || !!loadError || !!orderIssue}>Подтвердить покупку</button>
            </form>
            <ActionNotice kind="order" {...{ busy, pending, message, messageKind, send }} />
            {receipt && (
              <div className="receipt" role="status">
                <span className="receipt-badge">Оплачено</span>
                <p>{receipt.heroName} · {receipt.itemName} × {receipt.quantity}</p>
                <strong data-testid="receipt-total">{receipt.total_gp} gp</strong>
              </div>
            )}
          </section>

          <section className="section loot">
            <Heading index="04" title="Сдача лута" />
            <form noValidate onSubmit={loot}>
              <label htmlFor="earned">Найденное золото, gp</label>
              <input id="earned" data-testid="loot-amount" type="number" inputMode="numeric" min="1" step="1" required placeholder="Например, 12" value={earned} disabled={locked || !hero}
                aria-invalid={shownLootIssue?.field === "earned" || undefined} aria-describedby="loot-validation loot-target"
                onBlur={() => setEarnedTouched(true)} onChange={(event) => {
                  setEarned(event.target.value);
                  setEarnedTouched(true);
                  clearMessage("loot");
                }} />
              <p id="loot-target" className="hint">{hero ? "Зачислится на счёт: " + hero.name : "Выберите героя, чтобы пополнить кошелёк."}</p>
              <FieldIssue id="loot-validation" issue={shownLootIssue} />
              <button data-testid="loot-submit" className="secondary" type="submit" disabled={locked || !!loadError || !!lootIssue}>Пополнить кошелёк</button>
            </form>
            <ActionNotice kind="loot" {...{ busy, pending, message, messageKind, send }} />
            {lootResult && <p className="loot-result" role="status">{lootResult.heroName}: начислено {lootResult.gold_earned} gp.</p>}
          </section>
        </div>

      </main>

      <footer><span aria-hidden="true">✦</span> «У Одноглазого Бехолдера» · Книга трактирщика</footer>
    </div>
  );
}
