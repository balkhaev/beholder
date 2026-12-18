import { createHash } from "node:crypto";
import type { Database } from "@beholder/db";
import { DEMO_ADVENTURERS, DEMO_ITEMS } from "@beholder/db/demo";
import { adventurers, idempotencyRecords, items, loot, orders, type ReceiptBody } from "@beholder/db/schema/index";
import { asc, eq, ne, sql } from "drizzle-orm";
import { MAX_SAFE_INTEGER, type DemoResetInput, type LootInput, type OrderInput } from "./inputs";

import type { LedgerObserver, PgStepObserver } from "./tracing";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ReceiptStatus = 200 | 201 | 400 | 403 | 404 | 409;
export type Outcome = { status: ReceiptStatus; body: ReceiptBody; replayed?: true };
type Write = OrderInput | LootInput | DemoResetInput;
const through: PgStepObserver = async (_operation, query) => await query();
const noObservation: LedgerObserver = { transaction: async (query) => await query(), step: through };

export const failed = (status: ReceiptStatus, error: string, message: string): Outcome =>
  ({ status, body: { error, message } });

function receiptStatus(status: number): status is ReceiptStatus {
  return [200, 201, 400, 403, 404, 409].includes(status);
}

export function asSafeNumber(value: bigint): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new Error("Stored amount is outside the safe JSON integer range");
  return number;
}

export function fingerprint(operationPath: string, input: Write): string {
  const payload = Object.fromEntries(
    Object.entries(input)
      .filter(([name]) => name !== "idempotency_key")
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
  );
  // ASCII keys, integer payload values, UTF-8 compact JSON: exactly the
  // canonical SHA-256 used by existing idempotency records.
  return createHash("sha256").update(JSON.stringify([operationPath, payload]), "utf8").digest("hex");
}

export async function idempotent(
  db: Database,
  operationPath: string,
  input: Write,
  execute: (tx: Transaction, observe: PgStepObserver) => Promise<Outcome>,
  serializeReset = false,
  trace = noObservation,
): Promise<Outcome> {
  const key = input.idempotency_key;
  const digest = fingerprint(operationPath, input);
  return trace.transaction(() => db.transaction(async (tx) => {
    if (serializeReset) {
      // The first write in old and new order/loot transactions is INSERT
      // here (ROW EXCLUSIVE). Take a self-conflicting lock before reset's
      // own INSERT so resets never upgrade competing table locks.
      await trace.step("pg.receipt.lock", () => tx.execute(sql`LOCK TABLE idempotency_records IN SHARE ROW EXCLUSIVE MODE`));
    }
    const [claimed] = await trace.step("pg.receipt.claim", () => tx.insert(idempotencyRecords)
      .values({ key, fingerprint: digest }).onConflictDoNothing({ target: idempotencyRecords.key })
      .returning({ key: idempotencyRecords.key }));

    if (!claimed) {
      // A conflicting insert waits for the winner's transaction. READ
      // COMMITTED's separate SELECT sees its complete committed outcome.
      const [existing] = await trace.step("pg.receipt.lookup", () => tx.select().from(idempotencyRecords).where(eq(idempotencyRecords.key, key)));
      if (!existing) throw new Error("Conflicting idempotency record is missing");
      if (existing.fingerprint !== digest) {
        return failed(409, "idempotency_key_reused", "This key already belongs to a different request.");
      }
      if (existing.statusCode === null || !receiptStatus(existing.statusCode)
        || !existing.responseBody || typeof existing.responseBody !== "object"
        || Array.isArray(existing.responseBody)) {
        throw new Error("Committed idempotency record has no complete receipt");
      }
      return { status: existing.statusCode, body: existing.responseBody, replayed: true };
    }

    const outcome = await execute(tx, trace.step);
    await trace.step("pg.receipt.store", () => tx.update(idempotencyRecords).set({
      statusCode: outcome.status,
      responseBody: outcome.body,
    }).where(eq(idempotencyRecords.key, key)));
    return outcome;
  }, { isolationLevel: "read committed" }));
}

export function orderTotal(unitPrice: bigint, quantity: bigint): bigint {
  const subtotal = unitPrice * quantity;
  return quantity >= 3n ? (subtotal * 9n + 9n) / 10n : subtotal;
}

export async function purchase(tx: Transaction, input: OrderInput, observe = through): Promise<Outcome> {
  // Lock order is item -> adventurer for orders; loot only locks adventurer.
  // This remains safe while an old instance and a new instance overlap.
  const [item] = await observe("pg.item.lock", () => tx.select().from(items).where(eq(items.id, input.item_id)).for("update"));
  const quantity = BigInt(input.quantity);
  if (!item) return failed(404, "item_not_found", "This item does not exist.");

  const [hero] = await observe("pg.adventurer.lock", () => tx.select().from(adventurers).where(eq(adventurers.id, input.adventurer_id)).for("update"));
  if (item.category === "potion" && hero?.isCursed) {
    return failed(403, "cursed_no_potions", "Cursed adventurers cannot buy potions.");
  }
  if (item.stock < quantity) return failed(409, "out_of_stock", "There is not enough stock to fill this order.");
  if (!hero) return failed(404, "adventurer_not_found", "This adventurer does not exist.");
  if (item.category === "scroll" && hero.characterClass !== "wizard") {
    return failed(403, "cannot_read_magic", "Only wizards may buy scrolls.");
  }
  const total = orderTotal(item.priceGp, quantity);
  if (hero.goldPieces < total) return failed(400, "not_enough_gold", "This adventurer does not have enough gold.");
  // Check before making changes; no rounding when projecting bigint to JSON.
  const totalGp = asSafeNumber(total);
  await observe("pg.item.decrement", () => tx.update(items).set({ stock: item.stock - quantity }).where(eq(items.id, item.id)));
  await observe("pg.adventurer.debit", () => tx.update(adventurers).set({ goldPieces: hero.goldPieces - total }).where(eq(adventurers.id, hero.id)));
  const [row] = await observe("pg.order.insert", () => tx.insert(orders).values({
    adventurerId: hero.id, itemId: item.id, quantity, totalGp: total, status: "paid",
  }).returning({ id: orders.id }));
  if (!row) throw new Error("Order receipt missing");
  return { status: 201, body: {
    id: row.id, status: "paid", adventurer_id: hero.id, item_id: item.id, quantity: input.quantity, total_gp: totalGp,
  } };
}

export async function depositLoot(tx: Transaction, heroId: number, input: LootInput, observe = through): Promise<Outcome> {
  const [hero] = await observe("pg.adventurer.lock", () => tx.select().from(adventurers).where(eq(adventurers.id, heroId)).for("update"));
  if (!hero) return failed(404, "adventurer_not_found", "This adventurer does not exist.");
  const amount = BigInt(input.gold_earned);
  const balance = hero.goldPieces + amount;
  if (balance > BigInt(MAX_SAFE_INTEGER)) {
    return failed(400, "balance_limit_exceeded", "This deposit would exceed the maximum gold balance.");
  }
  await observe("pg.adventurer.credit", () => tx.update(adventurers).set({ goldPieces: balance }).where(eq(adventurers.id, hero.id)));
  const [row] = await observe("pg.loot.insert", () => tx.insert(loot).values({ adventurerId: hero.id, goldEarned: amount }).returning({ id: loot.id }));
  if (!row) throw new Error("Loot receipt missing");
  return { status: 200, body: {
    id: row.id, adventurer_id: hero.id, gold_earned: input.gold_earned, gold_pieces: asSafeNumber(balance),
  } };
}


export async function resetDemo(tx: Transaction, input: DemoResetInput, observe = through): Promise<Outcome> {
  // All application mutations are already behind the idempotency write lock.
  // Protect fixture validation and deletion from external table writes, too.
  await observe("pg.reset.lock", () => tx.execute(sql`LOCK TABLE items, adventurers, orders, loot IN SHARE ROW EXCLUSIVE MODE`));
  const heroes = await observe("pg.reset.adventurers.read", () => tx.select().from(adventurers).orderBy(asc(adventurers.id)));
  const inventory = await observe("pg.reset.items.read", () => tx.select().from(items).orderBy(asc(items.id)));
  const canonicalHeroes = heroes.length === DEMO_ADVENTURERS.length
    && DEMO_ADVENTURERS.every((expected, index) => {
      const row = heroes[index];
      return row?.id === expected.id && row.name === expected.name && row.characterClass === expected.characterClass;
    });
  const canonicalItems = inventory.length === DEMO_ITEMS.length
    && DEMO_ITEMS.every((expected, index) => {
      const row = inventory[index];
      return row?.id === expected.id && row.name === expected.name
        && row.category === expected.category && row.priceGp === expected.priceGp;
    });
  if (!canonicalHeroes || !canonicalItems) {
    return failed(409, "demo_reset_not_pristine", "Demo reset was refused because the ledger contains custom hero or item data.");
  }

  await observe("pg.reset.orders.clear", () => tx.delete(orders));
  await observe("pg.reset.loot.clear", () => tx.delete(loot));
  for (const hero of DEMO_ADVENTURERS) {
    await observe("pg.reset.adventurers.restore", () => tx.update(adventurers)
      .set({ goldPieces: hero.goldPieces, isCursed: hero.isCursed }).where(eq(adventurers.id, hero.id)));
  }
  for (const item of DEMO_ITEMS) {
    await observe("pg.reset.items.restore", () => tx.update(items).set({ stock: item.stock }).where(eq(items.id, item.id)));
  }

  // Old keys must never become reusable. Keep the original fingerprints but
  // replace old outcomes with the same permanent stale response.
  await observe("pg.reset.receipts.stale", () => tx.update(idempotencyRecords).set({
    statusCode: 409,
    responseBody: { error: "stale_idempotency_key", message: "This operation belongs to a previous demo ledger. Refresh before starting a new operation." },
  }).where(ne(idempotencyRecords.key, input.idempotency_key)));
  return { status: 200, body: { status: "reset", adventurers: heroes.length, items: inventory.length } };
}
