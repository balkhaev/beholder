import { createHash } from "node:crypto";
import type { Database } from "@beholder/db";
import { adventurers, idempotencyRecords, items, loot, orders, type ReceiptBody } from "@beholder/db/schema/index";
import { eq } from "drizzle-orm";
import { MAX_SAFE_INTEGER, type LootInput, type OrderInput } from "./inputs";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ReceiptStatus = 200 | 201 | 400 | 403 | 404 | 409;
export type Outcome = { status: ReceiptStatus; body: ReceiptBody };
type Write = OrderInput | LootInput;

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
  // canonical SHA-256 used by the prior Python service.
  return createHash("sha256").update(JSON.stringify([operationPath, payload]), "utf8").digest("hex");
}

export async function idempotent(
  db: Database,
  operationPath: string,
  input: Write,
  execute: (tx: Transaction) => Promise<Outcome>,
): Promise<Outcome> {
  const key = input.idempotency_key;
  const digest = fingerprint(operationPath, input);
  return db.transaction(async (tx) => {
    const [claimed] = await tx.insert(idempotencyRecords).values({ key, fingerprint: digest })
      .onConflictDoNothing({ target: idempotencyRecords.key }).returning({ key: idempotencyRecords.key });

    if (!claimed) {
      // A conflicting insert waits for the winner's transaction. READ
      // COMMITTED's separate SELECT sees its complete committed outcome.
      const [existing] = await tx.select().from(idempotencyRecords).where(eq(idempotencyRecords.key, key));
      if (!existing) throw new Error("Conflicting idempotency record is missing");
      if (existing.fingerprint !== digest) {
        return failed(409, "idempotency_key_reused", "This key already belongs to a different request.");
      }
      if (existing.statusCode === null || !receiptStatus(existing.statusCode)
        || !existing.responseBody || typeof existing.responseBody !== "object"
        || Array.isArray(existing.responseBody)) {
        throw new Error("Committed idempotency record has no complete receipt");
      }
      return { status: existing.statusCode, body: existing.responseBody };
    }

    const outcome = await execute(tx);
    await tx.update(idempotencyRecords).set({
      statusCode: outcome.status,
      responseBody: outcome.body,
    }).where(eq(idempotencyRecords.key, key));
    return outcome;
  }, { isolationLevel: "read committed" });
}

export function orderTotal(unitPrice: bigint, quantity: bigint): bigint {
  const subtotal = unitPrice * quantity;
  return quantity >= 3n ? (subtotal * 9n + 9n) / 10n : subtotal;
}

export async function purchase(tx: Transaction, input: OrderInput): Promise<Outcome> {
  // Lock order is item -> adventurer for orders; loot only locks adventurer.
  // This remains safe while an old instance and a new instance overlap.
  const [item] = await tx.select().from(items).where(eq(items.id, input.item_id)).for("update");
  const quantity = BigInt(input.quantity);
  if (!item) return failed(404, "item_not_found", "This item does not exist.");
  if (item.stock < quantity) return failed(409, "out_of_stock", "There is not enough stock to fill this order.");

  const [hero] = await tx.select().from(adventurers).where(eq(adventurers.id, input.adventurer_id)).for("update");
  if (!hero) return failed(404, "adventurer_not_found", "This adventurer does not exist.");
  if (item.category === "scroll" && hero.characterClass !== "wizard") {
    return failed(403, "cannot_read_magic", "Only wizards may buy scrolls.");
  }
  const total = orderTotal(item.priceGp, quantity);
  if (hero.goldPieces < total) return failed(400, "not_enough_gold", "This adventurer does not have enough gold.");
  // Check before making changes; no rounding when projecting bigint to JSON.
  const totalGp = asSafeNumber(total);
  await tx.update(items).set({ stock: item.stock - quantity }).where(eq(items.id, item.id));
  await tx.update(adventurers).set({ goldPieces: hero.goldPieces - total }).where(eq(adventurers.id, hero.id));
  const [row] = await tx.insert(orders).values({
    adventurerId: hero.id, itemId: item.id, quantity, totalGp: total, status: "paid",
  }).returning({ id: orders.id });
  if (!row) throw new Error("Order receipt missing");
  return { status: 201, body: {
    id: row.id, status: "paid", adventurer_id: hero.id, item_id: item.id, quantity: input.quantity, total_gp: totalGp,
  } };
}

export async function depositLoot(tx: Transaction, heroId: number, input: LootInput): Promise<Outcome> {
  const [hero] = await tx.select().from(adventurers).where(eq(adventurers.id, heroId)).for("update");
  if (!hero) return failed(404, "adventurer_not_found", "This adventurer does not exist.");
  const amount = BigInt(input.gold_earned);
  const balance = hero.goldPieces + amount;
  if (balance > BigInt(MAX_SAFE_INTEGER)) {
    return failed(400, "balance_limit_exceeded", "This deposit would exceed the maximum gold balance.");
  }
  await tx.update(adventurers).set({ goldPieces: balance }).where(eq(adventurers.id, hero.id));
  const [row] = await tx.insert(loot).values({ adventurerId: hero.id, goldEarned: amount }).returning({ id: loot.id });
  if (!row) throw new Error("Loot receipt missing");
  return { status: 200, body: {
    id: row.id, adventurer_id: hero.id, gold_earned: input.gold_earned, gold_pieces: asSafeNumber(balance),
  } };
}
