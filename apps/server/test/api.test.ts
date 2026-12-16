import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { createDb, type Database } from "@beholder/db";
import { migrate } from "@beholder/db/migrate";
import { seed } from "@beholder/db/seed";
import { adventurers, idempotencyRecords, items, loot, orders } from "@beholder/db/schema/index";
import { eq, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { fingerprint, idempotent, orderTotal, purchase } from "../src/ledger";

const orderPath = "/api/v1/orders";
const heroPath = "/api/v1/adventurers";
const requestOrder = (key = "order-1", hero = 1, item = 1, quantity: unknown = 1) =>
  ({ idempotency_key: key, adventurer_id: hero, item_id: item, quantity });

type TestApp = ReturnType<typeof createApp>;

function post(app: TestApp, path: string, value: unknown): Promise<Response> {
  return Promise.resolve(app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  }));
}

function deposit(app: TestApp, heroId: number, key: string, amount: unknown) {
  return post(app, `${heroPath}/${heroId}/loot`, { idempotency_key: key, gold_earned: amount });
}

async function setup(t: TestContext, initialize = true) {
  const dsn = process.env.BEHOLDER_TEST_DATABASE_URL;
  assert.ok(dsn, "Set BEHOLDER_TEST_DATABASE_URL to a disposable PostgreSQL test database.");
  const schema = `beholder_test_${randomUUID().replaceAll("-", "")}`;
  const admin = createDb({ DATABASE_URL: dsn }, true);
  await admin.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
  const isolated = new URL(dsn.replace(/^postgresql\+psycopg2?:\/\//, "postgresql://"));
  isolated.searchParams.set("options", `-csearch_path=${schema}`);
  const db = createDb({ DATABASE_URL: isolated.href });
  t.after(async () => {
    await db.$client.end();
    try {
      await admin.execute(sql.raw(`DROP SCHEMA "${schema}" CASCADE`));
    } finally {
      await admin.$client.end();
    }
  });
  if (initialize) {
    assert.equal(await migrate(db), "initialized");
    await seed(db);
  }
  return { db, app: createApp(db) };
}

async function assertGold(db: Database, heroId: number, amount: bigint) {
  const [hero] = await db.select().from(adventurers).where(eq(adventurers.id, heroId));
  assert.equal(hero?.goldPieces, amount);
}

async function assertStock(db: Database, itemId: number, amount: bigint) {
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  assert.equal(item?.stock, amount);
}

async function assertError(response: Response, status: number, error: string) {
  assert.equal(response.status, status);
  const body = await response.json() as { error?: string; message?: string };
  assert.equal(body.error, error);
  assert.equal(typeof body.message, "string");
}

test("integer totals and historical Python fingerprint vectors", () => {
  for (const [quantity, total] of [[1n, 7n], [2n, 14n], [3n, 19n], [4n, 26n], [10n, 63n]] as const) {
    assert.equal(orderTotal(7n, quantity), total);
  }
  assert.equal(fingerprint("POST /api/v1/orders", {
    idempotency_key: "ignored", quantity: 3, item_id: 2, adventurer_id: 1,
  }), "421522aabd7c5821b6603558e0cf4e31350d5802ac860882a1b7e3d79339038b");
  assert.equal(fingerprint("POST /api/v1/adventurers/1/loot", {
    idempotency_key: "ignored", gold_earned: 25,
  }), "0e7e9e6f1cdb68aea2cd025af2666d9471bf457f366cbff490c42a02e3806aea");
});

test("readiness detects missing schema; production mode cannot initialize; fresh migrate and seed repeat safely", async (t) => {
  const { db, app } = await setup(t, false);
  assert.equal((await app.request("/healthz")).status, 503);
  await assert.rejects(migrate(db, true), /Existing Beholder schema required/);
  assert.equal(await migrate(db), "initialized");
  assert.equal(await migrate(db, true), "verified");
  await seed(db);
  assert.equal((await app.request("/healthz")).status, 200);
  assert.equal((await app.request("/openapi.json")).status, 200);
  assert.equal((await app.request("/docs")).status, 200);
  const menu = await app.request("/api/v1/menu");
  assert.equal(menu.headers.get("cache-control"), "no-store");
  assert.equal((await menu.json() as unknown[]).length, 3);
  assert.equal((await (await app.request(heroPath)).json() as unknown[]).length, 3);
  assert.equal((await post(app, orderPath, requestOrder())).status, 201);
  await seed(db);
  await assertGold(db, 1, 93n);
  await assertStock(db, 1, 11n);
});

test("paid discounted order; deterministic errors occur in stock, class, wallet order", async (t) => {
  const { db, app } = await setup(t);
  await db.update(adventurers).set({ goldPieces: 5n }).where(eq(adventurers.id, 3));
  await assertError(await post(app, orderPath, requestOrder("stock", 3, 2, 6)), 409, "out_of_stock");
  await assertError(await post(app, orderPath, requestOrder("class", 3, 2)), 403, "cannot_read_magic");
  await assertError(await post(app, orderPath, requestOrder("wallet", 3, 1)), 400, "not_enough_gold");
  await assertGold(db, 3, 5n);
  await assertStock(db, 2, 5n);
  const paid = await post(app, orderPath, requestOrder("discount", 1, 1, 3));
  assert.equal(paid.status, 201);
  assert.deepEqual(await paid.json(), { id: 1, status: "paid", adventurer_id: 1, item_id: 1, quantity: 3, total_gp: 19 });
  await assertGold(db, 1, 81n);
  await assertStock(db, 1, 9n);
  assert.equal((await post(app, orderPath, requestOrder("wizard", 2, 2))).status, 201);
  await assertGold(db, 2, 85n);
});

test("validation and payload limits do not claim idempotency keys", async (t) => {
  const { db, app } = await setup(t);
  for (const quantity of [0, -1, 1.5, "1", true, Number.MAX_SAFE_INTEGER + 1]) {
    await assertError(await post(app, orderPath, requestOrder("unclaimed", 1, 1, quantity)), 422, "invalid_request");
  }
  await assertError(await post(app, orderPath, requestOrder(" ", 1, 1)), 422, "invalid_request");
  await assertError(await post(app, orderPath, requestOrder("a".repeat(256), 1, 1)), 422, "invalid_request");
  const invalid = await app.request(orderPath, { method: "POST", body: "{" });
  await assertError(invalid, 422, "invalid_request");
  const oversized = await app.request(orderPath, { method: "POST", body: " ".repeat(8193) });
  await assertError(oversized, 413, "request_too_large");
  assert.equal(await db.$count(idempotencyRecords), 0);
  assert.equal((await post(app, orderPath, requestOrder("unclaimed"))).status, 201);
  assert.equal((await deposit(app, 1, "🍺".repeat(255), 1)).status, 200);
  await assertError(await deposit(app, 1, "boundary", Number.MAX_SAFE_INTEGER), 400, "balance_limit_exceeded");
  await assertGold(db, 1, 94n);
});

test("replay preserves outcome after state change and rejects cross-endpoint reuse", async (t) => {
  const { db, app } = await setup(t);
  const first = await deposit(app, 1, "loot-1", 25);
  assert.equal(first.status, 200);
  const receipt = await first.json();
  assert.equal((await deposit(app, 1, "loot-2", 5)).status, 200);
  assert.deepEqual(await deposit(app, 1, "loot-1", 25).then((r) => r.json()), receipt);
  await assertError(await deposit(app, 2, "loot-1", 25), 409, "idempotency_key_reused");
  await assertError(await post(app, orderPath, requestOrder("loot-1")), 409, "idempotency_key_reused");
  await assertGold(db, 1, 130n);
  assert.equal(await db.$count(loot), 2);

  const failed = requestOrder("failed-order", 1, 2);
  const failure = await post(app, orderPath, failed);
  await db.update(adventurers).set({ characterClass: "wizard" }).where(eq(adventurers.id, 1));
  assert.equal(failure.status, 403);
  const replay = await post(app, orderPath, failed);
  assert.equal(replay.status, 403);
  assert.deepEqual(await replay.json(), await failure.json());
  await assertStock(db, 2, 5n);
});

test("legacy receipt is replayed without repricing or mutation", async (t) => {
  const { db, app } = await setup(t);
  const historical = { id: 15, adventurer_id: 1, gold_earned: 25, gold_pieces: 125 };
  await db.insert(idempotencyRecords).values({
    key: "legacy", fingerprint: "0e7e9e6f1cdb68aea2cd025af2666d9471bf457f366cbff490c42a02e3806aea",
    statusCode: 200, responseBody: historical,
  });
  const result = await deposit(app, 1, "legacy", 25);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), historical);
  await assertGold(db, 1, 100n);
  assert.equal(await db.$count(loot), 0);
});

test("last item and same-hero wallets cannot be overdrawn by concurrent requests", async (t) => {
  const { db, app } = await setup(t);
  const stockRace = await Promise.all([
    post(app, orderPath, requestOrder("last-1", 1, 3)),
    post(app, orderPath, requestOrder("last-2", 2, 3)),
  ]);
  assert.deepEqual(stockRace.map((r) => r.status).sort(), [201, 409]);
  await assertStock(db, 3, 0n);
  const liveMenu = await (await app.request("/api/v1/menu")).json() as Array<{ id: number }>;
  assert.equal(liveMenu.some((i) => i.id === 3), false);

  await db.update(adventurers).set({ goldPieces: 10n }).where(eq(adventurers.id, 3));
  await db.update(items).set({ stock: 1n, priceGp: 7n }).where(eq(items.id, 3));
  const walletRace = await Promise.all([
    post(app, orderPath, requestOrder("wallet-1", 3, 1)),
    post(app, orderPath, requestOrder("wallet-2", 3, 3)),
  ]);
  assert.deepEqual(walletRace.map((r) => r.status).sort(), [201, 400]);
  await assertGold(db, 3, 3n);
  assert.equal(await db.$count(orders), 2);
});

test("concurrent identical keys write one order and one loot receipt", async (t) => {
  const { db, app } = await setup(t);
  const buys = await Promise.all([1, 2].map(() => post(app, orderPath, requestOrder("same-order"))));
  assert.deepEqual(buys.map((r) => r.status), [201, 201]);
  const [buy1, buy2] = await Promise.all(buys.map((r) => r.json()));
  assert.deepEqual(buy1, buy2);
  const deposits = await Promise.all([1, 2].map(() => deposit(app, 1, "same-loot", 10)));
  assert.deepEqual(deposits.map((r) => r.status), [200, 200]);
  const [deposit1, deposit2] = await Promise.all(deposits.map((r) => r.json()));
  assert.deepEqual(deposit1, deposit2);
  assert.equal(await db.$count(orders), 1);
  assert.equal(await db.$count(loot), 1);
  await assertGold(db, 1, 103n);
  await assertStock(db, 1, 11n);
});

test("unexpected failure after economic changes rolls back both ledger and key", async (t) => {
  const { db, app } = await setup(t);
  const input = { idempotency_key: "failed-tx", adventurer_id: 1, item_id: 1, quantity: 1 };
  await assert.rejects(idempotent(db, "POST /api/v1/orders", input, async (tx) => {
    const result = await purchase(tx, input);
    assert.equal(result.status, 201);
    throw new Error("Injected transaction failure");
  }), /Injected transaction failure/);
  assert.equal(await db.$count(idempotencyRecords), 0);
  assert.equal(await db.$count(orders), 0);
  await assertGold(db, 1, 100n);
  await assertStock(db, 1, 12n);
  assert.equal((await post(app, orderPath, input)).status, 201);
});
