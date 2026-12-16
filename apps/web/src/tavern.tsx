import { useEffect, useRef, useState, type FormEvent } from "react";
import { describeTavernError, type TavernErrorInfo } from "./tavern-errors";
import {
  getList, idempotencyKey, integer, lootPrecheck, orderPrecheck, purchaseTotal,
  type Hero, type Item, type Lists, type LootReceipt, type LootResult,
  type Operation, type OrderReceipt, type PurchaseResult,
} from "./tavern-model";
import { GlobalNotice, OperationNotice } from "./components/tavern/feedback";
import { HeroPicker } from "./components/tavern/hero-picker";
import { Inventory } from "./components/tavern/inventory";
import { LootForm } from "./components/tavern/loot-form";
import { PurchaseForm } from "./components/tavern/purchase-form";
import { TavernHeader } from "./components/tavern/tavern-header";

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
  const [loadError, setLoadError] = useState<TavernErrorInfo | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [message, setMessage] = useState<TavernErrorInfo | null>(null);
  const [messageKind, setMessageKind] = useState<Operation["kind"] | null>(null);
  const [receipt, setReceipt] = useState<PurchaseResult | null>(null);
  const [lootResult, setLootResult] = useState<LootResult | null>(null);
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
  const orderServerMessage = messageKind === "order" ? message : null;
  const lootServerMessage = messageKind === "loot" ? message : null;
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
    setLoadError(null);
    try {
      await refresh();
      setNeedsRefresh(false);
      setMessage(null);
    } catch {
      setLoadError(describeTavernError("load_failed"));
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
    setMessage(null);
    setLoadError(null);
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
        const context = { flow: operation.kind, httpStatus: response.status };
        let info = describeTavernError(code, context);
        if (info.refresh) {
          try {
            await refresh(info.refresh);
            if (code === "out_of_stock") info = describeTavernError(code, { ...context, refreshed: "updated" });
          } catch {
            setNeedsRefresh(true);
            info = code === "out_of_stock"
              ? describeTavernError(code, { ...context, refreshed: "failed" })
              : { ...info, help: "Не удалось обновить данные. Обновите список перед следующим действием.", action: { id: "refresh", label: "Обновить список" } };
          }
        }
        setMessage(info);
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
          setLoadError(describeTavernError("refresh_after_success_failed"));
        }
      }
    } catch {
      setPending(operation);
      setMessage(describeTavernError("unknown_outcome", { flow: operation.kind }));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function order(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current || loadError || needsRefresh) return;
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
    if (locked || inFlight.current || loadError || needsRefresh) return;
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
    if (!needsRefresh && messageKind === kind) setMessage(null);
  }

  function changeHero(id: string) {
    setHeroId(id);
    if (!needsRefresh) setMessage(null);
  }

  function changeQuantity(value: string) {
    setQuantity(value);
    clearMessage("order");
  }

  function changeLoot(value: string) {
    setEarned(value);
    setEarnedTouched(true);
    clearMessage("loot");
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

  const formsDisabled = locked || !!loadError || needsRefresh;

  function operationNotice(kind: Operation["kind"], info: TavernErrorInfo | null) {
    return <OperationNotice kind={kind} info={info} busy={busy && messageKind === kind}
      onRetry={pending?.kind === kind ? () => { void send(pending); } : undefined}
      onRefresh={!locked && !loadError ? load : undefined} />;
  }

  return (
    <div className="page">
      <TavernHeader />
      <main className="counter">
        {loadError && <GlobalNotice info={loadError} onRefresh={!locked ? load : undefined} />}
        <div className="main-column">
          <HeroPicker hero={hero} heroes={heroes} heroId={heroId} loading={loading} locked={locked} onChange={changeHero} />
          <Inventory items={items} itemId={itemId} loading={loading} locked={locked}
            unavailable={!!loadError} onSelect={selectItem} onRefresh={load} />
        </div>
        <div className="aside-column">
          <PurchaseForm hero={hero} item={item} quantity={quantity} units={units}
            estimated={estimated} subtotal={subtotal} saving={saving} issue={shownOrderIssue}
            locked={locked} disabled={formsDisabled || !!orderIssue}
            notice={operationNotice("order", orderServerMessage)} receipt={receipt}
            onQuantityChange={changeQuantity} onSubmit={order} />
          <LootForm hero={hero} earned={earned} issue={shownLootIssue} locked={locked}
            disabled={formsDisabled || !!lootIssue} notice={operationNotice("loot", lootServerMessage)}
            lootResult={lootResult} onAmountChange={changeLoot} onTouch={() => setEarnedTouched(true)} onSubmit={loot} />
        </div>
      </main>
      <footer><span aria-hidden="true">✦</span> «У Одноглазого Бехолдера» · Книга трактирщика</footer>
    </div>
  );
}
