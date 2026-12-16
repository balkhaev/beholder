import { expect, test } from "@playwright/test";

const MENU = "/api/v1/menu";
const HEROES = "/api/v1/adventurers";
const ORDERS = "/api/v1/orders";
const parentId = /^00-(?!0{32}-)([a-f0-9]{32})-(?!0{16}-)[a-f0-9]{16}-01$/;
const serverId = /^(?!0{32}$)[a-f0-9]{32}$/;
const traceRows = (page, kind) => page.locator(`[data-testid="trace-entry"][data-kind="${kind}"]`);

test("trace panel preserves focus and shows actual browser, API and database timing", async ({ page }) => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  await page.route(MENU, async route => {
    await waiting;
    await route.continue();
  });
  const result = page.waitForResponse(MENU);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Диагностика запросов" });
  const panel = page.getByRole("complementary", { name: "Диагностика запросов" });
  await trigger.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("trace-close")).toBeFocused();
  await expect(page.getByTestId("hero-select")).toBeVisible();
  const request = traceRows(page, "menu");
  try {
    await request.click();
    await expect(request).toHaveAttribute("data-outcome", "pending");
    await expect(panel.getByTestId("trace-timing-app")).toHaveText("Ожидаем");
  } finally {
    release();
  }
  const response = await result;
  const parent = (await response.request().allHeaders()).traceparent;
  const traceId = parent.match(parentId)?.[1];
  expect(traceId).toBeTruthy();
  expect(await response.headerValue("x-trace-id")).toBe(traceId);
  await expect(request).toHaveAttribute("data-outcome", "ok");
  await expect(panel.getByTestId("trace-id")).toHaveText(traceId);
  const proof = panel.getByTestId("trace-progression");
  await expect(proof.getByTestId("trace-hop-browser")).toHaveText(/HTTP 200/);
  const proxy = await response.headerValue("x-beholder-proxy");
  await expect(proof.getByTestId("trace-hop-nginx")).toHaveAttribute("data-evidence", proxy === "nginx" ? "observed" : "unknown");
  const upstream = await response.headerValue("x-upstream-status");
  if (proxy === "nginx" && upstream) await expect(proof.getByTestId("trace-hop-nginx")).toContainText("HTTP " + upstream);
  await expect(proof.getByTestId("trace-hop-hono")).toHaveAttribute("data-evidence", "observed");
  await expect(proof.getByTestId("trace-hop-postgres")).toHaveAttribute("data-evidence", "observed");
  await expect(panel.getByTestId("trace-flow-result")).toContainText("Данные получены");
  const step = panel.getByTestId("trace-db-steps").getByTestId("trace-db-step");
  await expect(step).toHaveAttribute("data-operation", "pg.menu.list");
  await expect(step).toHaveAttribute("data-outcome", "ok");
  await panel.getByText("Замеры по слоям", { exact: true }).click();
  for (const layer of ["browser", "app", "pg"]) {
    await expect(panel.getByTestId("trace-timing-" + layer)).toHaveText(/\d.* (мс|с)$/);
  }
  for (const [layer, header] of [["edge", "x-edge-time"], ["upstream", "x-upstream-time"]]) {
    const value = await response.headerValue(header);
    await expect(panel.getByTestId("trace-timing-" + layer)).toHaveText(value && /^\d+(?:\.\d+)?$/.test(value) ? /\d.* (мс|с)$/ : "Нет данных");
  }
  await expect(panel.getByTestId("trace-copy-id")).toBeVisible();
  await panel.getByTestId("trace-clear").click();
  await expect(panel.getByTestId("trace-empty")).toBeVisible();
  await expect(panel.getByTestId("trace-close")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await expect(trigger).toBeFocused();
});

test("mobile order retry retains idempotency but has an independent trace", async ({ page, request }, info) => {
  const target = new URL(info.project.use.baseURL);
  expect(target.protocol).toBe("http:");
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);

  await page.setViewportSize({ width: 390, height: 844 });
  const [roster, stock] = await Promise.all([request.get(HEROES), request.get(MENU)]);
  const [hero] = await roster.json();
  const potion = (await stock.json()).find(item => item.category === "potion");
  const attempts = [];
  await page.route(ORDERS, async route => {
    const parent = (await route.request().allHeaders()).traceparent;
    attempts.push({ parent, body: route.request().postDataJSON() });
    if (attempts.length !== 1) return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await page.goto("/");
  await page.getByTestId("hero-select").selectOption(String(hero.id));
  await page.getByTestId(`item-${potion.id}`).click();
  await page.getByTestId("order-submit").click();
  const retry = page.getByTestId("retry");
  await expect(retry).toBeVisible();
  const trigger = page.getByTestId("trace-trigger");
  const panel = page.getByTestId("trace-panel");
  await trigger.click();
  const orders = traceRows(page, "order");
  await orders.click();
  await expect(orders).toHaveAttribute("data-outcome", "network-error");
  await expect(panel.getByTestId("trace-id")).toHaveText("Сервер не подтвердил");
  await expect(panel.getByTestId("trace-timing-app")).toHaveText("Нет данных");
  await expect(panel.getByTestId("trace-copy-id")).toHaveCount(0);
  await expect(panel.getByTestId("trace-hop-nginx")).toHaveAttribute("data-evidence", "unknown");
  await expect(panel.getByTestId("trace-hop-hono")).toHaveAttribute("data-evidence", "unknown");
  await panel.getByTestId("trace-filter-errors").click();
  await expect(panel.getByTestId("trace-entry")).toHaveCount(1);

  // The expanded dock remains open. Scroll the main content, then use its ordinary action.
  await retry.evaluate(element => element.scrollIntoView({ block: "center" }));
  const [retryBounds, dockBounds] = await Promise.all([retry.boundingBox(), panel.boundingBox()]);
  expect(retryBounds.y + retryBounds.height).toBeLessThan(dockBounds.y);
  await retry.click();
  await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - potion.price_gp} gp`);
  expect(attempts).toHaveLength(2);
  expect(attempts[1].body).toEqual(attempts[0].body);
  expect(attempts[1].parent).not.toBe(attempts[0].parent);
  await expect(page.getByTestId("success-toast")).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-collapsed", "false");
  await expect(orders).toHaveCount(1);
  await panel.getByRole("button", { name: /^Все/ }).click();
  const reports = panel.getByTestId("trace-entry");
  const refreshed = reports.filter({ hasText: "Остатки товаров" }).first();
  await refreshed.click();
  await expect(panel.getByTestId("trace-cause")).toHaveText("После запроса покупки");
  await expect(orders).toHaveCount(2);
  await orders.first().click();
  await expect(orders.first()).toHaveAttribute("data-outcome", "ok");
  await expect(panel.getByTestId("trace-id")).toHaveText(serverId);
  await expect(panel.getByTestId("trace-id")).toHaveText(attempts[1].parent.match(parentId)[1]);
  await expect(panel.getByTestId("trace-flow-replay")).toBeVisible();
  await expect(panel.getByTestId("trace-db-steps").locator('[data-operation="pg.receipt.lookup"]')).toBeVisible();
  await expect(panel).not.toContainText(attempts[1].body.idempotency_key);
  await expect(panel).not.toContainText(hero.name);
  await expect(panel).not.toContainText(potion.name);
  await expect(panel).not.toContainText("/api/v1");
  expect(await panel.evaluate(el => el.scrollWidth)).toBe(390);
  await panel.getByRole("button", { name: "Свернуть диагностику" }).click();
  await expect(panel).toHaveAttribute("data-collapsed", "true");
  await panel.getByRole("button", { name: "Развернуть диагностику" }).click();
  await expect(panel).toHaveAttribute("data-collapsed", "false");
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await expect(trigger).toBeFocused();
});
