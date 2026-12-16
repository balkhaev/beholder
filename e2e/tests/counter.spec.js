import { expect, test } from "@playwright/test";

const HEROES = "/api/v1/adventurers";
const MENU = "/api/v1/menu";
const ORDERS = "/api/v1/orders";

async function rows(request, path) {
  const response = await request.get(path);
  await expect(response).toBeOK();
  return response.json();
}

async function serve(page, request, heroClass) {
  const heroes = await rows(request, HEROES);
  const hero = heroes.find((row) => row.character_class === heroClass);
  const menu = await rows(request, MENU);
  await page.goto("/");
  await page.getByTestId("hero-select").selectOption(String(hero.id));
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces} gp`);
  return { hero, menu };
}

async function order(page, item, quantity) {
  await page.getByTestId(`item-${item.id}`).click();
  await page.getByTestId("order-quantity").fill(String(quantity));
}

async function submit(page) {
  const response = page.waitForResponse(ORDERS);
  await page.getByTestId("order-submit").click();
  return response;
}

test("покупка со скидкой показывает чек и обновляет баланс и остаток без перезагрузки", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "wizard");
  const potion = menu.find((row) => row.category === "potion");
  const stock = page.getByTestId(`stock-${potion.id}`);
  const started = await page.evaluate(() => performance.timeOrigin);
  await expect(stock).toHaveText(String(potion.stock));
  await order(page, potion, 3);
  // 3 × 7 gp = 21 gp; after 10% off, ceil(18.9) = 19 gp.
  await expect(page.getByTestId("order-total")).toHaveText("19 gp");
  const response = await submit(page);
  expect(response.status()).toBe(201);
  const receipt = await response.json();
  expect(receipt).toMatchObject({ status: "paid", total_gp: 19, quantity: 3 });
  await expect(page.getByTestId("receipt-total")).toHaveText(`${receipt.total_gp} gp`);
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - receipt.total_gp} gp`);
  await expect(stock).toHaveText(String(potion.stock - 3));
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(started);
});

test("воин не может купить свиток: ошибка показана, деньги и товар на месте", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const scroll = menu.find((row) => row.category === "scroll");
  await order(page, scroll, 1);
  const response = await submit(page);
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: "cannot_read_magic" });
  await expect(page.getByRole("alert")).toContainText("Свитки может покупать только маг");
  await expect(page.getByTestId("receipt-total")).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(hero);
  expect(await rows(request, MENU)).toContainEqual(scroll);
});

// Let PostgreSQL commit, then drop the first response before it reaches the page.
// The retry and any subsequent operations also hit the real API.
async function dropFirstReply(page, path, status) {
  const payloads = [];
  await page.route(path, async (route) => {
    payloads.push(route.request().postDataJSON());
    if (payloads.length !== 1) return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(status);
    await route.abort("connectionreset");
  });
  return payloads;
}

test("после потери чека повтор возвращает одну покупку и одно списание", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "rogue");
  const potion = menu.find((row) => row.category === "potion");
  const payloads = await dropFirstReply(page, ORDERS, 201);
  await order(page, potion, 1);
  await page.getByTestId("order-submit").click();
  await expect(page.getByTestId("retry")).toBeVisible();
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await page.getByTestId("retry").click();
  await expect(page.getByTestId("receipt-total")).toHaveText(`${potion.price_gp} gp`);
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - potion.price_gp} gp`);
  await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock - 1));
  expect(payloads).toHaveLength(2);
  expect(payloads[0].idempotency_key).toBeTruthy();
  expect(payloads[1]).toEqual(payloads[0]);
});

test("повтор сдачи лута не удваивает золото, новая сдача получает новый ключ", async ({ page, request }) => {
  const { hero } = await serve(page, request, "fighter");
  const payloads = await dropFirstReply(page, `${HEROES}/${hero.id}/loot`, 200);
  const earn = async () => {
    await page.getByTestId("loot-amount").fill("11");
    await page.getByTestId("loot-submit").click();
  };
  await earn();
  await expect(page.getByTestId("retry")).toBeVisible();
  await expect(page.getByTestId("loot-submit")).toBeDisabled();
  await page.getByTestId("retry").click();
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 11} gp`);
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  await earn();
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 22} gp`);
  expect(payloads).toHaveLength(3);
  expect(payloads[2].idempotency_key).not.toEqual(payloads[0].idempotency_key);
  expect(await rows(request, HEROES)).toContainEqual({ ...hero, gold_pieces: hero.gold_pieces + 22 });
});

test("чужая покупка меняет остаток: после 409 меню обновляется", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const potion = menu.find((row) => row.category === "potion");
  const other = (await rows(request, HEROES)).find((row) => row.id !== hero.id);
  await order(page, potion, potion.stock);

  // The other customer takes one unit after we have filled the form.
  const competing = await request.post(ORDERS, {
    data: { idempotency_key: crypto.randomUUID(), adventurer_id: other.id, item_id: potion.id, quantity: 1 },
  });
  expect(competing.status()).toBe(201);
  const response = await submit(page);
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({ error: "out_of_stock" });
  await expect(page.getByRole("alert")).toContainText("На складе уже нет");
  await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock - 1));
  expect(await rows(request, HEROES)).toContainEqual(hero);
});
