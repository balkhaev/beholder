import { expect, test } from "@playwright/test";

const MENU = "/api/v1/menu";
const HEROES = "/api/v1/adventurers";
const ORDERS = "/api/v1/orders";

test("чек в журнале показывает именно попытки покупки и связанные обновления", async ({ page, request }, info) => {
  const target = new URL(info.project.use.baseURL);
  expect(target.protocol).toBe("http:");
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
  await page.setViewportSize({ width: 1440, height: 900 });

  const [roster, stock] = await Promise.all([request.get(HEROES), request.get(MENU)]);
  const [hero] = await roster.json();
  const potion = (await stock.json()).find(item => item.category === "potion");
  let attempts = 0;
  let idempotencyKey;
  await page.route(ORDERS, async route => {
    attempts++;
    const key = route.request().postDataJSON().idempotency_key;
    if (attempts > 1) {
      expect(key).toBe(idempotencyKey);
      return route.continue();
    }
    idempotencyKey = key;
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  });

  await page.goto("/");
  await page.getByTestId("hero-select").selectOption(String(hero.id));
  await page.getByTestId(`item-${potion.id}`).click();
  await page.getByTestId("order-submit").click();
  const retry = page.getByTestId("retry");
  await expect(retry).toBeVisible();
  const responsePromise = page.waitForResponse(resp => new URL(resp.url()).pathname === ORDERS && resp.status() === 201);
  await retry.click();
  const response = await responsePromise;
  const receipt = await response.json();
  const traceId = await response.headerValue("x-trace-id");

  const row = page.getByTestId(`activity-order-${receipt.id}`);
  const summary = row.getByTestId("activity-toggle");
  const detail = row.getByTestId("activity-detail");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(detail).toContainText(hero.name);
  await expect(detail).toContainText(potion.name);
  await expect(detail).toContainText(`${receipt.total_gp} gp`);
  const links = detail.getByTestId("activity-trace-link");
  await expect(links).toHaveCount(4);
  await expect(links.first()).toHaveAttribute("data-outcome", "network-error");
  await expect(links.nth(1)).toHaveAttribute("data-kind", "order");
  await expect(links.nth(1)).toHaveAttribute("data-outcome", "ok");
  await expect(links.nth(2)).toHaveAttribute("data-kind", "adventurers");
  await expect(links.nth(3)).toHaveAttribute("data-kind", "menu");
  await expect(detail).not.toContainText(idempotencyKey);
  const panel = page.getByTestId("trace-panel");
  await links.first().click();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("trace-id")).toHaveText("Сервер не подтвердил");
  await links.nth(1).click();
  await expect(panel.getByTestId("trace-id")).toHaveText(traceId);
  await expect(panel).not.toContainText(idempotencyKey);
  await expect(panel).not.toContainText(hero.name);
  await expect(panel).not.toContainText(potion.name);

  await panel.getByTestId("trace-clear").click();
  await expect(detail).toContainText("Для этой операции в диагностике не осталось запросов.");
  await expect(links).toHaveCount(0);
  await expect(row.getByTestId("receipt-total")).toHaveText(`${receipt.total_gp} gp`);
});
