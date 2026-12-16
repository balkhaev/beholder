import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { describeTavernError, type TavernErrorInfo } from "./tavern-errors";
import {
  firstPurchasableItem, getList, idempotencyKey, integer, lootPrecheck, orderPrecheck, purchaseTotal,
  type ActivityEntry, type Hero, type Item, type Lists, type LootReceipt,
  type Operation, type OrderReceipt,
} from "./tavern-model";
import { GlobalNotice, OperationNotice } from "./components/tavern/feedback";
import { HeroPicker } from "./components/tavern/hero-picker";
import { Inventory } from "./components/tavern/inventory";
import { LootForm } from "./components/tavern/loot-form";
import { PurchaseForm } from "./components/tavern/purchase-form";
import { TavernHeader } from "./components/tavern/tavern-header";
import type { InnkeeperCue } from "./components/tavern/innkeeper-portrait";
import { TracePanel } from "./components/tavern/trace-panel";
import { createTraceLinks, tracedFetch, type TraceContext } from "./tavern-trace";

import { ActivityLog } from "./components/tavern/activity-log";
import { SuccessToast, type Toast } from "./components/tavern/success-toast";
import { DemoReset } from "./components/tavern/demo-reset";
import { useDemoReset } from "./use-demo-reset";

type OperationKind = Operation["kind"];
type LoadSource = "initial" | "stock" | "global" | OperationKind;
type OperationMessages = Record<OperationKind, TavernErrorInfo | null>;
const noMessages: OperationMessages = { order: null, loot: null };

function restoreLostFocus(previous: Element | null, target: string) {
  if (!(previous instanceof HTMLButtonElement) && !(previous instanceof HTMLInputElement)) return;
  requestAnimationFrame(() => {
    if (document.activeElement === document.body && (!previous.isConnected || previous.disabled)) {
      document.getElementById(target)?.focus({ preventScroll: true });
    }
  });
}

export function App() {
  const [heroes, setHeroes] = useState<Hero[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [heroId, setHeroId] = useState("");
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [earned, setEarned] = useState("");
  const [lootSubmitAttempted, setLootSubmitAttempted] = useState(false);
  const [loadSource, setLoadSource] = useState<LoadSource | null>("initial");
  const [activeOperation, setActiveOperation] = useState<{ kind: OperationKind; attempt: "submit" | "retry" } | null>(null);
  const reading = useRef(false);
  const loading = loadSource !== null;
  const busy = activeOperation !== null;
  const [loadError, setLoadError] = useState<TavernErrorInfo | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [messages, setMessages] = useState<OperationMessages>(noMessages);
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [innkeeperCue, setInnkeeperCue] = useState<InnkeeperCue | null>(null);
  const seenReceipts = useRef(new Set<string>());
  const defaultSelection = useRef<"initial" | "reset" | null>("initial");
  const resetRecovery = useRef<HTMLDivElement>(null);
  const dismissToast = useCallback((key: string) => setToast(current => current?.key === key ? null : current), []);
  const [pending, setPending] = useState<Operation | null>(null);
  const inFlight = useRef(false);
  const reset = useDemoReset(resetConfirmed);

  const hero = heroes.find((row) => String(row.id) === heroId);
  const item = items.find((row) => String(row.id) === itemId);
  const units = integer(quantity);
  const amount = integer(earned);
  const estimated = item && units ? purchaseTotal(item.price_gp, units) : null;
  const operationLocked = busy || !!pending || loading;
  const locked = operationLocked || reset.running || reset.pending;
  const orderIssue = orderPrecheck({ hero, item, units, estimated });
  const lootIssue = lootPrecheck({ hero, amount });
  const shownOrderIssue = !loadError && !messages.order && item ? orderIssue : null;
  const shownLootIssue = !loadError && !messages.loot && (lootSubmitAttempted || earned.trim() !== "") ? lootIssue : null;
  const subtotal = item && units ? BigInt(item.price_gp) * BigInt(units) : null;
  const saving = subtotal !== null && estimated !== null ? subtotal - estimated : 0n;

  async function refresh(scope: "all" | keyof Lists = "all", context?: TraceContext) {
    const [nextHeroes, nextItems] = await Promise.allSettled([
      scope === "menu" ? undefined : getList("adventurers", context),
      scope === "adventurers" ? undefined : getList("menu", context),
    ] as const);
    // Keep the current counter together until both requested reads settle.
    const heroRows = nextHeroes.status === "fulfilled" ? nextHeroes.value : undefined;
    const menuRows = nextItems.status === "fulfilled" ? nextItems.value : undefined;
    const selection = defaultSelection.current;
    if (selection && heroRows && menuRows) {
      const guest = (selection === "initial" ? heroRows.find(row => String(row.id) === heroId) : undefined) ?? heroRows[0];
      const first = firstPurchasableItem(guest, menuRows);
      defaultSelection.current = null;
      setHeroes(heroRows);
      setHeroId(guest ? String(guest.id) : "");
      setItems(menuRows);
      setItemId(first ? String(first.id) : "");
      setQuantity("1");
      return;
    }
    if (heroRows) {
      setHeroes(heroRows);
      setHeroId(selected => heroRows.some(row => String(row.id) === selected) ? selected : heroRows[0] ? String(heroRows[0].id) : "");
    }
    if (menuRows) {
      setItems(menuRows);
      setItemId(selected => menuRows.some(row => String(row.id) === selected) ? selected : "");
    }
    if (nextHeroes.status === "rejected" || nextItems.status === "rejected") throw new Error("refresh failed");
  }

  async function resetConfirmed(key: string) {
    reactInnkeeper("reset");
    seenReceipts.current.clear();
    setEntries([]);
    setMessages(noMessages);
    setLoadError(null);
    setNeedsRefresh(false);
    defaultSelection.current = "reset";
    setEarned("");
    setLootSubmitAttempted(false);
    setToast({ key: "reset-" + key, title: "Демо сброшено", message: "Балансы и остатки возвращены к исходным." });
    try {
      await refresh("all", { cause: "reset" });
    } catch {
      setLoadError({
        title: "Демо сброшено",
        message: "Сброс подтверждён, но балансы и остатки не загрузились.",
        action: { id: "refresh", label: "Обновить список" },
      });
    }
  }

  async function load(source: LoadSource = "initial") {
    if (reading.current || inFlight.current || pending || reset.running || reset.pending) return;
    const previousFocus = document.activeElement;
    reading.current = true;
    setLoadSource(source);
    try {
      await refresh();
      setNeedsRefresh(false);
      setMessages(noMessages);
      setLoadError(null);
    } catch {
      setLoadError(describeTavernError("load_failed"));
    } finally {
      reading.current = false;
      setLoadSource(null);
      if (source !== "initial") restoreLostFocus(previousFocus, source === "order" ? "checkout-heading" : source === "loot" ? "loot-heading" : "stock-heading");
    }
  }

  useEffect(() => { void load(); }, []);

  function reactInnkeeper(kind: InnkeeperCue["kind"]) {
    setInnkeeperCue({ kind, at: performance.now() });
  }

  function record(entry: ActivityEntry) {
    const key = entry.kind + "-" + entry.id;
    if (seenReceipts.current.has(key)) return;
    seenReceipts.current.add(key);
    reactInnkeeper(entry.kind === "order" ? "paid" : "loot");
    setEntries(list => [entry, ...list].slice(0, 24));
    setToast(entry.kind === "order"
      ? { key, title: "Оплачено", message: entry.heroName + " · списано " + entry.amount + " gp", showJournal: true }
      : { key, title: "Золото зачислено", message: entry.heroName + ": начислено " + entry.amount + " gp.", showJournal: true });
  }

  function setOperationMessage(kind: OperationKind, info: TavernErrorInfo | null) {
    setMessages(current => current[kind] === info ? current : { ...current, [kind]: info });
  }

  async function send(operation: Operation, attempt: "submit" | "retry" = "submit") {
    if (inFlight.current || reading.current || reset.running || reset.pending) return;
    const previousFocus = document.activeElement;
    inFlight.current = true;
    setActiveOperation({ kind: operation.kind, attempt });
    try {
      const response = await tracedFetch(operation.kind, operation.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(operation.payload),
        signal: AbortSignal.timeout(15000),
      }, { links: operation.traceLinks });
      const result = await response.json();
      if (response.status >= 500) throw new Error("unknown outcome");
      if (!response.ok) {
        const code = typeof result.error === "string" ? result.error : result.error?.code;
        const context = { flow: operation.kind, httpStatus: response.status };
        let info = describeTavernError(code, context);
        if (info.refresh) {
          try {
            await refresh(info.refresh, { cause: operation.kind, links: operation.traceLinks });
            if (code === "out_of_stock") info = describeTavernError(code, { ...context, refreshed: "updated" });
          } catch {
            setNeedsRefresh(true);
            info = code === "out_of_stock"
              ? describeTavernError(code, { ...context, refreshed: "failed" })
              : { ...info, help: "Не удалось обновить данные. Обновите список перед следующим действием.", action: { id: "refresh", label: "Обновить список" } };
          }
        }
        setOperationMessage(operation.kind, info);
        reactInnkeeper("error");
      } else {
        if (operation.kind === "order") {
          const orderReceipt = result as OrderReceipt;
          if (orderReceipt.status !== "paid" || !Number.isSafeInteger(orderReceipt.id) ||
            !Number.isSafeInteger(orderReceipt.total_gp) || orderReceipt.total_gp < 0 ||
            !Number.isSafeInteger(orderReceipt.quantity) || orderReceipt.quantity < 1) throw new Error("invalid receipt");
          record({ kind: "order", id: orderReceipt.id, heroName: operation.heroName, itemName: operation.itemName,
            recordedAt: Date.now(), amount: orderReceipt.total_gp, quantity: orderReceipt.quantity, traceLinks: operation.traceLinks });
        } else {
          const lootReceipt = result as LootReceipt;
          if (!Number.isSafeInteger(lootReceipt.id) || !Number.isSafeInteger(lootReceipt.gold_earned) ||
            lootReceipt.gold_earned < 1 || !Number.isSafeInteger(lootReceipt.gold_pieces)) throw new Error("invalid receipt");
          record({ kind: "loot", id: lootReceipt.id, heroName: operation.heroName, recordedAt: Date.now(), amount: lootReceipt.gold_earned, balanceAfter: lootReceipt.gold_pieces, traceLinks: operation.traceLinks });
          setEarned("");
          setLootSubmitAttempted(false);
          // Use the server's value immediately, even if the following GET fails.
          setHeroes((list) => list.map((row) => row.id === lootReceipt.adventurer_id ? { ...row, gold_pieces: lootReceipt.gold_pieces } : row));
        }
        try {
          await refresh(operation.kind === "order" ? "all" : "adventurers", { cause: operation.kind, links: operation.traceLinks });
        } catch {
          setLoadError(describeTavernError("refresh_after_success_failed"));
        }
        setOperationMessage(operation.kind, null);
      }
      setPending(null);
    } catch {
      setPending(operation);
      setOperationMessage(operation.kind, describeTavernError("unknown_outcome", { flow: operation.kind }));
      reactInnkeeper("error");
    } finally {
      inFlight.current = false;
      setActiveOperation(null);
      restoreLostFocus(previousFocus, operation.kind === "order" ? "checkout-heading" : "loot-heading");
    }
  }

  function order(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current || loadError || needsRefresh) return;
    if (orderIssue || !hero || !item || !units) return;
    void send({
      kind: "order",
      path: "/api/v1/orders",
      heroName: hero.name,
      traceLinks: createTraceLinks(),
      itemName: item.name,
      payload: { idempotency_key: idempotencyKey(), adventurer_id: hero.id, item_id: item.id, quantity: units },
    });
  }

  function loot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || inFlight.current || loadError || needsRefresh) return;
    if (lootIssue || !hero || !amount) {
      setLootSubmitAttempted(true);
      return;
    }
    void send({
      kind: "loot",
      path: "/api/v1/adventurers/" + encodeURIComponent(hero.id) + "/loot",
      heroName: hero.name,
      traceLinks: createTraceLinks(),
      payload: { idempotency_key: idempotencyKey(), gold_earned: amount },
    });
  }

  function clearMessage(kind: OperationKind) {
    if (!needsRefresh) setOperationMessage(kind, null);
  }

  function changeHero(id: string) {
    if (id && id !== heroId) reactInnkeeper("guest");
    if (defaultSelection.current === "reset") defaultSelection.current = "initial";
    setHeroId(id);
    if (!needsRefresh) setMessages(noMessages);
  }

  function changeQuantity(value: string) {
    if (value !== quantity && integer(value)) reactInnkeeper("measure");
    setQuantity(value);
    clearMessage("order");
  }

  function changeLoot(value: string) {
    setEarned(value);
    setLootSubmitAttempted(false);
    clearMessage("loot");
  }

  function selectItem(id: number) {
    defaultSelection.current = null;
    if (itemId !== String(id)) {
      setQuantity("1");
      clearMessage("order");
    }
    setItemId(String(id));
    const selected = items.find(row => row.id === id);
    reactInnkeeper(selected?.category === "scroll" && hero && hero.character_class !== "wizard" ? "error" : "selected");
    if (window.matchMedia("(max-width: 760px)").matches) {
      requestAnimationFrame(() => {
        const heading = document.getElementById("checkout-heading");
        heading?.focus({ preventScroll: true });
        const primary = document.getElementById("checkout-primary");
        const bounds = primary?.getBoundingClientRect();
        const dock = document.querySelector(".trace-sidebar:not([hidden])")?.getBoundingClientRect();
        const visibleBottom = dock && dock.top > 0 ? Math.min(window.innerHeight, dock.top) : window.innerHeight;
        if (primary && bounds && (bounds.bottom > visibleBottom - 12 || bounds.top < 12)) {
          primary.scrollIntoView({
            block: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
          });
        }
      });
    }
  }

  const formsDisabled = locked || !!loadError || needsRefresh;

  function operationNotice(kind: OperationKind) {
    const retry = pending?.kind === kind ? pending : undefined;
    const busyAction = activeOperation?.kind === kind && activeOperation.attempt === "retry" ? "retry"
      : loadSource === kind ? "refresh" : undefined;
    return <OperationNotice kind={kind} info={messages[kind]} busyAction={busyAction}
      disabled={retry ? busy || loading || reset.running || reset.pending : locked}
      onRetry={retry ? () => { void send(retry, "retry"); } : undefined}
      onRefresh={() => { void load(kind); }} />;
  }

  const announcement = activeOperation?.attempt === "retry" ? "Повторяем запрос."
    : activeOperation?.kind === "loot" ? "Зачисляем золото."
    : activeOperation?.kind === "order" ? "Оплачиваем покупку."
    : reset.running ? "Сбрасываем демо."
    : loading && loadSource !== "initial" ? "Обновляем склад и баланс." : "";

  return (
    <div className="page">
      <TavernHeader innkeeperCue={innkeeperCue} actions={<>
        <div className="masthead-reset-slot">
          <DemoReset reset={reset} disabled={operationLocked || !!loadError || needsRefresh} recoveryTarget={resetRecovery} />
        </div>
        <TracePanel />
      </>} />
      <div ref={resetRecovery} className="demo-reset-recovery" data-testid="demo-reset-recovery" tabIndex={-1} />
      <p className="visually-hidden" role="status" aria-atomic="true">{announcement}</p>
      <main className="counter">
        {loadError && <GlobalNotice info={loadError} disabled={locked} busyAction={loadSource === "global" ? "refresh" : undefined} onRefresh={() => { void load("global"); }} />}
        <HeroPicker hero={hero} heroes={heroes} heroId={heroId} loading={loading} locked={locked} onChange={changeHero} />
        <Inventory items={items} itemId={itemId} loading={loadSource === "initial"} refreshing={loadSource === "stock"} locked={locked}
          unavailable={!!loadError} onSelect={selectItem} onRefresh={() => { void load("stock"); }} />
        <PurchaseForm hero={hero} item={item} quantity={quantity} units={units}
            estimated={estimated} subtotal={subtotal} saving={saving} issue={shownOrderIssue}
            locked={locked} disabled={formsDisabled || !!orderIssue} busy={activeOperation?.kind === "order" && activeOperation.attempt === "submit"}
            notice={operationNotice("order")}
            onQuantityChange={changeQuantity} onSubmit={order} />
        <LootForm hero={hero} earned={earned} issue={shownLootIssue} locked={locked}
            disabled={formsDisabled || !!lootIssue} busy={activeOperation?.kind === "loot" && activeOperation.attempt === "submit"} notice={operationNotice("loot")}
            onAmountChange={changeLoot} onSubmit={loot} />
        <ActivityLog entries={entries} />
      </main>
      <SuccessToast toast={toast} onDismiss={dismissToast} />
      <footer><span aria-hidden="true">✦</span> «У Одноглазого Бехолдера» · Книга трактирщика</footer>
    </div>
  );
}
