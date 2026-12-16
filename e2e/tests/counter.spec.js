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

function observeWrites(page) {
  const requests = [];
  page.on("request", (request) => {
    if (request.method() === "POST") requests.push(new URL(request.url()).pathname);
  });
  return requests;
}

async function changeShownHeroes(page, alter) {
  // Alter only the roster shown to the browser; real orders still hit PostgreSQL.
  await page.route(HEROES, async (route) => {
    const response = await route.fetch();
    const heroes = await response.json();
    await route.fulfill({ response, json: alter(heroes) });
  });
}

test("воину показан запрет на свиток до отправки, деньги и товар на месте", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const writes = observeWrites(page);
  const scroll = menu.find((row) => row.category === "scroll");
  await order(page, scroll, 1);
  await expect(page.getByTestId("order-validation")).toContainText("Свитки может покупать только маг");
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await expect(page.getByTestId("receipt-total")).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(hero);
  expect(await rows(request, MENU)).toContainEqual(scroll);
  expect(writes).toEqual([]);
});

test("неверный класс в показанных данных не отменяет серверный запрет на свиток", async ({ page, request }) => {
  const fighter = (await rows(request, HEROES)).find((row) => row.character_class === "fighter");
  await changeShownHeroes(page, (rows) => rows.map((row) =>
    row.id === fighter.id ? { ...row, character_class: "wizard" } : row));
  const { menu } = await serve(page, request, "fighter");
  const scroll = menu.find((row) => row.category === "scroll");
  await order(page, scroll, 1);
  const response = await submit(page);
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: "cannot_read_magic" });
  await expect(page.getByRole("alert")).toContainText("Свитки может покупать только маг");
  await expect(page.getByTestId("receipt-total")).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(fighter);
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
  await expect(page.getByTestId("order-notice").getByRole("alert")).toContainText("На складе уже нет");
  await expect(page.getByTestId("loot-notice").getByRole("alert")).not.toBeVisible();
  await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock - 1));
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  expect(await rows(request, HEROES)).toContainEqual(hero);
});

test("недостаток золота показан до отправки и не меняет ни баланс, ни запас", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "wizard");
  const writes = observeWrites(page);
  const scroll = menu.find((row) => row.category === "scroll");
  await order(page, scroll, scroll.stock);
  const total = scroll.price_gp * scroll.stock;
  const price = scroll.stock >= 3 ? Math.ceil(total * 9 / 10) : total;
  expect(price).toBeGreaterThan(hero.gold_pieces);
  const issue = page.getByTestId("order-validation");
  await expect(issue).toContainText("не хватает золота");
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await issue.getByRole("button", { name: "Перейти к сдаче лута" }).click();
  await expect(page.getByTestId("loot-amount")).toBeFocused();
  await expect(page.getByTestId("receipt-total")).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(hero);
  expect(await rows(request, MENU)).toContainEqual(scroll);
  expect(writes).toEqual([]);
});

test("завышенный остаток кошелька в интерфейсе не отменяет серверную проверку", async ({ page, request }) => {
  const wizard = (await rows(request, HEROES)).find((row) => row.character_class === "wizard");
  const shownBalance = 1000;
  await changeShownHeroes(page, (rows) => rows.map((row) =>
    row.id === wizard.id ? { ...row, gold_pieces: shownBalance } : row));
  const menu = await rows(request, MENU);
  await page.goto("/");
  await page.getByTestId("hero-select").selectOption(String(wizard.id));
  await expect(page.getByTestId("hero-balance")).toHaveText(`${shownBalance} gp`);
  const scroll = menu.find((row) => row.category === "scroll");
  await order(page, scroll, scroll.stock);
  const response = await submit(page);
  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({ error: "not_enough_gold" });
  await expect(page.getByTestId("order-notice").getByRole("alert")).toContainText("не хватает золота");
  await expect(page.getByTestId("loot-notice").getByRole("alert")).not.toBeVisible();
  await expect(page.getByTestId("receipt-total")).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(wizard);
  expect(await rows(request, MENU)).toContainEqual(scroll);
});

test("недопустимые количество, остаток и сумма лута блокируются до POST", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const writes = observeWrites(page);
  const potion = menu.find((row) => row.category === "potion");

  for (const invalid of ["0", "1.5", "9007199254740992"]) {
    await order(page, potion, invalid);
    await expect(page.getByTestId("order-submit")).toBeDisabled();
    await expect(page.getByTestId("order-validation")).toContainText(/целое|количество|число/i);
  }
  await order(page, potion, potion.stock + 1);
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await expect(page.getByTestId("order-validation")).toContainText(/склад|остат|доступн/i);

  await order(page, potion, 1);
  await expect(page.getByTestId("order-submit")).toBeEnabled();

  for (const invalid of ["0", "-1", "2.5", "9007199254740992"]) {
    await page.getByTestId("loot-amount").fill(invalid);
    await expect(page.getByTestId("loot-submit")).toBeDisabled();
    await expect(page.getByTestId("loot-validation")).toContainText(/целое|золото|число|значение/i);
  }
  await page.getByTestId("loot-amount").fill("3");
  await expect(page.getByTestId("loot-submit")).toBeEnabled();
  expect(await rows(request, HEROES)).toContainEqual(hero);
  expect(await rows(request, MENU)).toContainEqual(potion);
  expect(writes).toEqual([]);
});

test("пока запрос выполняется, обе формы не позволяют повторную отправку", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const potion = menu.find((row) => row.category === "potion");
  const path = `${HEROES}/${hero.id}/loot`;
  let release;
  const paused = new Promise((resolve) => { release = resolve; });
  await page.route(path, async (route) => {
    await paused;
    await route.continue();
  });
  const launched = page.waitForRequest((request) => new URL(request.url()).pathname === path);
  await order(page, potion, 1);
  await expect(page.getByTestId("order-submit")).toBeEnabled();
  await page.getByTestId("loot-amount").fill("3");
  await page.getByTestId("loot-submit").click();
  try {
    await launched;
    await expect(page.getByText("Операция выполняется…", { exact: true })).toBeVisible();
    await expect(page.getByTestId("order-submit")).toBeDisabled();
    await expect(page.getByTestId("loot-submit")).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 3} gp`);
  await expect(page.getByTestId("order-submit")).toBeEnabled();
});

test.describe("узкий экран", () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test("пустой склад обозначен, после обновления меню снова доступно", async ({ page, request }) => {
    // Simulate one empty observation without exhausting the shared test fixture.
    await page.route(MENU, (route) => route.fulfill({ json: [] }), { times: 1 });
    const [availableItem] = await rows(request, MENU);
    await page.goto("/");
    await expect(page.getByText("Склад пуст.", { exact: true })).toBeVisible();
    await expect(page.getByTestId("order-submit")).toBeDisabled();
    await expect(page.getByLabel("Выберите героя")).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.getByRole("button", { name: "Обновить склад и баланс", exact: true }).click();
    await expect(page.getByTestId(`item-${availableItem.id}`)).toBeVisible();
    await expect(page.getByText("Склад пуст.", { exact: true })).not.toBeVisible();
  });

  test("ошибки принадлежат своим формам; подсказка к свитку переводит фокус к выбору героя", async ({ page, request }) => {
    const { menu } = await serve(page, request, "fighter");
    const writes = observeWrites(page);
    const scroll = menu.find((row) => row.category === "scroll");
    await order(page, scroll, 1);
    const orderIssue = page.getByTestId("order-validation");
    const lootIssue = page.getByTestId("loot-validation");
    const lootAmount = page.getByTestId("loot-amount");
    await lootAmount.fill("0");
    await expect(lootIssue).toContainText(/целое число монет/i);
    await expect(lootAmount).toHaveAttribute("aria-invalid", "true");
    await expect(lootAmount).toHaveAccessibleDescription(/целое число монет/i);
    await expect(orderIssue).toContainText("Свитки может покупать только маг");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await orderIssue.getByRole("button", { name: "Выбрать мага" }).click();
    await expect(page.getByTestId("hero-select")).toBeFocused();
    const mage = (await rows(request, HEROES)).find((row) => row.character_class === "wizard");
    await page.getByTestId("hero-select").selectOption(String(mage.id));
    await expect(orderIssue).not.toContainText("Свитки может покупать только маг");
    await expect(page.getByTestId("order-submit")).toBeEnabled();
    await expect(page.getByTestId("loot-submit")).toBeDisabled();
    await expect(lootIssue).toContainText(/целое число монет/i);
    expect(writes).toEqual([]);
  });
});

test("тайм-аут после записи на сервере оставляет тот же заказ для безопасного повтора", async ({ page, request }) => {
  // Shorten only the first order deadline in this page, not production
  // timeouts, GET calls, or the real browser abort mechanism.
  await page.addInitScript(() => {
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    let shorten = true;
    AbortSignal.timeout = (milliseconds) => {
      if (milliseconds !== 15000 || !shorten) return nativeTimeout(milliseconds);
      shorten = false;
      return nativeTimeout(1000);
    };
  });

  const { hero, menu } = await serve(page, request, "rogue");
  const potion = menu.find((row) => row.category === "potion");
  const payloads = [];
  let release;
  let committed;
  const withheld = new Promise((resolve) => { release = resolve; });
  const firstStatus = new Promise((resolve) => { committed = resolve; });
  await page.route(ORDERS, async (route) => {
    payloads.push(route.request().postDataJSON());
    if (payloads.length !== 1) return route.continue();
    try {
      const response = await route.fetch();
      committed(response.status());
      await withheld;
    } catch (error) {
      committed(String(error));
    } finally {
      // The browser has already aborted its fetch by the time the test releases this.
      await route.abort().catch(() => {});
    }
  });

  await order(page, potion, 1);
  await page.getByTestId("order-submit").click();
  try {
    expect(await firstStatus).toBe(201);
    await expect(page.getByTestId("retry")).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole("alert")).toContainText("Ответ не получен");
    await expect(page.getByTestId("order-submit")).toBeDisabled();
    await page.getByTestId("retry").click();
    await expect(page.getByTestId("receipt-total")).toHaveText(`${potion.price_gp} gp`);
    await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - potion.price_gp} gp`);
    await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock - 1));
    expect(payloads).toHaveLength(2);
    expect(payloads[0].idempotency_key).toBeTruthy();
    expect(payloads[1]).toEqual(payloads[0]);
  } finally {
    release();
  }
});

test("первая загрузка показывает ожидание и позволяет повторить чтение после ошибки", async ({ page, request }) => {
  const [availableItem] = await rows(request, MENU);
  let release;
  const paused = new Promise((resolve) => { release = resolve; });
  await page.route(MENU, async (route) => {
    await paused;
    await route.fulfill({ status: 503, json: { error: "temporary_unavailable" } });
  }, { times: 1 });

  const writes = observeWrites(page);
  await page.goto("/");
  try {
    await expect(page.getByText("Загружаем меню…", { exact: true })).toBeVisible();
    await expect(page.getByText("Склад пуст.", { exact: true })).not.toBeVisible();
  } finally {
    release();
  }
  const notice = page.getByTestId("global-notice");
  await expect(notice.getByRole("alert")).toContainText(/не удалось/i);
  await expect(page.getByText("Склад пуст.", { exact: true })).not.toBeVisible();
  const recovered = page.waitForResponse((response) =>
    new URL(response.url()).pathname === MENU && response.ok()
  );
  await notice.getByRole("button", { name: "Обновить список" }).click();
  await recovered;
  await expect(page.getByTestId(`item-${availableItem.id}`)).toBeVisible();
  await expect(notice.getByRole("alert")).not.toBeVisible();
  expect(writes).toEqual([]);
});
