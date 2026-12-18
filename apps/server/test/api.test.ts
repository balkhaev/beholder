import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { createDb, type Database } from "@beholder/db";
import { migrate } from "@beholder/db/migrate";
import { seed } from "@beholder/db/seed";
import { adventurers, idempotencyRecords, items, loot, orders } from "@beholder/db/schema/index";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createApp } from "../src/app";
import { observeLedger, traceRequests, traceResult, type TraceEnv } from "../src/tracing";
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

async function setupLegacy(t: TestContext) {
  const setupResult = await setup(t, false);
  const baseline = await readFile(new URL("../../../packages/db/src/migrations/0001_tavern.sql", import.meta.url), "utf8");
  await setupResult.db.execute(sql.raw(baseline));
  return setupResult;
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

test("integer totals and stable fingerprint vectors", () => {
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
  assert.equal(await db.$count(adventurers), 0);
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

test("legacy upgrade curses only Finn and preserves the ledger on upgrade and restart", async (t) => {
  const { db, app } = await setupLegacy(t);
  await db.execute(sql`
    INSERT INTO adventurers (id, name, character_class, gold_pieces)
    VALUES (1, 'Бран', 'fighter', 91), (2, 'Лира', 'wizard', 120), (3, 'Финн', 'rogue', 42);
    INSERT INTO items (id, name, category, price_gp, stock) VALUES (3, 'Факел', 'gear', 3, 0);
    INSERT INTO orders (adventurer_id, item_id, quantity, total_gp) VALUES (3, 3, 1, 3);
    INSERT INTO loot (adventurer_id, gold_earned) VALUES (3, 5);
    INSERT INTO idempotency_records (key, fingerprint, status_code, response_body)
    VALUES ('legacy-order', 'legacy-fingerprint', 201, '{"id":1,"status":"paid"}');
  `);
  const ledger = async () => ({
    stock: await db.select().from(items),
    orders: await db.select().from(orders),
    loot: await db.select().from(loot),
    receipts: await db.select().from(idempotencyRecords),
  });
  const before = await ledger();

  assert.equal((await app.request("/healthz")).status, 503);
  assert.equal(await migrate(db, true), "upgraded");
  assert.equal((await app.request("/healthz")).status, 200);
  assert.deepEqual(await (await app.request(heroPath)).json(), [
    { id: 1, name: "Бран", character_class: "fighter", gold_pieces: 91, is_cursed: false },
    { id: 2, name: "Лира", character_class: "wizard", gold_pieces: 120, is_cursed: false },
    { id: 3, name: "Финн", character_class: "rogue", gold_pieces: 42, is_cursed: true },
  ]);
  assert.deepEqual(await ledger(), before);

  await db.update(adventurers).set({ isCursed: false }).where(eq(adventurers.id, 3));
  const [newHero] = await db.insert(adventurers)
    .values({ name: "New guest", characterClass: "fighter", goldPieces: 5n })
    .returning();
  assert.equal(newHero?.isCursed, false);
  const heroesBeforeRestart = await (await app.request(heroPath)).json();
  assert.equal(await migrate(db, true), "verified");
  assert.deepEqual(await (await app.request(heroPath)).json(), heroesBeforeRestart);
  assert.deepEqual(await ledger(), before);
});

test("legacy upgrade requires both Finn's ID and name and creates no hero", async (t) => {
  const { db, app } = await setupLegacy(t);
  await db.execute(sql`
    INSERT INTO adventurers (id, name, character_class, gold_pieces)
    VALUES (3, 'Другой герой', 'rogue', 20), (4, 'Финн', 'rogue', 30)
  `);
  assert.equal(await migrate(db, true), "upgraded");
  assert.deepEqual(await (await app.request(heroPath)).json(), [
    { id: 3, name: "Другой герой", character_class: "rogue", gold_pieces: 20, is_cursed: false },
    { id: 4, name: "Финн", character_class: "rogue", gold_pieces: 30, is_cursed: false },
  ]);
});

test("a cursed adventurer pays for gear; potion denial is side-effect-free and replays", async (t) => {
  const { db, app } = await setup(t);
  const heroes = await (await app.request(heroPath)).json() as Array<{ id: number; is_cursed: boolean }>;
  assert.deepEqual(heroes.map(({ is_cursed }) => is_cursed), [false, false, true]);
  const hero = heroes[2]!;

  const torch = await post(app, orderPath, requestOrder("torch", hero.id, 3));
  assert.equal(torch.status, 201);
  assert.deepEqual(await torch.json(), { id: 1, status: "paid", adventurer_id: hero.id, item_id: 3, quantity: 1, total_gp: 3 });
  await assertGold(db, hero.id, 67n);
  await assertStock(db, 3, 0n);

  const potion = requestOrder("potion", hero.id);
  const rejected = await post(app, orderPath, potion);
  const flow = responseFlow(rejected);
  assert.equal(flow.result, "cursed_no_potions");
  assert.deepEqual(operations(flow), ["pg.transaction", "pg.receipt.claim", "pg.item.lock", "pg.adventurer.lock", "pg.receipt.store"]);
  await assertError(rejected.clone(), 403, "cursed_no_potions");
  await assertError(await post(app, orderPath, requestOrder("too-many-potions", hero.id, 1, 13)), 403, "cursed_no_potions");
  await assertGold(db, hero.id, 67n);
  await assertStock(db, 1, 12n);
  assert.equal(await db.$count(orders), 1);

  await db.update(adventurers).set({ isCursed: false }).where(eq(adventurers.id, hero.id));
  const replay = await post(app, orderPath, potion);
  assert.equal(replay.status, 403);
  assert.deepEqual(await replay.json(), await rejected.json());
  await assertGold(db, hero.id, 67n);
  await assertStock(db, 1, 12n);
  assert.equal(await db.$count(orders), 1);
  assert.equal((await post(app, orderPath, requestOrder("potion-after-curse", hero.id))).status, 201);
});

test("paid discounted order; deterministic errors occur in stock, class, wallet order", async (t) => {
  const { db, app } = await setup(t);
  await db.update(adventurers).set({ goldPieces: 5n, isCursed: false }).where(eq(adventurers.id, 3));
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
  const invalid = await app.request(orderPath, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
  });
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

  await db.update(adventurers).set({ goldPieces: 10n, isCursed: false }).where(eq(adventurers.id, 3));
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


test("mutations require JSON and reject a different browser origin without writing", async (t) => {
  const { db } = await setup(t);
  const app = createApp(db, { publicOrigin: "https://tavern.example.test" });

  const unsupported = await app.request("http://proxy.test/api/v1/orders", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "quantity=1",
  });
  await assertError(unsupported, 415, "unsupported_media_type");

  const otherOrigin = await app.request("http://proxy.test/api/v1/adventurers/1/loot", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://other.example.test" },
    body: JSON.stringify({ idempotency_key: "checked-origin", gold_earned: 10 }),
  });
  await assertError(otherOrigin, 403, "forbidden_origin");
  assert.equal(await db.$count(idempotencyRecords), 0);
  await assertGold(db, 1, 100n);

  const sameOrigin = await app.request("http://proxy.test/api/v1/adventurers/1/loot", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Origin: "https://tavern.example.test" },
    body: JSON.stringify({ idempotency_key: "checked-origin", gold_earned: 10 }),
  });
  assert.equal(sameOrigin.status, 200);
  await assertGold(db, 1, 110n);
});

test("local same-origin requests and API tools without an Origin still work", async (t) => {
  const { db, app } = await setup(t);
  const local = await app.request("http://tavern.test:8080/api/v1/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/vnd.tavern+json", Origin: "http://tavern.test:8080",
      "Sec-Fetch-Site": "same-origin",
    },
    body: JSON.stringify(requestOrder("local")),
  });
  assert.equal(local.status, 201);
  assert.equal((await deposit(app, 1, "cli", 2)).status, 200);
  assert.equal(await db.$count(idempotencyRecords), 2);
});

test("readiness rejects schema drift that removes a required column", async (t) => {
  const { db, app } = await setup(t);
  assert.equal((await app.request("/healthz")).status, 200);
  await db.execute(sql`ALTER TABLE items RENAME COLUMN stock TO previous_stock`);
  assert.equal((await app.request("/healthz")).status, 503);
});


test("Swagger docs and their allowed script/style assets are same-origin", async (t) => {
  const { app } = await setup(t);
  const docs = await app.request("/docs");
  assert.equal(docs.status, 200);
  assert.match(docs.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  const html = await docs.text();
  const links = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g), (match) => match[1]!);
  assert.equal(links.length, 3);

  for (const path of links) {
    assert.match(path, /^\/docs\//);
    const asset = await app.request(path);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type") ?? "", path.endsWith(".css") ? /^text\/css/ : /^application\/javascript/);
    const source = await asset.text();
    assert.ok(source.length > 100);
    if (path === "/docs/init.js") {
      assert.match(source, /url: "\/openapi\.json"/);
      assert.match(source, /validatorUrl: null/);
    }
  }

  const other = await app.request("/docs/assets/swagger-ui-5.36.0/package.json");
  assert.equal(other.status, 404);
});

const demoResetPath = "/api/v1/demo/reset";

function sendReset(app: TestApp, key: string) {
  return post(app, demoResetPath, { idempotency_key: key, confirm: "RESET" });
}

test("reset is disabled by default and requires confirmation, JSON and same origin when enabled", async (t) => {
  const { db, app } = await setup(t);
  const closed = await app.request(demoResetPath);
  assert.deepEqual(await closed.json(), { enabled: false });
  await assertError(await sendReset(app, "disabled"), 404, "demo_reset_disabled");

  const demo = createApp(db, { publicOrigin: "https://tavern.test", demoResetEnabled: true });
  assert.deepEqual(await (await demo.request(demoResetPath)).json(), { enabled: true });
  await assertError(await post(demo, demoResetPath, { idempotency_key: "no-confirm" }), 422, "invalid_request");
  await assertError(await demo.request(demoResetPath, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "confirm=RESET",
  }), 415, "unsupported_media_type");
  await assertError(await demo.request(demoResetPath, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://other.test" },
    body: JSON.stringify({ idempotency_key: "other", confirm: "RESET" }),
  }), 403, "forbidden_origin");
  assert.equal(await db.$count(idempotencyRecords), 0);
});

test("reset restores seed balances, curse flags and stock and prevents old writes from replaying", async (t) => {
  const { db } = await setup(t);
  const app = createApp(db, { demoResetEnabled: true });
  const buy = requestOrder("old-order", 1, 1, 3);
  const purchase = await post(app, orderPath, buy);
  assert.equal(purchase.status, 201);
  const originalId = (await purchase.json() as { id: number }).id;
  assert.equal((await deposit(app, 1, "old-loot", 5)).status, 200);
  await assertGold(db, 1, 86n);
  await assertStock(db, 1, 9n);
  await db.update(adventurers).set({ isCursed: false }).where(eq(adventurers.id, 3));

  const first = await sendReset(app, "first-reset");
  assert.equal(first.status, 200);
  const receipt = await first.json();
  assert.deepEqual(receipt, { status: "reset", adventurers: 3, items: 3 });
  await assertGold(db, 1, 100n);
  await assertGold(db, 2, 120n);
  await assertGold(db, 3, 70n);
  await assertError(await post(app, orderPath, requestOrder("reset-curse", 3)), 403, "cursed_no_potions");
  await assertStock(db, 1, 12n);
  await assertStock(db, 2, 5n);
  await assertStock(db, 3, 1n);
  assert.equal(await db.$count(orders), 0);
  assert.equal(await db.$count(loot), 0);
  await assertError(await post(app, orderPath, buy), 409, "stale_idempotency_key");
  await assertError(await deposit(app, 1, "old-loot", 5), 409, "stale_idempotency_key");
  await assertGold(db, 1, 100n);
  await assertStock(db, 1, 12n);

  const fresh = await post(app, orderPath, requestOrder("new-order"));
  assert.equal(fresh.status, 201);
  assert.ok((await fresh.json() as { id: number }).id > originalId);
  const replay = await sendReset(app, "first-reset");
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), receipt);
  await assertGold(db, 1, 93n);
  await assertStock(db, 1, 11n);

  assert.equal((await sendReset(app, "second-reset")).status, 200);
  await assertError(await sendReset(app, "first-reset"), 409, "stale_idempotency_key");
  await assertGold(db, 1, 100n);
  await assertStock(db, 1, 12n);
});

test("reset refuses custom hero or inventory data without touching the old ledger", async (t) => {
  const { db } = await setup(t);
  const app = createApp(db, { demoResetEnabled: true });
  const buy = requestOrder("first");
  const bought = await post(app, orderPath, buy);
  assert.equal(bought.status, 201);
  await db.update(items).set({ priceGp: 8n }).where(eq(items.id, 1));
  await assertError(await sendReset(app, "custom-price"), 409, "demo_reset_not_pristine");
  await db.update(items).set({ priceGp: 7n }).where(eq(items.id, 1));
  await db.insert(adventurers).values({ id: 1001, name: "Custom guest", characterClass: "fighter", goldPieces: 1n });
  await assertError(await sendReset(app, "custom-guest"), 409, "demo_reset_not_pristine");
  assert.equal(await db.$count(orders), 1);
  assert.deepEqual(await (await post(app, orderPath, buy)).json(), await bought.json());
  await assertGold(db, 1, 93n);
  await assertGold(db, 1001, 1n);
  await assertStock(db, 1, 11n);
});

test("a concurrent order, loot and reset leave exactly the operations committed after the reset", async (t) => {
  const { db } = await setup(t);
  const app = createApp(db, { demoResetEnabled: true });
  const buy = requestOrder("racing-order");
  const original = await Promise.all([
    post(app, orderPath, buy),
    sendReset(app, "racing-reset"),
    deposit(app, 1, "racing-loot", 10),
  ]);
  assert.deepEqual(original.map((response) => response.status), [201, 200, 200]);
  const orderReplay = await post(app, orderPath, buy);
  const lootReplay = await deposit(app, 1, "racing-loot", 10);
  const orderKept = orderReplay.status === 201;
  const lootKept = lootReplay.status === 200;
  if (!orderKept) await assertError(orderReplay, 409, "stale_idempotency_key");
  if (!lootKept) await assertError(lootReplay, 409, "stale_idempotency_key");
  await assertGold(db, 1, 100n - (orderKept ? 7n : 0n) + (lootKept ? 10n : 0n));
  await assertStock(db, 1, 12n - (orderKept ? 1n : 0n));
  assert.equal(await db.$count(orders), Number(orderKept));
  assert.equal(await db.$count(loot), Number(lootKept));
  assert.equal((await sendReset(app, "racing-reset")).status, 200);
});

function traceTimings(response: Response, expectedId?: string) {
  const traceId = response.headers.get("x-trace-id");
  assert.match(traceId ?? "", /^[0-9a-f]{32}$/);
  assert.notEqual(traceId, "0".repeat(32));
  if (expectedId !== undefined) assert.equal(traceId, expectedId);
  const fields = /^app;dur=(\d+\.\d{2})(?:, pg;dur=(\d+\.\d{2}))?$/.exec(response.headers.get("server-timing") ?? "");
  assert.ok(fields, "expected only measured Server-Timing entries");
  const elapsed = Number(fields[1]);
  const pg = fields[2] === undefined ? undefined : Number(fields[2]);
  assert.ok(Number.isFinite(elapsed) && elapsed >= 0);
  if (pg !== undefined) assert.ok(pg >= 0 && pg <= elapsed);
  return { traceId, pg };
}

const sampleTrace = "4bf92f3577b34da6a3ce929d0e0e4736";
const sampleParent = "00f067aa0ba902b7";
const validTraceparent = ["00", sampleTrace, sampleParent, "01"].join("-");

test("canonical trace correlation and real timings for menu, readiness and committed transactions", async (t) => {
  const { db, app } = await setup(t);
  const headers = { traceparent: validTraceparent };
  const menu = await app.request("/api/v1/menu", { headers });
  assert.equal(menu.status, 200);
  assert.equal(menu.headers.get("cache-control"), "no-store");
  assert.equal((await menu.json() as unknown[]).length, 3);
  assert.notEqual(traceTimings(menu, sampleTrace).pg, undefined);
  const readiness = await app.request("/healthz", { headers });
  assert.equal(readiness.status, 200);
  assert.notEqual(traceTimings(readiness, sampleTrace).pg, undefined);
  const purchase = await app.request(orderPath, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(requestOrder("trace-order", 1, 1, 3)),
  });
  assert.equal(purchase.status, 201);
  assert.notEqual(traceTimings(purchase, sampleTrace).pg, undefined);
  assert.equal((await purchase.json() as { total_gp: number }).total_gp, 19);
  await assertGold(db, 1, 81n);
  await assertStock(db, 1, 9n);
  const rejected = await post(app, orderPath, requestOrder("trace-rejected", 1, 2, 1));
  assert.equal(rejected.status, 403);
  assert.notEqual(traceTimings(rejected).pg, undefined);
  await assertError(rejected, 403, "cannot_read_magic");
});

test("invalid or absent traceparents get fresh IDs; requests not reaching PostgreSQL omit pg", async (t) => {
  const { app } = await setup(t);
  const malformed = [
    undefined,
    ["00", "0".repeat(32), sampleParent, "01"].join("-"),
    ["00", sampleTrace, "0".repeat(16), "01"].join("-"),
    ["00", sampleTrace.toUpperCase(), sampleParent, "01"].join("-"),
    ["ff", sampleTrace, sampleParent, "01"].join("-"),
    validTraceparent + "-extra",
    validTraceparent + ", " + validTraceparent,
  ];
  const generated = new Set();
  for (const traceparent of malformed) {
    const response = await app.request("/api/v1/demo/reset", {
      headers: traceparent ? { traceparent } : {},
    });
    assert.equal(response.status, 200);
    const { traceId, pg } = traceTimings(response);
    assert.notEqual(traceId, sampleTrace);
    assert.equal(pg, undefined);
    generated.add(traceId);
  }
  assert.equal(generated.size, malformed.length);
  const noJson = await app.request(orderPath, { method: "POST", headers: { traceparent: validTraceparent } });
  assert.equal(traceTimings(noJson, sampleTrace).pg, undefined);
  await assertError(noJson, 415, "unsupported_media_type");
  const otherOrigin = await app.request(orderPath, {
    method: "POST", headers: { traceparent: validTraceparent, Origin: "https://example.test", "Content-Type": "application/json" },
    body: JSON.stringify(requestOrder("unused-trace-key")),
  });
  assert.equal(traceTimings(otherOrigin, sampleTrace).pg, undefined);
  await assertError(otherOrigin, 403, "forbidden_origin");
  const notFound = await app.request("/not-a-route");
  assert.equal(notFound.status, 404);
  assert.equal(traceTimings(notFound).pg, undefined);
});

test("failed SQL observations still produce pg timings on health and handled app errors", async (t) => {
  const { app } = await setup(t, false);
  const headers = { traceparent: validTraceparent };
  const readiness = await app.request("/healthz", { headers });
  assert.equal(readiness.status, 503);
  assert.notEqual(traceTimings(readiness, sampleTrace).pg, undefined);
  assert.deepEqual(await readiness.json(), { status: "unavailable" });
  const menu = await app.request("/api/v1/menu", { headers });
  assert.equal(menu.status, 500);
  assert.notEqual(traceTimings(menu, sampleTrace).pg, undefined);
  await assertError(menu, 500, "internal_error");
});

test("trace logs are opt-in, bounded, and contain no request fields outside the allowlist", async (t) => {
  const { db, app } = await setup(t);
  const lines: string[] = [];
  t.mock.method(console, "info", (line: string) => lines.push(line));
  await app.request("/api/v1/demo/reset");
  assert.equal(lines.length, 0);
  const diagnosticApp = createApp(db, { traceLogEnabled: true });
  const response = await diagnosticApp.request(heroPath + "/1/loot?query_marker=not_logged", {
    method: "POST",
    headers: {
      traceparent: validTraceparent, "Content-Type": "application/json",
      Authorization: "Test marker_not_logged", Cookie: "q=marker_not_logged",
    },
    body: JSON.stringify({ idempotency_key: "body-marker-not-logged", gold_earned: 10 }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(Object.keys(JSON.parse(lines[0]!)).sort(), [
    "app_ms", "event", "method", "pg_ms", "route", "status", "trace_id",
  ]);
  assert.equal(JSON.parse(lines[0]!).trace_id, sampleTrace);
  assert.equal(JSON.parse(lines[0]!).route, "loot");
  assert.equal(JSON.parse(lines[0]!).status, 200);
  assert.doesNotMatch(lines[0]!, /marker|\/api\/|authorization|cookie|gold_earned/i);
  for (let i = 0; i < 80; i++) await diagnosticApp.request("/api/v1/demo/reset");
  assert.equal(lines.length, 60);
  assert.equal(JSON.parse(lines[1]!).route, "demo_reset");
  assert.equal("pg_ms" in JSON.parse(lines[1]!), false);
});

test("PostgreSQL timing reflects an actual wait for a table lock", async (t) => {
  const { db, app } = await setup(t);
  const control = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const lock = db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE items IN ACCESS EXCLUSIVE MODE`);
    ready.resolve();
    await control.promise;
  });
  const held = await Promise.race([ready.promise.then(() => "ready"), lock.then(() => "finished")]);
  assert.equal(held, "ready");
  try {
    const response = app.request("/api/v1/menu");
    await new Promise((resolve) => setTimeout(resolve, 50));
    control.resolve();
    const observed = traceTimings(await response);
    assert.ok(observed.pg !== undefined && observed.pg >= 25, "pg should include the observed query wait");
  } finally {
    control.resolve();
    await lock;
  }
});

type Flow = {
  v: 1;
  route: string;
  method: string;
  status: number;
  result?: string;
  replayed?: true;
  spans: [string, number, number, "ok" | "error"][];
  truncated: boolean;
};

function responseFlow(response: Response): Flow {
  const header = response.headers.get("x-beholder-flow");
  assert.ok(header);
  assert.match(header, /^[\x20-\x7e]+$/);
  assert.ok(Buffer.byteLength(header) <= 3072);
  const flow = JSON.parse(header) as Flow;
  assert.equal(flow.v, 1);
  assert.equal(flow.status, response.status);
  assert.ok(flow.spans.length <= 24);
  const appTime = Number(response.headers.get("server-timing")?.match(/app;dur=(\d+\.\d+)/)?.[1]);
  assert.ok(Number.isFinite(appTime));
  let prev = -1;
  for (const [operation, start, duration, outcome] of flow.spans) {
    assert.match(operation, /^pg\.[a-z.]+$/);
    assert.ok(Number.isFinite(start) && start >= 0 && start >= prev);
    assert.ok(Number.isFinite(duration) && duration >= 0 && start + duration <= appTime + .025);
    assert.ok(outcome === "ok" || outcome === "error");
    prev = start;
  }
  return flow;
}

const operations = (flow: Flow) => flow.spans.map(([op]) => op);

test("detailed flow shows only real order operations, committed reply, and receipt replay", async (t) => {
  const { db, app } = await setup(t);
  const input = requestOrder("synthetic-body-marker", 1, 1, 3);
  const init = {
    method: "POST",
    headers: {
      "Content-Type": "application/json", traceparent: validTraceparent,
      Cookie: "example=synthetic-cookie-marker", Authorization: "synthetic-authorization-marker",
    },
    body: JSON.stringify(input),
  };
  const order = await app.request(orderPath + "?query=synthetic-query-marker", init);
  const flow = responseFlow(order);
  assert.deepEqual([flow.route, flow.method, flow.status, flow.result], ["order", "POST", 201, "paid"]);
  assert.deepEqual(operations(flow), [
    "pg.transaction", "pg.receipt.claim", "pg.item.lock", "pg.adventurer.lock", "pg.item.decrement",
    "pg.adventurer.debit", "pg.order.insert", "pg.receipt.store",
  ]);
  assert.equal(flow.replayed, undefined);
  assert.ok(flow.spans.every((span) => span[3] === "ok"));
  const [outer, ...inner] = flow.spans;
  assert.ok(outer && inner.every((span) => span[1] >= outer[1] && span[1] + span[2] <= outer[1] + outer[2] + .025));
  assert.equal(order.headers.get("x-trace-id"), sampleTrace);
  assert.equal(order.headers.get("x-beholder-proxy"), null);
  assert.equal(order.headers.get("x-upstream-status"), null);
  assert.doesNotMatch(order.headers.get("x-beholder-flow")!, /synthetic|\/api\/|cookie|authorization|\"id\"|gold_pieces|total_gp|schema|query=|SELECT\s|UPDATE\s|INSERT\s|127\.0\.0\.1/i);
  const receipt = await order.json();

  const replay = await app.request(orderPath, init);
  const replayFlow = responseFlow(replay);
  assert.equal(replayFlow.result, "idempotent_replay");
  assert.equal(replayFlow.replayed, true);
  assert.deepEqual(operations(replayFlow), ["pg.transaction", "pg.receipt.claim", "pg.receipt.lookup"]);
  assert.deepEqual(await replay.json(), receipt);
  await assertGold(db, 1, 81n);
  await assertStock(db, 1, 9n);
});

test("detailed flow shows where business rejection ended and which guarded requests never attempted PostgreSQL", async (t) => {
  const { app } = await setup(t);
  const scroll = requestOrder("scroll-flow-fixture", 1, 2, 1);
  const blocked = responseFlow(await post(app, orderPath, scroll));
  assert.equal(blocked.result, "cannot_read_magic");
  assert.equal(blocked.status, 403);
  assert.deepEqual(operations(blocked), ["pg.transaction", "pg.receipt.claim", "pg.item.lock", "pg.adventurer.lock", "pg.receipt.store"]);
  const again = responseFlow(await post(app, orderPath, scroll));
  assert.equal(again.result, "cannot_read_magic");
  assert.equal(again.replayed, true);
  assert.deepEqual(operations(again), ["pg.transaction", "pg.receipt.claim", "pg.receipt.lookup"]);

  const invalid = await app.request(orderPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
  const denied = await app.request(orderPath, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://example.test" }, body: "{}" });
  const wrongType = await app.request(orderPath, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "normal unsupported text" });
  const tooLarge = await app.request(orderPath, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fixture: "x".repeat(9000) }) });
  for (const [res, result] of [[invalid, "invalid_request"], [denied, "forbidden_origin"], [wrongType, "unsupported_media_type"], [tooLarge, "request_too_large"]] as const) {
    const meta = responseFlow(res);
    assert.equal(meta.result, result);
    assert.deepEqual(meta.spans, []);
    assert.equal(traceTimings(res).pg, undefined);
  }
  const gone = responseFlow(await app.request("/no-such-route/path-marker"));
  assert.equal(gone.route, "unmatched");
  assert.equal(gone.result, "not_found");
});

test("detailed flow observes actual storage error and never marks an order committed after rollback", async (t) => {
  const { db, app } = await setup(t);
  // A local, disposable fixture introduces a predictable order insert failure
  // after previous statements have run. It is not a request/data override.
  await db.execute(sql.raw("ALTER TABLE orders ADD CONSTRAINT diagnostic_fixture_failure CHECK (quantity <> 1)"));
  const res = await post(app, orderPath, requestOrder("rollback-flow-fixture", 1, 1, 1));
  assert.equal(res.status, 500);
  const flow = responseFlow(res);
  assert.equal(flow.result, "internal_error");
  assert.deepEqual(flow.spans.map(([op, , , outcome]) => [op, outcome]), [
    ["pg.transaction", "error"], ["pg.receipt.claim", "ok"], ["pg.item.lock", "ok"], ["pg.adventurer.lock", "ok"],
    ["pg.item.decrement", "ok"], ["pg.adventurer.debit", "ok"], ["pg.order.insert", "error"],
  ]);
  assert.doesNotMatch(res.headers.get("x-beholder-flow")!, /diagnostic_fixture_failure|rollback-flow-fixture/);
  await assertStock(db, 1, 12n);
  await assertGold(db, 1, 100n);
  assert.equal(await db.$count(orders), 0);
  assert.equal(await db.$count(idempotencyRecords), 0);
});

test("detailed flow distinguishes menu reads, loot replenishment, reset probe and bounded reset sequence", async (t) => {
  const { db } = await setup(t);
  const app = createApp(db, { demoResetEnabled: true });
  assert.deepEqual(operations(responseFlow(await app.request("/api/v1/menu"))), ["pg.menu.list"]);
  assert.deepEqual(operations(responseFlow(await app.request(heroPath))), ["pg.adventurers.list"]);
  assert.deepEqual(operations(responseFlow(await app.request("/healthz"))), ["pg.health"]);
  const check = responseFlow(await app.request("/api/v1/demo/reset"));
  assert.equal(check.route, "reset-check");
  assert.deepEqual(check.spans, []);
  const lootFlow = responseFlow(await deposit(app, 1, "flow-loot-fixture", 4));
  assert.equal(lootFlow.route, "loot");
  assert.equal(lootFlow.result, "loot_applied");
  assert.deepEqual(operations(lootFlow), [
    "pg.transaction", "pg.receipt.claim", "pg.adventurer.lock", "pg.adventurer.credit", "pg.loot.insert", "pg.receipt.store",
  ]);

  const reset = responseFlow(await post(app, "/api/v1/demo/reset", {
    idempotency_key: "flow-reset-fixture", confirm: "RESET",
  }));
  assert.equal(reset.route, "reset");
  assert.equal(reset.result, "reset");
  assert.equal(reset.truncated, false);
  assert.deepEqual(operations(reset), [
    "pg.transaction", "pg.receipt.lock", "pg.receipt.claim", "pg.reset.lock",
    "pg.reset.adventurers.read", "pg.reset.items.read", "pg.reset.orders.clear", "pg.reset.loot.clear",
    ...Array(3).fill("pg.reset.adventurers.restore"), ...Array(3).fill("pg.reset.items.restore"),
    "pg.reset.receipts.stale", "pg.receipt.store",
  ]);
});

test("flow envelope truncates diagnostic steps by size/count without dropping the outer operation", async () => {
  const app = new Hono<TraceEnv>();
  app.use("*", traceRequests());
  app.get("/bounded-trace-test", async (c) => {
    const observer = observeLedger(c);
    // Deliberately pass extra operations through only the synthetic unit fixture.
    await observer.transaction(async () => {
      for (let i = 0; i < 40; i++) await observer.step("pg.reset.adventurers.restore", async () => {});
    });
    traceResult(c, "fixture-not-an-allowlisted-result");
    return c.json({ status: "ok" });
  });
  const res = await app.request("/bounded-trace-test");
  const bounded = responseFlow(res);
  assert.equal(bounded.route, "unmatched");
  assert.equal(bounded.result, "ok");
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.spans.length, 24);
  assert.equal(bounded.spans[0]?.[0], "pg.transaction");
  assert.doesNotMatch(res.headers.get("x-beholder-flow")!, /fixture/);
});

test("transaction result is an error when commit fails after every individual SQL step completes", async (t) => {
  const { db, app } = await setup(t);
  await db.execute(sql.raw("CREATE TABLE diagnostics_required_fixture (id integer PRIMARY KEY)"));
  await db.execute(sql.raw("ALTER TABLE orders ADD CONSTRAINT diagnostics_deferred_failure FOREIGN KEY (item_id) REFERENCES diagnostics_required_fixture(id) DEFERRABLE INITIALLY DEFERRED"));
  const res = await post(app, orderPath, requestOrder("commit-failure-flow-fixture", 1, 1, 1));
  assert.equal(res.status, 500);
  const flow = responseFlow(res);
  assert.equal(flow.result, "internal_error");
  assert.deepEqual(flow.spans[0]?.filter((_, i) => i === 0 || i === 3), ["pg.transaction", "error"]);
  assert.equal(flow.spans.at(-1)?.[0], "pg.receipt.store");
  assert.ok(flow.spans.slice(1).every((span) => span[3] === "ok"));
  assert.equal(await db.$count(orders), 0);
  assert.equal(await db.$count(idempotencyRecords), 0);
  await assertStock(db, 1, 12n);
  await assertGold(db, 1, 100n);
});
