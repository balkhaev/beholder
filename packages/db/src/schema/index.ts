import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const adventurers = pgTable("adventurers", {
  id: integer().primaryKey().generatedByDefaultAsIdentity({ startWith: 1000 }),
  name: varchar({ length: 120 }).notNull(),
  characterClass: varchar("character_class", { length: 16, enum: ["fighter", "wizard", "rogue"] }).notNull(),
  goldPieces: bigint("gold_pieces", { mode: "bigint" }).notNull(),
  isCursed: boolean("is_cursed").notNull().default(false),
}, (t) => [
  check("ck_adventurers_balance", sql`${t.goldPieces} >= 0`),
  check("ck_adventurers_class", sql`${t.characterClass} IN ('fighter','wizard','rogue')`),
]);

export const items = pgTable("items", {
  id: integer().primaryKey().generatedByDefaultAsIdentity({ startWith: 1000 }),
  name: varchar({ length: 120 }).notNull(),
  category: varchar({ length: 16, enum: ["potion", "scroll", "gear"] }).notNull(),
  priceGp: bigint("price_gp", { mode: "bigint" }).notNull(),
  stock: bigint({ mode: "bigint" }).notNull(),
}, (t) => [
  check("ck_items_price", sql`${t.priceGp} > 0`),
  check("ck_items_stock", sql`${t.stock} >= 0`),
  check("ck_items_category", sql`${t.category} IN ('potion','scroll','gear')`),
]);

export const orders = pgTable("orders", {
  id: integer().primaryKey().generatedByDefaultAsIdentity(),
  adventurerId: integer("adventurer_id").notNull().references(() => adventurers.id),
  itemId: integer("item_id").notNull().references(() => items.id),
  quantity: bigint({ mode: "bigint" }).notNull(),
  totalGp: bigint("total_gp", { mode: "bigint" }).notNull(),
  status: varchar({ length: 16, enum: ["paid"] }).notNull().default("paid"),
  createdAt: createdAt(),
}, (t) => [
  index("ix_orders_adventurer_id").on(t.adventurerId),
  index("ix_orders_item_id").on(t.itemId),
  check("ck_orders_quantity", sql`${t.quantity} > 0`),
  check("ck_orders_total", sql`${t.totalGp} > 0`),
  check("ck_orders_status", sql`${t.status} = 'paid'`),
]);

export const loot = pgTable("loot", {
  id: integer().primaryKey().generatedByDefaultAsIdentity(),
  adventurerId: integer("adventurer_id").notNull().references(() => adventurers.id),
  goldEarned: bigint("gold_earned", { mode: "bigint" }).notNull(),
  createdAt: createdAt(),
}, (t) => [
  index("ix_loot_adventurer_id").on(t.adventurerId),
  check("ck_loot_amount", sql`${t.goldEarned} > 0`),
]);

export type ReceiptBody = Record<string, string | number>;

export const idempotencyRecords = pgTable("idempotency_records", {
  key: varchar({ length: 255 }).primaryKey(),
  fingerprint: varchar({ length: 128 }).notNull(),
  statusCode: integer("status_code"),
  responseBody: jsonb("response_body").$type<ReceiptBody>(),
  createdAt: createdAt(),
}, (t) => [
  check("ck_idempotency_complete_pair", sql`(${t.statusCode} IS NULL) = (${t.responseBody} IS NULL)`),
  check("ck_idempotency_status", sql`${t.statusCode} BETWEEN 200 AND 499`),
]);
