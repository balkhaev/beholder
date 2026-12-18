import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { createDb, type Database } from "./index";

const shapes = {
  adventurers: { id: "integer", name: "character varying", character_class: "character varying", gold_pieces: "bigint", is_cursed: "boolean" },
  items: { id: "integer", name: "character varying", category: "character varying", price_gp: "bigint", stock: "bigint" },
  orders: { id: "integer", adventurer_id: "integer", item_id: "integer", quantity: "bigint", total_gp: "bigint", status: "character varying", created_at: "timestamp with time zone" },
  loot: { id: "integer", adventurer_id: "integer", gold_earned: "bigint", created_at: "timestamp with time zone" },
  idempotency_records: { key: "character varying", fingerprint: "character varying", status_code: "integer", response_body: "jsonb", created_at: "timestamp with time zone" },
} as const;

const checks = {
  adventurers: ["ck_adventurers_class", "ck_adventurers_balance"],
  items: ["ck_items_category", "ck_items_price", "ck_items_stock"],
  orders: ["ck_orders_status", "ck_orders_quantity", "ck_orders_total"],
  loot: ["ck_loot_amount"],
  idempotency_records: ["ck_idempotency_complete_pair", "ck_idempotency_status"],
} as const;

const varcharLengths: Record<string, number> = {
  "adventurers.name": 120, "adventurers.character_class": 16,
  "items.name": 120, "items.category": 16, "orders.status": 16,
  "idempotency_records.key": 255, "idempotency_records.fingerprint": 128,
};

type Column = {
  table_name: string; column_name: string; data_type: string;
  is_nullable: string; identity_generation: string | null;
  character_maximum_length: number | null;
  column_default: string | null;
};

export async function migrate(db: Database, requireExisting = false) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('beholder.tavern.schema'))`);
    const addCurseColumn = async () => {
      await tx.execute(sql.raw(await readFile(new URL("./migrations/0002_adventurer_curse.sql", import.meta.url), "utf8")));
    };
    const scope = sql`('adventurers', 'items', 'orders', 'loot', 'idempotency_records')`;
    const columns = await tx.execute<Column>(sql`
      SELECT table_name, column_name, data_type, is_nullable, identity_generation, character_maximum_length, column_default
        FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name IN ${scope}
    `);

    if (columns.rows.length === 0) {
      if (requireExisting) throw new Error("Existing Beholder schema required; refusing to initialize a database.");
      await tx.execute(sql.raw(await readFile(new URL("./migrations/0001_tavern.sql", import.meta.url), "utf8")));
      await addCurseColumn();
      return "initialized" as const;
    }

    // Verify the existing ledger before applying the additive migration.
    const allColumns = new Map(columns.rows.map((row) => [`${row.table_name}.${row.column_name}`, row]));
    const curseColumn = "adventurers.is_cursed";
    const needsCurseColumn = !allColumns.has(curseColumn);
    for (const [table, shape] of Object.entries(shapes)) {
      for (const [column, dataType] of Object.entries(shape)) {
        const name = `${table}.${column}`;
        if (name === curseColumn && needsCurseColumn) continue;
        const row = allColumns.get(name);
        const nullable = table === "idempotency_records" && ["status_code", "response_body"].includes(column);
        if (!row || row.data_type !== dataType || row.is_nullable !== (nullable ? "YES" : "NO")
          || (column === "id" && row.identity_generation !== "BY DEFAULT")
          || (name === curseColumn && row.column_default !== "false")
          || (dataType === "character varying" && row.character_maximum_length !== varcharLengths[name])) {
          throw new Error(`Incompatible Beholder schema at ${name}; no schema changes made.`);
        }
      }
    }

    const constraints = await tx.execute<{ table_name: string; name: string; kind: string; columns: string | null; target: string | null }>(sql`
      SELECT src.relname AS table_name, con.conname AS name, con.contype AS kind,
             (SELECT string_agg(att.attname, ',' ORDER BY key.pos)
              FROM unnest(con.conkey) WITH ORDINALITY AS key(num, pos)
              JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = key.num) AS columns,
             referenced.relname AS target
        FROM pg_constraint con
        JOIN pg_class src ON src.oid = con.conrelid
        JOIN pg_namespace ns ON ns.oid = src.relnamespace
        LEFT JOIN pg_class referenced ON referenced.oid = con.confrelid
       WHERE ns.nspname = current_schema() AND src.relname IN ${scope}
         AND src.relkind IN ('r', 'p') AND con.convalidated
    `);

    for (const [table, names] of Object.entries(checks)) {
      const owned = constraints.rows.filter((row) => row.table_name === table);
      const pk = table === "idempotency_records" ? "key" : "id";
      if (!owned.some((row) => row.kind === "p" && row.columns === pk)
        || names.some((name) => !owned.some((row) => row.kind === "c" && row.name === name))) {
        throw new Error(`Missing Beholder constraints on ${table}; no schema changes made.`);
      }
    }
    for (const [table, column, target] of [
      ["orders", "adventurer_id", "adventurers"], ["orders", "item_id", "items"], ["loot", "adventurer_id", "adventurers"],
    ]) {
      if (!constraints.rows.some((row) => row.table_name === table && row.kind === "f" && row.columns === column && row.target === target)) {
        throw new Error(`Missing Beholder foreign key on ${table}.${column}; no schema changes made.`);
      }
    }

    if (needsCurseColumn) {
      await addCurseColumn();
      return "upgraded" as const;
    }
    return "verified" as const;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = createDb({ DATABASE_URL: process.env.DATABASE_URL ?? "" }, true);
  try {
    console.log(`Tavern schema: ${await migrate(db, process.env.BEHOLDER_REQUIRE_EXISTING_DB === "1")}.`);
  } finally {
    await db.$client.end();
  }
}
