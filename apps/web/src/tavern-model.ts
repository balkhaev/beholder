import { tracedFetch, type TraceContext, type TraceLinks } from "./tavern-trace";
import { describeTavernError, type TavernErrorInfo } from "./tavern-errors";

type CharacterClass = "fighter" | "wizard" | "rogue";
export type Category = "potion" | "scroll" | "gear";
export type Hero = { id: number; name: string; character_class: CharacterClass; gold_pieces: number; is_cursed: boolean };
export type Item = { id: number; name: string; category: Category; price_gp: number; stock: number };
export type Lists = { adventurers: Hero[]; menu: Item[] };
export type OrderReceipt = { id: number; status: "paid"; adventurer_id: number; item_id: number; quantity: number; total_gp: number };
export type LootReceipt = { id: number; adventurer_id: number; gold_earned: number; gold_pieces: number };
type RequestPayload = Record<string, string | number>;
export type Operation = { path: string; heroName: string; payload: RequestPayload; traceLinks: TraceLinks } & (
  | { kind: "order"; itemName: string }
  | { kind: "loot" }
);
export type Issue = Pick<TavernErrorInfo, "title" | "message" | "help" | "field" | "action">;
export type ActivityEntry = { id: number; recordedAt: number; heroName: string; amount: number; traceLinks: TraceLinks } & (
  | { kind: "order"; itemName: string; quantity: number }
  | { kind: "loot"; balanceAfter: number }
);

export const classes = { fighter: "Воин", wizard: "Маг", rogue: "Плут" };
export const categories = { potion: "Зелье", scroll: "Свиток", gear: "Снаряжение" };
export const classMarks = { fighter: "♜", wizard: "✦", rogue: "◆" };
const maxAmount = BigInt(Number.MAX_SAFE_INTEGER);
export function integer(input: string) {
  if (!/^\d+$/.test(input)) return null;
  const number = Number(input);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}


export function idempotencyKey() {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  // Compose's isolated HTTP test network is not a secure context in Chromium.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function purchaseTotal(price: number, quantity: number) {
  const full = BigInt(price) * BigInt(quantity);
  return quantity >= 3 ? (full * 9n + 9n) / 10n : full;
}

export async function getList<K extends keyof Lists>(path: K, context?: TraceContext): Promise<Lists[K]> {
  const response = await tracedFetch(path, '/api/v1/' + path, { cache: 'no-store', signal: AbortSignal.timeout(10000) }, context);
  if (!response.ok) throw new Error('Не удалось получить данные.');
  const result = await response.json();
  if (!Array.isArray(result)) throw new Error('Неверный формат данных.');
  return result;
}

export function orderPrecheck({ hero, item, units, estimated }: { hero?: Hero; item?: Item; units: number | null; estimated: bigint | null }): Issue | null {
  if (!hero) return { title: "Нужен покупатель", message: "Выберите героя." };
  if (!item) return { title: "Нужен товар", message: "Выберите товар на складе." };
  if (item.category === "potion" && hero.is_cursed) return describeTavernError("cursed_no_potions");
  if (!units) return { title: "Проверьте количество", field: "quantity", message: "Введите целое количество от 1." };
  if (units > item.stock) return {
    title: "Мало товара",
    field: "quantity",
    message: "На складе только " + item.stock + " шт. Уменьшите количество.",
  };
  if (item.category === "scroll" && hero.character_class !== "wizard") {
    return { ...describeTavernError("cannot_read_magic"), help: undefined, action: { id: "hero", label: "Выбрать мага" } };
  }
  if (estimated !== null && estimated > BigInt(hero.gold_pieces)) {
    return {
      ...describeTavernError("not_enough_gold"),
      help: "Не хватает " + (estimated - BigInt(hero.gold_pieces)) + " gp. Можно уменьшить количество.",
      action: { id: "earned", label: "Перейти к сдаче лута" },
    };
  }
  return null;
}

export function firstPurchasableItem(hero: Hero | undefined, items: readonly Item[]) {
  if (!hero) return undefined;
  return items.find(item => !orderPrecheck({ hero, item, units: 1, estimated: purchaseTotal(item.price_gp, 1) }));
}

export function lootPrecheck({ hero, amount }: { hero?: Hero; amount: number | null }): Issue | null {
  if (!hero) return { title: "Нужен покупатель", message: "Выберите героя." };
  if (!amount) return { title: "Проверьте сумму", field: "earned", message: "Введите положительное целое число монет." };
  if (BigInt(hero.gold_pieces) + BigInt(amount) > maxAmount) {
    return { ...describeTavernError("balance_limit_exceeded"), field: "earned", help: "Введите меньшую сумму." };
  }
  return null;
}
