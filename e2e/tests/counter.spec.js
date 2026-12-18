import { expect, test } from "@playwright/test";

const HEROES = "/api/v1/adventurers";
const MENU = "/api/v1/menu";
const ORDERS = "/api/v1/orders";

const activityLog = (page) => page.getByTestId("activity-log");
const entries = (page, kind) => activityLog(page).locator(`[data-testid^="activity-${kind}-"]`);
const receiptTotal = (page) => activityLog(page).getByTestId("receipt-total");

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
  await expect(page.getByTestId(`activity-order-${receipt.id}`).getByTestId("receipt-total")).toHaveText(`${receipt.total_gp} gp`);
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
  await expect(receiptTotal(page)).not.toBeVisible();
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
  await expect(page.getByTestId("order-notice").getByRole("alert")).toContainText("Свитки может покупать только маг");
  await expect(entries(page, "order")).toHaveCount(0);
  await expect(page.getByTestId("success-toast")).not.toBeVisible();
  await expect(receiptTotal(page)).not.toBeVisible();
  expect(await rows(request, HEROES)).toContainEqual(fighter);
  expect(await rows(request, MENU)).toContainEqual(scroll);
});

test("у проклятого Плута видна отметка, зелье заблокировано, факел доступен", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { hero, menu } = await serve(page, request, "rogue");
  const potion = menu.find((row) => row.category === "potion");
  const torch = menu.find((row) => row.category === "gear");
  const fighter = (await rows(request, HEROES)).find((row) => row.character_class === "fighter");
  const writes = observeWrites(page);
  const buy = page.getByTestId("order-submit");
  const badge = page.getByText("Проклят", { exact: true });

  expect(hero.is_cursed).toBe(true);
  await expect(badge).toBeVisible();
  await order(page, potion, 1);
  await expect(buy).toBeDisabled();
  await expect(page.getByTestId("order-validation")).toContainText("Проклятые герои не могут покупать зелья");
  await page.getByTestId("hero-select").selectOption(String(fighter.id));
  await expect(badge).not.toBeVisible();
  await expect(buy).toBeEnabled();
  await page.getByTestId("hero-select").selectOption(String(hero.id));
  await expect(badge).toBeVisible();
  await expect(buy).toBeDisabled();
  await order(page, torch, 1);
  await expect(buy).toBeEnabled();
  expect(writes).toEqual([]);
});

test("отказ в покупке зелья обновляет отметку и блокирует повторную оплату", async ({ page, request }) => {
  let stale = true;
  await changeShownHeroes(page, (rows) => stale
    ? rows.map((row) => row.character_class === "rogue" ? { ...row, is_cursed: false } : row)
    : rows);
  const { hero, menu } = await serve(page, request, "rogue");
  const potion = menu.find((row) => row.category === "potion");
  await order(page, potion, 1);
  await expect(page.getByTestId("order-submit")).toBeEnabled();

  stale = false;
  const response = await submit(page);
  expect(response.status()).toBe(403);
  expect(await response.json()).toMatchObject({ error: "cursed_no_potions" });
  await expect(page.getByTestId("order-notice").getByRole("alert")).toContainText("Проклятые герои не могут покупать зелья");
  await expect(page.getByText("Проклят", { exact: true })).toBeVisible();
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await expect(entries(page, "order")).toHaveCount(0);
  expect(await rows(request, HEROES)).toContainEqual(hero);
  expect(await rows(request, MENU)).toContainEqual(potion);
});

// Let PostgreSQL commit, then drop the first response before it reaches the page.
// The retry and any subsequent operations also hit the real API.
async function dropFirstReply(page, path, status, { first, repeat } = {}) {
  const payloads = [];
  await page.route(path, async (route) => {
    payloads.push(route.request().postDataJSON());
    if (payloads.length !== 1) {
      await repeat?.waiting;
      return route.continue();
    }
    const response = await route.fetch();
    expect(response.status()).toBe(status);
    await first?.waiting;
    await route.abort("connectionreset");
  });
  return payloads;
}

test("после потери чека повтор возвращает одну покупку и одно списание", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const potion = menu.find((row) => row.category === "potion");
  const gate = requestGate();
  const payloads = await dropFirstReply(page, ORDERS, 201, { repeat: gate });
  await order(page, potion, 1);
  const buy = page.getByTestId("order-submit");
  await buy.click();
  const retry = page.getByTestId("retry");
  await expect(retry).toBeVisible();
  await expect(entries(page, "order")).toHaveCount(0);
  await expect(buy).toBeDisabled();
  const before = await retry.boundingBox();
  await retry.click();
  try {
    await expectOnlyActionBusy(page, retry, "Повторить покупку", before);
    await expect(retry).toBeFocused();
    await expect(buy).not.toHaveAttribute("aria-busy", "true");
    await expect(entries(page, "order")).toHaveCount(0);
  } finally {
    gate.release();
  }
  await expect(entries(page, "order")).toHaveCount(1);
  await expect(receiptTotal(page)).toHaveText(`${potion.price_gp} gp`);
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
  await expect(entries(page, "loot")).toHaveCount(0);
  await expect(page.getByTestId("loot-submit")).toBeDisabled();
  await page.getByTestId("retry").click();
  await expect(entries(page, "loot")).toHaveCount(1);
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 11} gp`);
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toEqual(payloads[0]);
  await earn();
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 22} gp`);
  await expect(entries(page, "loot")).toHaveCount(2);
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
  await expect(receiptTotal(page)).not.toBeVisible();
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
  await expect(receiptTotal(page)).not.toBeVisible();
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


function requestGate() {
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  return { waiting, release };
}

async function expectOnlyActionBusy(page, button, name, size) {
  await expect(button).toHaveAccessibleName(name);
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(button).toBeDisabled();
  await expect(button.locator("[data-async-spinner]")).toHaveAttribute("aria-hidden", "true");
  await expect(page.locator("button [data-async-spinner]")).toHaveCount(1);
  await expect(page.getByText(/Операция выполняется/)).not.toBeVisible();
  expect(size).not.toBeNull();
  const during = await button.boundingBox();
  expect(during?.width).toBeCloseTo(size.width, 0);
  expect(during?.height).toBeCloseTo(size.height, 0);
}

async function expectFormsLocked(page) {
  for (const id of ["order-submit", "loot-submit", "order-quantity", "loot-amount", "hero-select"]) {
    await expect(page.getByTestId(id)).toBeDisabled();
  }
}

test.describe("отклик кнопок при медленном ответе", () => {
  test("на широком экране только зачисление показывает загрузку; оба запроса нельзя повторить", async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { hero, menu } = await serve(page, request, "fighter");
    const potion = menu.find((row) => row.category === "potion");
    const path = `${HEROES}/${hero.id}/loot`;
    const gate = requestGate();
    await page.route(path, async (route) => {
      await gate.waiting;
      await route.continue();
    }, { times: 1 });
    const writes = observeWrites(page);
    const launched = page.waitForRequest(path);
    await order(page, potion, 1);
    const buy = page.getByTestId("order-submit");
    const credit = page.getByTestId("loot-submit");
    await expect(buy).toBeEnabled();
    await page.getByTestId("loot-amount").fill("3");
    await expect(credit).toBeEnabled();
    const before = await credit.boundingBox();
    await credit.click();
    try {
      await launched;
      await expectOnlyActionBusy(page, credit, "Зачислить", before);
      await expect(credit).toBeFocused();
      await expect(page.getByRole("status").filter({ hasText: "Зачисляем золото." })).toHaveCount(1);
      await expectFormsLocked(page);
      await expect(buy).not.toHaveAttribute("aria-busy", "true");
      await page.keyboard.press("Enter");
    } finally {
      gate.release();
    }
    await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces + 3} gp`);
    await expect(buy).toBeEnabled();
    await expect(credit).not.toHaveAttribute("aria-busy", "true");
    await expect(credit.locator("[data-async-spinner]")).toHaveCount(0);
    expect(writes).toEqual([path]);
  });

  test("на телефоне кнопка оплаты не меняет размер; лут и количество заблокированы", async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { hero, menu } = await serve(page, request, "wizard");
    const scroll = menu.find((row) => row.category === "scroll");
    const gate = requestGate();
    const writes = observeWrites(page);
    await page.route(ORDERS, async (route) => {
      await gate.waiting;
      await route.continue();
    }, { times: 1 });
    await page.getByTestId("loot-amount").fill("3");
    await order(page, scroll, 1);
    const buy = page.getByTestId("order-submit");
    const credit = page.getByTestId("loot-submit");
    await expect(credit).toBeEnabled();
    const before = await buy.boundingBox();
    const started = page.waitForRequest(ORDERS);
    await buy.click();
    try {
      await started;
      await expectOnlyActionBusy(page, buy, "Подтвердить покупку", before);
      await expect(buy).toBeFocused();
      await expect(page.getByRole("status").filter({ hasText: "Оплачиваем покупку." })).toHaveCount(1);
      await expectFormsLocked(page);
      await expect(credit).not.toHaveAttribute("aria-busy", "true");
      await expect(page.getByRole("button", { name: "Увеличить количество" })).toBeDisabled();
      expect(await buy.locator("[data-async-spinner] > span").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
      await page.keyboard.press("Space");
    } finally {
      gate.release();
    }
    await expect(entries(page, "order")).toHaveCount(1);
    await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - scroll.price_gp} gp`);
    await expect(page.getByTestId(`stock-${scroll.id}`)).toHaveText(String(scroll.stock - 1));
    await expect(credit).toBeEnabled();
    await expect(buy.locator("[data-async-spinner]")).toHaveCount(0);
    expect(writes).toEqual([ORDERS]);
  });
});

test("ручное обновление показывает спиннер, не очищает склад и не позволяет отправить форму", async ({ page, request }) => {
  const { hero, menu } = await serve(page, request, "fighter");
  const potion = menu.find((row) => row.category === "potion");
  const gate = requestGate();
  await page.route(MENU, async (route) => {
    await gate.waiting;
    await route.continue();
  }, { times: 1 });
  const button = page.getByRole("button", { name: "Обновить склад и баланс" });
  await order(page, potion, 1);
  await page.getByTestId("loot-amount").fill("3");
  const writes = observeWrites(page);
  const started = page.waitForRequest(MENU);
  const before = await button.boundingBox();
  await button.click();
  try {
    await started;
    await expectOnlyActionBusy(page, button, "Обновить склад и баланс", before);
    await expect(button).toBeFocused();
    await expectFormsLocked(page);
    await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock));
    await expect(page.getByText("Загружаем меню…", { exact: true })).not.toBeVisible();
  } finally {
    gate.release();
  }
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces} gp`);
  await expect(page.getByTestId("order-submit")).toBeEnabled();
  await expect(page.getByTestId("loot-submit")).toBeEnabled();
  expect(writes).toEqual([]);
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
    await expect(page.getByRole("combobox", { name: "Гость таверны" })).toBeEnabled();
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

  const { hero, menu } = await serve(page, request, "fighter");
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
    await expect(entries(page, "order")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("Ответ не получен");
    await expect(page.getByTestId("order-submit")).toBeDisabled();
    await page.getByTestId("retry").click();
    await expect(entries(page, "order")).toHaveCount(1);
    await expect(receiptTotal(page)).toHaveText(`${potion.price_gp} gp`);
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

test.describe("журнал операций на узком экране", () => {
  test.use({ viewport: { width: 320, height: 720 } });

  test("покупка и лут добавляются в один журнал, а уведомления не удлиняют форму и не забирают фокус", async ({ page, request }) => {
    const { hero, menu } = await serve(page, request, "fighter");
    const potion = menu.find((row) => row.category === "potion");
    const checkoutTitle = page.getByRole("heading", { name: "Расчёт покупки" });
    const checkout = page.locator("section").filter({ has: checkoutTitle });
    const journal = page.getByRole("region", { name: "Журнал операций" });
    const toast = page.getByTestId("success-toast");
    await order(page, potion, 2);
    const before = await checkout.boundingBox();
    expect(before).not.toBeNull();

    // Hold the real response briefly so we can place focus on the checkout
    // heading independently of the submit button that is disabled in flight.
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route(ORDERS, async (route) => {
      const confirmed = await route.fetch();
      await pending;
      await route.fulfill({ response: confirmed });
    }, { times: 1 });
    const requested = page.waitForRequest(ORDERS);
    const result = page.waitForResponse(ORDERS);
    await page.getByTestId("order-submit").click();
    try {
      await requested;
      await checkoutTitle.focus();
    } finally {
      release();
    }

    const orderResponse = await result;
    expect(orderResponse.status()).toBe(201);
    const orderReceipt = await orderResponse.json();
    await expect(toast.getByRole("status")).toContainText("Оплачено");
    const orderRow = journal.getByTestId(`activity-order-${orderReceipt.id}`);
    await expect(orderRow).toContainText(hero.name);
    await expect(orderRow).toContainText(potion.name);
    await expect(orderRow.getByTestId("receipt-total")).toHaveText("14 gp");
    await expect(checkout.getByTestId("receipt-total")).toHaveCount(0);
    expect((await checkout.boundingBox()).height).toBeLessThanOrEqual(before.height + 2);
    await expect(checkoutTitle).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await toast.getByRole("button", { name: "Закрыть уведомление" }).click();
    await expect(toast).not.toBeVisible();
    await expect(orderRow).toBeVisible();

    const added = 7;
    await page.getByTestId("loot-amount").fill(String(added));
    const lootResult = page.waitForResponse(`${HEROES}/${hero.id}/loot`);
    await page.getByTestId("loot-submit").click();
    const lootResponse = await lootResult;
    expect(lootResponse.status()).toBe(200);
    const lootReceipt = await lootResponse.json();
    await expect(toast.getByRole("status")).toContainText(`${hero.name}: начислено ${added} gp.`);
    const lootRow = journal.getByTestId(`activity-loot-${lootReceipt.id}`);
    await expect(lootRow).toContainText(hero.name);
    await expect(lootRow.getByTestId("loot-receipt-total")).toContainText(`${added} gp`);
    const rows = journal.locator('[data-testid^="activity-order-"], [data-testid^="activity-loot-"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute("data-testid", `activity-loot-${lootReceipt.id}`);
    await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - orderReceipt.total_gp + added} gp`);
    await expect(page.getByTestId(`stock-${potion.id}`)).toHaveText(String(potion.stock - 2));
    await expect(toast).not.toBeVisible({ timeout: 9000 });
    await expect(orderRow).toBeVisible();
    await expect(lootRow).toBeVisible();
  });
});


test.describe("быстрый расчёт с телефона", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });

  test("касса показывает текущий баланс и остаток; для следующего товара количество начинается с единицы", async ({ page, request }) => {
    const { hero, menu } = await serve(page, request, "fighter");
    const potion = menu.find((row) => row.category === "potion");
    const torch = menu.find((row) => row.category === "gear");
    const checkout = page.getByRole("region", { name: "Расчёт покупки" });
    const quantity = checkout.getByTestId("order-quantity");
    const pay = checkout.getByTestId("order-submit");
    const plus = checkout.getByRole("button", { name: "Увеличить количество" });

    await page.getByTestId(`item-${potion.id}`).tap();
    await expect(pay).toBeInViewport({ ratio: 0.9 });
    const checkoutBuyer = checkout.getByTestId("checkout-buyer");
    const checkoutStock = checkout.getByTestId("checkout-stock");
    await expect(checkoutBuyer).toHaveText(`${hero.name} · ${hero.gold_pieces} gp`);
    await expect(checkoutBuyer).toBeInViewport();
    await expect(checkoutStock).toHaveText(`В наличии ${potion.stock} · ${potion.price_gp} gp/шт.`);
    await expect(checkoutStock).toBeInViewport();
    await plus.tap();
    await plus.tap();
    await expect(quantity).toHaveValue("3");
    await expect(checkout.getByTestId("order-total")).toHaveText("19 gp");

    async function payOnPhone() {
      const result = page.waitForResponse((response) =>
        new URL(response.url()).pathname === ORDERS && response.request().method() === "POST",
      );
      await pay.tap();
      const response = await result;
      expect(response.status()).toBe(201);
      return response.json();
    }

    const order = await payOnPhone();
    expect(order.total_gp).toBe(19);
    await expect(checkoutBuyer).toHaveText(`${hero.name} · ${hero.gold_pieces - 19} gp`);
    await expect(checkoutBuyer).toBeInViewport();
    await expect(checkoutStock).toHaveText(`В наличии ${potion.stock - 3} · ${potion.price_gp} gp/шт.`);
    await expect(checkoutStock).toBeInViewport();
    await expect(activityLog(page).getByTestId(`activity-order-${order.id}`)).toContainText(potion.name);

    await checkout.getByRole("button", { name: "К товарам" }).tap();
    await expect(page.getByTestId(`item-${potion.id}`)).toBeFocused();
    await expect(page.getByTestId(`item-${potion.id}`)).toBeInViewport();

    await page.getByTestId(`item-${torch.id}`).tap();
    await expect(pay).toBeInViewport({ ratio: 0.9 });
    await expect(quantity).toHaveValue("1");
    await expect(checkout.getByTestId("order-total")).toHaveText(`${torch.price_gp} gp`);
    const last = await payOnPhone();
    expect(last.quantity).toBe(1);
    expect(last.item_id).toBe(torch.id);
    await expect(page.getByTestId(`item-${torch.id}`)).toHaveCount(0);
    await expect(pay).toBeDisabled();
    await expect(entries(page, "order")).toHaveCount(2);
    expect((await rows(request, HEROES)).find((row) => row.id === hero.id).gold_pieces).toBe(hero.gold_pieces - 19 - torch.price_gp);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});

test("сброс демо: отмена ничего не меняет, подтверждённый повтор восстанавливает склад и очищает журнал", async ({ page, request }, info) => {
  // Irreversible demo resets must never be attempted on a public target.
  const baseURL = new URL(info.project.use.baseURL);
  expect(baseURL.protocol).toBe("http:");
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(baseURL.hostname);
  const resetPath = "/api/v1/demo/reset";
  const capability = await request.get(resetPath);
  await expect(capability).toBeOK();
  expect(await capability.json()).toEqual({ enabled: true });

  const { hero, menu } = await serve(page, request, "fighter");
  const potion = menu.find((row) => row.category === "potion");
  await order(page, potion, 1);
  const buy = await submit(page);
  expect(buy.status()).toBe(201);
  await expect(entries(page, "order")).toHaveCount(1);

  await page.getByTestId("loot-amount").fill("5");
  const credited = page.waitForResponse(`${HEROES}/${hero.id}/loot`);
  await page.getByTestId("loot-submit").click();
  expect((await credited).status()).toBe(200);
  await expect(entries(page, "loot")).toHaveCount(1);
  const beforeHeroes = await rows(request, HEROES);
  const beforeStock = await rows(request, MENU);

  const trigger = page.getByTestId("demo-reset-trigger");
  const modal = page.getByRole("dialog");
  const writes = observeWrites(page);
  await trigger.click();
  await expect(modal).toBeVisible();
  await modal.getByTestId("demo-reset-cancel").click();
  await expect(modal).not.toBeVisible();
  expect(await rows(request, HEROES)).toEqual(beforeHeroes);
  expect(await rows(request, MENU)).toEqual(beforeStock);
  await expect(entries(page, "order")).toHaveCount(1);
  await expect(entries(page, "loot")).toHaveCount(1);
  expect(writes).toEqual([]);

  const first = requestGate();
  const repeat = requestGate();
  const payloads = await dropFirstReply(page, resetPath, 200, { first, repeat });
  await trigger.click();
  const confirm = modal.getByTestId("demo-reset-confirm");
  const confirmBefore = await confirm.boundingBox();
  await confirm.click();
  try {
    await expect(modal).toBeVisible();
    await expectOnlyActionBusy(page, confirm, "Сбросить демо", confirmBefore);
    await expect(confirm).toBeFocused();
    await expect(modal.getByTestId("demo-reset-cancel")).toBeDisabled();
  } finally {
    first.release();
  }
  const retry = page.getByTestId("demo-reset-retry");
  await expect(retry).toBeVisible();
  await expect(entries(page, "order")).toHaveCount(1);
  await expect(entries(page, "loot")).toHaveCount(1);

  const restored = page.waitForResponse((response) =>
    new URL(response.url()).pathname === resetPath && response.request().method() === "POST"
  );
  const retryBefore = await retry.boundingBox();
  await retry.click();
  try {
    await expect(modal).toBeVisible();
    await expectOnlyActionBusy(page, retry, "Повторить сброс", retryBefore);
    await expect(retry).toBeFocused();
  } finally {
    repeat.release();
  }
  const response = await restored;
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "reset", adventurers: 3, items: 3 });
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toMatchObject({ confirm: "RESET" });
  expect(payloads[0].idempotency_key).toBeTruthy();
  expect(payloads[1]).toEqual(payloads[0]);
  expect(writes).toEqual([resetPath, resetPath]);

  await expect(page.getByTestId("success-toast").getByRole("status")).toContainText(/сброш|восстанов/i);
  await expect(modal).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(entries(page, "order")).toHaveCount(0);
  await expect(entries(page, "loot")).toHaveCount(0);
  await expect(page.getByTestId("hero-balance")).toHaveText("100 gp");
  await expect(page.getByTestId("stock-1")).toHaveText("12");
  await expect(page.getByTestId("stock-2")).toHaveText("5");
  await expect(page.getByTestId("stock-3")).toHaveText("1");
  expect((await rows(request, HEROES)).map(({ id, gold_pieces }) => [id, gold_pieces])).toEqual([[1, 100], [2, 120], [3, 70]]);
  expect((await rows(request, MENU)).map(({ id, stock }) => [id, stock])).toEqual([[1, 12], [2, 5], [3, 1]]);
});

test("пустая сумма лута при потере фокуса нейтральна, валидная сумма зачисляется", async ({ page, request }) => {
  const { hero } = await serve(page, request, "fighter");
  const amount = page.getByTestId("loot-amount");
  const submitLoot = page.getByTestId("loot-submit");
  const issue = page.getByTestId("loot-validation");
  const writes = observeWrites(page);

  async function expectNeutral() {
    await expect(amount).toHaveValue("");
    await expect(issue).toBeEmpty();
    await expect(amount).not.toHaveAttribute("aria-invalid", "true");
    await expect(submitLoot).toBeDisabled();
  }

  await amount.focus();
  await amount.blur();
  await expectNeutral();

  for (const invalid of ["0", "2.5", "9007199254740992"]) {
    await amount.fill(invalid);
    await amount.blur();
    await expect(issue).toContainText("Введите положительное целое число монет.");
    await expect(amount).toHaveAttribute("aria-invalid", "true");
    await expect(submitLoot).toBeDisabled();
    await amount.fill("");
    await amount.blur();
    await expectNeutral();
  }

  // A native numeric input normalizes whitespace to empty before React sees it.
  await amount.fill("0");
  await amount.evaluate((input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, " \t ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await amount.blur();
  await expectNeutral();

  // An explicit submit still runs the guard even if called without its button.
  await amount.evaluate((input) => input.form.requestSubmit());
  await expect(issue).toContainText("Введите положительное целое число монет.");
  expect(writes).toEqual([]);

  await amount.fill("3");
  await amount.blur();
  await expect(issue).toBeEmpty();
  await expect(submitLoot).toBeEnabled();
  const path = HEROES + "/" + hero.id + "/loot";
  const receipt = page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === "POST",
  );
  await submitLoot.click();
  const response = await receipt;
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({ gold_earned: 3, gold_pieces: hero.gold_pieces + 3 });
  await expect(page.getByTestId("hero-balance")).toHaveText(String(hero.gold_pieces + 3) + " gp");
  await expectNeutral();
  expect(writes).toEqual([path]);
});
