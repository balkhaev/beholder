import { expect, test } from "@playwright/test";

const HEROES = "/api/v1/adventurers";
const MENU = "/api/v1/menu";
const ORDERS = "/api/v1/orders";
const MODEL = "**/beholder/mascot.glb";
const desktop = { width: 1440, height: 900 };
const enableSoftwareWebGL = {
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  args: ["--enable-webgl", "--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
};

function installWebGLProbe(block = false) {
  const calls = new WeakMap();
  const native = HTMLCanvasElement.prototype.getContext;
  const wrapped = new WeakSet();
  let attempts = 0;
  Object.defineProperty(window, "__mascotWebGLForTest", {
    value: { get attempts() { return attempts; }, stats: (canvas) => calls.get(canvas) },
  });
  HTMLCanvasElement.prototype.getContext = function(type, ...parameters) {
    const isWebGL = /^(?:experimental-)?webgl2?$/i.test(type);
    if (!isWebGL) return native.call(this, type, ...parameters);
    attempts++;
    if (block) return null;
    const context = native.call(this, type, ...parameters);
    if (!context || wrapped.has(context)) return context;
    const stats = { major: type === "webgl2" ? 2 : 1, draws: 0 };
    calls.set(this, stats);
    wrapped.add(context);
    for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
      const draw = context[name];
      if (typeof draw === "function") {
        context[name] = function(...args) {
          stats.draws++;
          return draw.apply(this, args);
        };
      }
    }
    return context;
  };
}

const portraitOf = (page) => page.getByTestId("beholder-portrait");
const posterOf = (page) => page.getByTestId("beholder-poster");
const canvasOf = (page) => page.getByTestId("beholder-canvas");

function observeModelDownloads(page) {
  const downloads = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/beholder/mascot.glb") downloads.push(request.url());
  });
  return downloads;
}

function setHardware({ cores, memory }) {
  Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: cores });
  Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: memory });
}

async function expectStaticPortrait(page, { allocatedCanvas = false } = {}) {
  const portrait = portraitOf(page);
  await expect(portrait).toHaveAttribute("data-presentation", "static");
  await expect(portrait).toHaveAttribute("aria-hidden", "true");
  await expect(posterOf(page)).toBeVisible();
  await expect.poll(() => posterOf(page).evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
  if (allocatedCanvas) {
    await expect.poll(() => portrait.evaluate((el) => {
      const canvas = el.querySelector("canvas");
      if (!canvas) return true;
      const style = getComputedStyle(canvas);
      return style.opacity === "0" || style.visibility === "hidden" || style.display === "none";
    })).toBe(true);
  } else {
    await expect(canvasOf(page)).toHaveCount(0);
  }
  const portraitBox = await portrait.boundingBox();
  expect(portraitBox?.width).toBeGreaterThan(15);
  expect(portraitBox?.height).toBeGreaterThan(15);
  return portraitBox;
}

async function expectSameSize(locator, size) {
  const current = await locator.boundingBox();
  expect(current?.width).toBeCloseTo(size.width, 0);
  expect(current?.height).toBeCloseTo(size.height, 0);
}

test("с уменьшением движения портрет статичен и не выделяет WebGL-контекст", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(installWebGLProbe);
  const downloads = observeModelDownloads(page);
  await page.goto("/");
  await expect(page.getByTestId("item-1")).toBeVisible();
  await expectStaticPortrait(page);
  expect(await page.evaluate(() => window.__mascotWebGLForTest.attempts)).toBe(0);
  expect(downloads).toEqual([]);
  await page.getByRole("button", { name: "Диагностика запросов" }).click();
  const panel = page.getByTestId("trace-panel");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await expect(page.getByTestId("trace-trigger")).toBeFocused();
});

test("на слабом телефоне статичный маскот не мешает компоновке и фокусу кассы", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(installWebGLProbe);
  await page.addInitScript(setHardware, { cores: 2, memory: 2 });
  const downloads = observeModelDownloads(page);
  await page.goto("/");
  const before = await expectStaticPortrait(page);
  await page.getByTestId("item-1").click();
  await expect(page.getByRole("heading", { name: "Расчёт покупки" })).toBeFocused();
  await expectSameSize(portraitOf(page), before);
  expect(await page.evaluate(() => window.__mascotWebGLForTest.attempts)).toBe(0);
  expect(downloads).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("при отказе WebGL показывается загруженный статичный портрет", async ({ page }) => {
  await page.setViewportSize(desktop);
  await page.addInitScript(setHardware, { cores: 8, memory: 8 });
  await page.addInitScript(installWebGLProbe, true);
  await page.goto("/");
  await expect(page.getByTestId("item-1")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__mascotWebGLForTest.attempts)).toBeGreaterThan(0);
  await expectStaticPortrait(page, { allocatedCanvas: true });
});

test.use({ viewport: desktop, launchOptions: enableSoftwareWebGL });

test.describe("портрет с программным WebGL", () => {
  test("живая модель рисует кадры, реагирует на выбор и оплату и не перехватывает фокус", async ({ page, request }, info) => {
    const target = new URL(info.project.use.baseURL);
    expect(target.protocol).toBe("http:");
    expect(["127.0.0.1", "localhost", "[::1]"]).toContain(target.hostname);
    const supportsWebGL = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
    test.skip(!supportsWebGL, "Chromium software WebGL2 is not available on this runner.");

    await page.addInitScript(setHardware, { cores: 8, memory: 8 });
    await page.addInitScript(installWebGLProbe);
    const roster = await request.get(HEROES);
    await expect(roster).toBeOK();
    const [hero] = await roster.json();
    const stock = await request.get(MENU);
    await expect(stock).toBeOK();
    const potion = (await stock.json()).find((item) => item.category === "potion");

    let releaseModel;
    const pendingModel = new Promise((resolve) => { releaseModel = resolve; });
    await page.route(MODEL, async (route) => {
      await pendingModel;
      await route.continue();
    }, { times: 1 });
    const requestedModel = page.waitForRequest(MODEL);
    const portrait = portraitOf(page);
    const canvas = canvasOf(page);
    let portraitSize;
    try {
      await page.goto("/");
      const model = await requestedModel;
      expect(new URL(model.url()).origin).toBe(target.origin);
      await expect(portrait).toHaveAttribute("aria-hidden", "true");
      await expect(portrait).toHaveAttribute("data-presentation", "loading");
      await expect(posterOf(page)).toBeVisible();
      portraitSize = await portrait.boundingBox();
      expect(portraitSize).not.toBeNull();
    } finally {
      releaseModel();
    }
    await expect(portrait).toHaveAttribute("data-presentation", "live", { timeout: 15000 });
    await expect(canvas).toBeVisible();
    await expect.poll(() => canvas.evaluate((el) => window.__mascotWebGLForTest.stats(el)?.major || 0)).toBe(2);
    const countDraws = () => canvas.evaluate((el) => window.__mascotWebGLForTest.stats(el)?.draws || 0);
    await expect.poll(countDraws).toBeGreaterThan(0);
    await expectSameSize(portrait, portraitSize);

    // Check that the actual GPU output, not merely the wrapper's state, moves.
    await page.mouse.move(100, 54);
    const left = await canvas.screenshot();
    const beforeAim = await countDraws();
    await page.mouse.move(1180, 150);
    await expect.poll(countDraws).toBeGreaterThan(beforeAim);
    const right = await canvas.screenshot();
    expect(right.equals(left)).toBe(false);
    await expect.poll(async () => canvas.evaluate(async (el) => {
      const read = () => window.__mascotWebGLForTest.stats(el)?.draws || 0;
      const before = read();
      await new Promise((resolve) => setTimeout(resolve, 120));
      return read() - before;
    })).toBe(0);

    await page.getByTestId("hero-select").selectOption(String(hero.id));
    await page.getByTestId(`item-${potion.id}`).click();
    await expect(portrait).toHaveAttribute("data-reaction", "selected");
    const buy = page.getByTestId("order-submit");
    const requested = page.waitForResponse(ORDERS);
    await buy.click();
    const response = await requested;
    expect(response.status()).toBe(201);
    const receipt = await response.json();
    await expect(portrait).toHaveAttribute("data-reaction", "paid");
    await expect(page.getByTestId(`activity-order-${receipt.id}`)).toBeVisible();
    await expect(page.getByTestId("hero-balance")).toHaveText(`${hero.gold_pieces - receipt.total_gp} gp`);
    await expect(buy).toBeFocused();
    await expectSameSize(portrait, portraitSize);
    const mascotMarkup = await portrait.evaluate((el) => el.outerHTML);
    for (const privateOrIrrelevant of [hero.name, potion.name, response.request().postDataJSON().idempotency_key]) {
      expect(mascotMarkup).not.toContain(privateOrIrrelevant);
    }

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expectStaticPortrait(page);
    await expectSameSize(portrait, portraitSize);
    await expect(buy).toBeFocused();
  });
});
