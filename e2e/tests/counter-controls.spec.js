import { expect, test } from "@playwright/test";

const MENU = "/api/v1/menu";
const HEROES = "/api/v1/adventurers";
const RESET = "/api/v1/demo/reset";

test("первый успешный список выбирает доступный товар; ручной выбор сохраняется и не подменяется", async ({ page, request }) => {
  const [rosterReply, stockReply] = await Promise.all([request.get(HEROES), request.get(MENU)]);
  const roster = await rosterReply.json();
  const stock = await stockReply.json();
  const fighter = roster.find(hero => hero.character_class === "fighter");
  const wizard = roster.find(hero => hero.character_class === "wizard");
  const scroll = stock.find(item => item.category === "scroll");
  const affordable = stock.find(item => item.category !== "scroll" && item.price_gp <= fighter.gold_pieces);
  const expensive = { ...affordable, id: 9201, name: "Дорогая проверочная покупка", price_gp: fighter.gold_pieces + 1 };
  const full = [scroll, expensive, affordable, ...stock.filter(item => item.id !== affordable.id && item.id !== scroll.id)];
  let menu = full;
  let loads = 0;
  let writes = 0;
  page.on("request", req => { if (req.method() === "POST") writes += 1; });

  await page.route(HEROES, route => route.fulfill({ json: [fighter, ...roster.filter(hero => hero.id !== fighter.id)] }));
  await page.route(MENU, route => {
    loads += 1;
    return loads === 1 ? route.fulfill({ status: 503, json: { error: "temporary" } }) : route.fulfill({ json: menu });
  });
  const shopper = page.getByRole("region", { name: "Гость таверны" });
  const select = shopper.getByRole("combobox", { name: "Гость таверны" });
  const selected = page.locator('.inventory [aria-pressed="true"]');
  const checkout = page.getByRole("region", { name: "Расчёт покупки" });
  const qty = page.getByTestId("order-quantity");
  const refresh = page.getByRole("button", { name: "Обновить склад и баланс" });

  await page.goto("/");
  const failure = page.getByTestId("global-notice");
  await expect(failure).toBeVisible();
  await expect(selected).toHaveCount(0);
  await failure.getByRole("button", { name: "Обновить список" }).click();
  await expect(select).toHaveValue(String(fighter.id));
  await expect(select.locator("option:checked")).toHaveText(/Воин/);
  await expect(selected).toHaveAttribute("data-testid", "item-" + affordable.id);
  await expect(qty).toHaveValue("1");
  await expect(page.getByTestId("order-submit")).toBeEnabled();

  await select.selectOption(String(wizard.id));
  await page.getByTestId("item-" + scroll.id).click();
  await qty.fill("2");
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(selected).toHaveAttribute("data-testid", "item-" + scroll.id);
  await expect(qty).toHaveValue("2");

  menu = full.filter(item => item.id !== scroll.id);
  await refresh.click();
  await expect(selected).toHaveCount(0);
  await expect(checkout).toContainText("Выберите товар на складе.");
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  menu = full;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(selected).toHaveCount(0);
  expect(writes).toBe(0);
});

test("нет разрешения на сброс и пустой склад: скрытый сброс, без автопокупки", async ({ page }) => {
  await page.route(RESET, route => route.fulfill({ json: { enabled: false } }));
  await page.route(MENU, route => route.fulfill({ json: [] }));
  const writes = [];
  page.on("request", req => { if (req.method() === "POST") writes.push(req.url()); });
  await page.goto("/");
  await expect(page.getByText("Склад пуст.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("demo-reset-trigger")).toHaveCount(0);
  await expect(page.getByTestId("order-submit")).toBeDisabled();
  await expect(page.locator('.inventory [aria-pressed="true"]')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("сброс в шапке: отмена, тот же запрос после потери ответа и восстановленный выбор", async ({ page, request }, info) => {
  const target = new URL(info.project.use.baseURL);
  expect(target.protocol).toBe("http:");
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
  await page.setViewportSize({ width: 390, height: 844 });
  const [rosterReply, stockReply] = await Promise.all([request.get(HEROES), request.get(MENU)]);
  const [fighter, wizard] = await rosterReply.json();
  const scroll = (await stockReply.json()).find(item => item.category === "scroll");
  const attempts = [];
  await page.route(RESET, async route => {
    if (route.request().method() !== "POST") return route.continue();
    attempts.push(route.request().postDataJSON());
    if (attempts.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort("connectionreset");
  });

  await page.goto("/");
  const hero = page.getByTestId("hero-select");
  const selected = page.locator('.inventory [aria-pressed="true"]');
  await expect(selected).toBeVisible();
  const original = await selected.getAttribute("data-testid");
  await hero.selectOption(String(wizard.id));
  await page.getByTestId("item-" + scroll.id).click();
  await page.getByTestId("order-quantity").fill("2");

  const header = page.getByRole("banner");
  const reset = header.getByRole("button", { name: "Сбросить", exact: true });
  const trace = header.getByTestId("trace-trigger");
  await trace.click();
  const sidebar = page.getByTestId("trace-panel");
  await expect(sidebar).toBeVisible();
  await reset.click();
  const dialog = page.getByRole("dialog", { name: "Сбросить демо?" });
  const cancel = dialog.getByTestId("demo-reset-cancel");
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(dialog).not.toBeVisible();
  await expect(reset).toBeFocused();
  expect(attempts).toEqual([]);
  await expect(selected).toHaveAttribute("data-testid", "item-" + scroll.id);

  await reset.click();
  await dialog.getByTestId("demo-reset-confirm").click();
  await expect(dialog.getByTestId("demo-reset-retry")).toBeVisible();
  await expect(selected).toHaveAttribute("data-testid", "item-" + scroll.id);
  await cancel.click();
  await expect(dialog).not.toBeVisible();
  const retry = page.getByTestId("demo-reset-recovery").getByTestId("demo-reset-retry");
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(page.getByTestId("success-toast")).toContainText("Демо сброшено");
  await expect(reset).toBeFocused();
  await expect(sidebar).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  await expect(hero).toHaveValue(String(fighter.id));
  await expect(selected).toHaveAttribute("data-testid", original);
  await expect(page.getByTestId("order-quantity")).toHaveValue("1");
});
