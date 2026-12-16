import { expect, test } from "@playwright/test";

const viewport = { width: 1440, height: 940 };
test.use({
  viewport,
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ["--enable-webgl", "--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
  },
});

async function ready(page, limitFrameRate = false) {
  const supported = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  test.skip(!supported, "Chromium software WebGL2 is not available on this runner.");
  await page.addInitScript(limit => {
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: 8 });
    Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 8 });
    if (limit) {
      const raf = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      const pending = new Map();
      let next = 0;
      let tick = 0;
      let last = 0;
      const advance = now => {
        if (last && now - last < 190) { tick = raf(advance); return; }
        tick = 0;
        last = now;
        const batch = [...pending];
        for (const [id, callback] of batch) if (pending.delete(id)) callback(now);
      };
      window.requestAnimationFrame = callback => {
        pending.set(++next, callback);
        if (!tick) tick = raf(advance);
        return next;
      };
      window.cancelAnimationFrame = id => {
        pending.delete(id);
        if (!pending.size && tick) { cancel(tick); tick = 0; }
      };
    }
  }, limitFrameRate);
  await page.goto("/");
  const anchor = page.getByTestId("beholder-portrait");
  const flight = page.getByTestId("beholder-flight");
  await expect(anchor).toHaveAttribute("data-presentation", "live", { timeout: 15000 });
  await expect(page.getByTestId("item-1")).toBeVisible();
  return { anchor, flight };
}

async function follow(page, flight, x, y) {
  await page.mouse.move(x, y, { steps: 4 });
  await expect(flight).toHaveAttribute("data-flight", "tracking");
  await expect.poll(async () => {
    const b = await flight.boundingBox();
    return Math.hypot(b.x + b.width / 2 - x, b.y + b.height / 2 - y);
  }, { timeout: 1200, intervals: [100, 150, 200] }).toBeLessThan(160);
  const b = await flight.boundingBox();
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(viewport.width);
  expect(b.y + b.height).toBeLessThanOrEqual(viewport.height);
  return b;
}

test("маскот перелетает за мышью, реагирует на клик и возвращается без сдвига кассы", async ({ page }) => {
  const { anchor, flight } = await ready(page);
  const home = await anchor.boundingBox();
  const canvas = page.getByTestId("beholder-canvas");
  await expect(canvas).toHaveCount(1);
  await expect(flight).toHaveCSS("pointer-events", "none");
  const left = await follow(page, flight, 275, 656);
  const right = await follow(page, flight, 1438, 935);
  expect(right.x - left.x).toBeGreaterThan(500);
  expect(Math.min(right.width, right.height)).toBeLessThan(100);

  await page.getByTestId("item-1").click();
  await expect(anchor).toHaveAttribute("data-reaction", "selected");
  await expect(anchor).toHaveAttribute("data-reaction", "idle");
  const plus = page.getByRole("button", { name: "Увеличить количество" });
  await plus.click();
  await expect(anchor).toHaveAttribute("data-reaction", "click");
  await expect(page.getByTestId("order-quantity")).toHaveValue("2");
  await expect(flight).toHaveAttribute("data-flight", "parked", { timeout: 3500 });
  const result = await flight.boundingBox();
  expect(result.x).toBeCloseTo(home.x, 0);
  expect(result.y).toBeCloseTo(home.y, 0);
  expect(await anchor.boundingBox()).toEqual(home);
  await expect(canvas).toHaveCount(1);
});

test("flight follows and settles on time even when the browser presents only five frames a second", async ({ page }) => {
  const { anchor, flight } = await ready(page, true);
  const home = await anchor.boundingBox();
  const near = await follow(page, flight, 275, 656);
  expect(Math.hypot(near.x - home.x, near.y - home.y)).toBeGreaterThan(300);
  await expect(flight).toHaveAttribute("data-flight", "parked", { timeout: 3500 });
  const result = await flight.boundingBox();
  expect(result.x).toBeCloseTo(home.x, 0);
  expect(result.y).toBeCloseTo(home.y, 0);
});

test("маскот не перекрывает диагностику, не реагирует на защищённые поля и отключается при reduced motion", async ({ page }) => {
  const { anchor, flight } = await ready(page);
  const home = await anchor.boundingBox();
  await page.getByTestId("trace-trigger").click();
  await expect(page.getByTestId("trace-panel")).toBeVisible();
  await expect(flight).toHaveAttribute("data-flight", "parked");
  await page.getByTestId("trace-close").click();

  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "password";
    input.dataset.testid = "flight-test-protected";
    input.style.cssText = "position:fixed;left:500px;top:200px;z-index:20";
    document.body.append(input);
  });
  await page.mouse.move(290, 745);
  await expect(flight).toHaveAttribute("data-flight", "tracking");
  const input = page.getByTestId("flight-test-protected");
  await input.click();
  await expect(input).toBeFocused();
  await expect(anchor).toHaveAttribute("data-reaction", "idle");
  await expect(flight).toHaveAttribute("data-flight", "parked");

  await page.mouse.move(285, 754);
  await expect(flight).toHaveAttribute("data-flight", "tracking");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(anchor).toHaveAttribute("data-presentation", "static");
  await expect(flight).toHaveCount(0);
  await expect(page.getByTestId("beholder-canvas")).toHaveCount(0);
  expect(await anchor.boundingBox()).toEqual(home);
});
