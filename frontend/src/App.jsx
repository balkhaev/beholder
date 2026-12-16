import React, { useEffect, useRef, useState } from "react";

const classes = { fighter: "Воин", wizard: "Маг", rogue: "Плут" };
const categories = { potion: "Зелье", scroll: "Свиток", gear: "Снаряжение" };
const errors = {
  out_of_stock: "На складе уже нет нужного количества. Остатки обновлены.",
  cannot_read_magic: "Свитки может покупать только маг.",
  not_enough_gold: "У героя не хватает золота.",
  balance_limit_exceeded: "В кошельке не хватит места для такой суммы.",
  idempotency_key_reused: "Этот ключ уже занят другим запросом. Новая операция получит новый ключ.",
};

function integer(input) {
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

function purchaseTotal(price, quantity) {
  const full = BigInt(price) * BigInt(quantity);
  return quantity >= 3 ? (full * 9n + 9n) / 10n : full;
}

async function getList(path) {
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

function ItemMark({ category }) {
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

function Heading({ index, title, id }) {
  return <h2 id={id} tabIndex={id ? -1 : undefined} className="section-title"><span aria-hidden="true">{index}</span>{title}</h2>;
}

function ActionNotice({ kind, busy, pending, message, messageKind, send }) {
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
  const [heroes, setHeroes] = useState([]);
  const [items, setItems] = useState([]);
  const [heroId, setHeroId] = useState("");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [earned, setEarned] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [lootResult, setLootResult] = useState(null);
  const [pending, setPending] = useState(null);
  const inFlight = useRef(false);

  const hero = heroes.find((row) => String(row.id) === heroId);
  const item = items.find((row) => String(row.id) === itemId);
  const units = integer(quantity);
  const amount = integer(earned);
  const estimated = item && units ? purchaseTotal(item.price_gp, units) : null;
  const locked = busy || !!pending || loading;

  async function refresh(scope = "all") {
    const listNames = scope === "all" ? ["adventurers", "menu"] : [scope];
    const results = await Promise.allSettled(listNames.map((name) => getList(name).then((list) => {
      if (name === "adventurers") {
        setHeroes(list);
        setHeroId((selected) => list.some((row) => String(row.id) === selected) ? selected : list[0] ? String(list[0].id) : "");
      } else {
        setItems(list);
        setItemId((selected) => list.some((row) => String(row.id) === selected) ? selected : "");
      }
    })));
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

  async function send(operation) {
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
        }
        setMessage(errorMessage);
      } else {
        if (operation.kind === "order") {
          setReceipt({ ...result, itemName: operation.itemName, heroName: operation.heroName });
        } else {
          setLootResult({ ...result, heroName: operation.heroName });
          setEarned("");
          // Use the server's value immediately, even if the following GET fails.
          setHeroes((list) => list.map((row) => row.id === result.adventurer_id ? { ...row, gold_pieces: result.gold_pieces } : row));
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

  function order(event) {
    event.preventDefault();
    if (locked || inFlight.current || loadError) return;
    if (!hero || !item || !units) {
      setMessageKind("order");
      setMessage("Выберите героя и товар и укажите целое количество от 1.");
      return;
    }
    setReceipt(null);
    void send({
      kind: "order",
      path: "/api/v1/orders",
      heroName: hero.name,
      itemName: item.name,
      payload: { idempotency_key: idempotencyKey(), adventurer_id: hero.id, item_id: item.id, quantity: units },
    });
  }

  function loot(event) {
    event.preventDefault();
    if (locked || inFlight.current || loadError) return;
    if (!hero || !amount) {
      setMessageKind("loot");
      setMessage("Выберите героя и введите положительное целое число монет.");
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

  function selectItem(id) {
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
          <p>Лавка приключенцев: товары, покупки и сдача лута.</p>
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
                <select id="hero" data-testid="hero-select" value={heroId} disabled={locked || heroes.length === 0} onChange={(event) => setHeroId(event.target.value)}>
                  {!heroes.length && <option value="">{loading ? "Загрузка…" : "Нет героев"}</option>}
                  {heroes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              </div>
              {hero && (
                <div className="hero-details" aria-live="polite">
                  <div className="hero-class"><span>Класс</span><strong>{classes[hero.character_class] || hero.character_class}</strong></div>
                  <div className="balance"><span>Баланс</span><strong data-testid="hero-balance">{hero.gold_pieces} gp</strong></div>
                </div>
              )}
            </div>
          </section>

          <section className="section menu">
            <Heading index="02" title="Товары на складе" />
            {loading ? <p role="status">Загружаем меню…</p> : items.length === 0 ? <p>{loadError ? 'Меню недоступно.' : 'Склад пуст.'}</p> : (
              <ul className="inventory">
                {items.map((row) => (
                  <li key={row.id}>
                    <button className="item" type="button" data-testid={"item-" + row.id} aria-pressed={itemId === String(row.id)} aria-controls="checkout" disabled={locked} onClick={() => selectItem(row.id)}>
                      <span className={"item-icon " + row.category}><ItemMark category={row.category} /></span>
                      <span className="item-title"><strong>{row.name}</strong><small>{categories[row.category] || row.category}</small></span>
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
            <form onSubmit={order}>
              <p className={"selection" + (item ? " has-item" : "")}>{item ? item.name : "Выберите товар на складе."}</p>
              <label htmlFor="quantity">Количество</label>
              <input id="quantity" data-testid="order-quantity" type="number" min="1" step="1" required value={quantity} disabled={locked} onChange={(event) => setQuantity(event.target.value)} />
              <p className="hint">{units >= 3 && item ? "Применена скидка 10%." : "От трёх единиц одного товара: скидка 10%."}</p>
              <div className="estimate"><span>Предварительно</span><strong data-testid="order-total">{estimated !== null ? estimated.toString() + " gp" : "—"}</strong></div>
              <button className="primary" data-testid="order-submit" type="submit" disabled={locked || !!loadError || !item || !hero || !units}>Подтвердить покупку</button>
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
            <form onSubmit={loot}>
              <label htmlFor="earned">Найденное золото, gp</label>
              <input id="earned" data-testid="loot-amount" type="number" min="1" step="1" required placeholder="Например, 12" value={earned} disabled={locked} onChange={(event) => setEarned(event.target.value)} />
              <button data-testid="loot-submit" className="secondary" type="submit" disabled={locked || !!loadError || !hero || !amount}>Пополнить кошелёк</button>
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
