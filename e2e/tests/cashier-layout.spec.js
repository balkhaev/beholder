import { expect, test } from "@playwright/test";

test("гость в кассе на широком экране и перед товарами на телефоне", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const guest = page.getByRole("region", { name: "Гость таверны" });
  const hero = guest.getByRole("combobox", { name: "Гость таверны" });
  const stock = page.getByRole("region", { name: "Товары на складе" });
  const checkout = page.getByRole("region", { name: "Расчёт покупки" });
  const buyerSummary = checkout.getByTestId("checkout-buyer");
  const refresh = stock.getByRole("button", { name: "Обновить склад и баланс" });
  const pay = checkout.getByTestId("order-submit");

  await expect(hero).toBeEnabled();
  await expect(pay).toBeEnabled();
  await expect(buyerSummary).not.toBeVisible();
  expect(await page.getByTestId("hero-select").count()).toBe(1);

  async function expectAlignedColumns() {
    const [guestBox, stockBox, checkoutBox] = await Promise.all([
      guest.boundingBox(), stock.boundingBox(), checkout.boundingBox(),
    ]);
    expect(guestBox.x).toBeCloseTo(checkoutBox.x, 0);
    expect(guestBox.width).toBeCloseTo(checkoutBox.width, 0);
    expect(guestBox.y + guestBox.height).toBeCloseTo(checkoutBox.y, 0);
    expect(guestBox.y).toBeCloseTo(stockBox.y, 0);
    expect(stockBox.x + stockBox.width).toBeLessThan(guestBox.x);
  }
  await expectAlignedColumns();

  await hero.focus();
  await page.keyboard.press("Tab");
  await expect(refresh).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(stock.getByRole("button", { name: /Зелье/ })).toBeFocused();

  await page.getByTestId("trace-trigger").click();
  await expect(page.getByTestId("trace-panel")).toBeVisible();
  await expectAlignedColumns();
  await page.getByTestId("trace-close").click();

  const wizard = hero.locator("option").filter({ hasText: "Маг" }).first();
  const wizardValue = await wizard.getAttribute("value");
  await hero.selectOption(wizardValue);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(hero).toHaveValue(wizardValue);
  await expect(buyerSummary).toBeVisible();
  const [mobileGuest, mobileStock, mobileCheckout] = await Promise.all([
    guest.boundingBox(), stock.boundingBox(), checkout.boundingBox(),
  ]);
  expect(mobileGuest.x).toBeCloseTo(mobileStock.x, 0);
  expect(mobileGuest.width).toBeCloseTo(mobileStock.width, 0);
  expect(mobileGuest.y + mobileGuest.height).toBeLessThan(mobileStock.y);
  expect(mobileStock.y + mobileStock.height).toBeLessThan(mobileCheckout.y);
  await expect(pay).toBeInViewport({ ratio: 0.9 });
});
