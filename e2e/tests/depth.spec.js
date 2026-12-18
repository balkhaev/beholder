import { expect, test } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const viewport = { width: 1440, height: 940 };
test.use({
  viewport,
  launchOptions: {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ["--enable-webgl", "--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"],
  },
});

async function graphics(page, blocked = false) {
  await page.addInitScript(block => {
    Object.defineProperty(navigator, "hardwareConcurrency", { configurable: true, value: 8 });
    Object.defineProperty(navigator, "deviceMemory", { configurable: true, value: 8 });
    const nativeContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      if (kind === "webgl2" && this.dataset.testid === "beholder-canvas") {
        if (block) {
          window.testBlockedGraphics = true;
          return null;
        }
        // Keep only this test canvas readable after composition. Production
        // does not preserve the drawing buffer or inspect it per frame.
        return nativeContext.call(this, kind, { ...options, preserveDrawingBuffer: true });
      }
      return nativeContext.call(this, kind, options);
    };
    if (typeof WebGL2RenderingContext !== "undefined") {
      let draws = 0;
      let frameDraws = 0;
      const clear = WebGL2RenderingContext.prototype.clear;
      WebGL2RenderingContext.prototype.clear = function (...args) {
        if (this.canvas?.dataset?.testid === "beholder-canvas") frameDraws = 0;
        return clear.apply(this, args);
      };
      for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
        const original = WebGL2RenderingContext.prototype[name];
        WebGL2RenderingContext.prototype[name] = function (...args) {
          if (this.canvas?.dataset?.testid === "beholder-canvas") { draws++; frameDraws++; }
          return original.apply(this, args);
        };
      }
      window.testDepthDraws = () => draws;
      window.testDepthFrameDraws = () => frameDraws;
    }
  }, blocked);
}

async function capture(canvas, label) {
  return canvas.evaluate((surface, name) => {
    const gl = surface.getContext("webgl2");
    if (!gl) return null;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const frames = window.testDepthFrames ??= {};
    frames[name] = { w, h, pixels };
    let filled = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 28) filled++;
    return { filled, w, h };
  }, label);
}

async function compare(page, first, second) {
  return page.evaluate(([key, other]) => {
    const a = window.testDepthFrames[key];
    const b = window.testDepthFrames[other];
    if (a.w !== b.w || a.h !== b.h) throw new Error("Drawing buffers must share the same coordinates");
    let union = 0;
    let silhouette = 0;
    let overlap = 0;
    let color = 0;
    for (let i = 0; i < a.pixels.length; i += 4) {
      const left = a.pixels[i + 3] > 28;
      const right = b.pixels[i + 3] > 28;
      if (left || right) union++;
      if (left !== right) silhouette++;
      if (left && right) {
        overlap++;
        for (let rgb = 0; rgb <= 2; rgb++) color += Math.abs(a.pixels[i + rgb] - b.pixels[i + rgb]);
      }
    }
    return { silhouette: silhouette / union, color: color / (3 * overlap) };
  }, [first, second]);
}

async function evidence(canvas, filename) {
  const dir = process.env.BEHOLDER_DEPTH_EVIDENCE_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  // This is the actual GL canvas, not a crop that can trail its moving CSS
  // rectangle when a software-driven browser takes the screenshot.
  const uri = await canvas.evaluate(surface => surface.toDataURL("image/png"));
  expect(uri).toMatch(/^data:image\/png;base64,/);
  await writeFile(join(dir, filename + ".png"), Buffer.from(uri.split(",")[1], "base64"));
}

async function approach(page, flight, x, y) {
  await page.mouse.move(x, y);
  await expect(flight).toHaveAttribute("data-flight", "tracking");
  await expect.poll(async () => {
    const rect = await flight.boundingBox();
    return Math.hypot(rect.x + rect.width / 2 - x, rect.y + rect.height / 2 - y);
  }, { timeout: 1250 }).toBeLessThan(145);
  // Let the angular suspension catch up while the directional pose is held.
  await page.waitForTimeout(305);
  return flight.boundingBox();
}

test("actual WebGL pixels reveal opposite three-quarter views rather than a moving cutout", async ({ page }) => {
  test.setTimeout(45000);
  const supported = await page.evaluate(() => !!document.createElement("canvas").getContext("webgl2"));
  test.skip(!supported, "Chromium software WebGL2 is not available on this runner.");
  await graphics(page);
  await page.goto("/");
  const anchor = page.getByTestId("beholder-portrait");
  const flight = page.getByTestId("beholder-flight");
  const canvas = page.getByTestId("beholder-canvas");
  const poster = page.getByTestId("beholder-poster");
  await expect(anchor).toHaveAttribute("data-presentation", "live", { timeout: 15000 });
  await expect(poster).toHaveCSS("opacity", "0");
  const idle = await capture(canvas, "idle");
  expect(idle?.filled).toBeGreaterThan(300);
  const drawCalls = await page.evaluate(() => window.testDepthFrameDraws());
  expect(drawCalls).toBeGreaterThan(0);
  expect(drawCalls).toBeLessThan(120);
  await evidence(canvas, "01-anchored-front");

  // Start the sweep from the opposite side. Traversing successive synthetic
  // pointer waypoints on a slow GPU can otherwise cause a genuine reversal
  // mid-gesture before the frame is sampled.
  await approach(page, flight, 1128, 632);
  const left = await approach(page, flight, 294, 632);
  await expect(poster).toHaveCSS("opacity", "0");
  const leftFrame = await capture(canvas, "left");
  expect(leftFrame?.filled).toBeGreaterThan(300);
  await evidence(canvas, "02-left-sweep");

  const right = await approach(page, flight, 1146, 632);
  expect(right.x - left.x).toBeGreaterThan(500);
  const rightFrame = await capture(canvas, "right");
  expect(rightFrame?.filled).toBeGreaterThan(300);
  await evidence(canvas, "03-right-sweep");

  const views = await compare(page, "left", "right");
  // Coordinates are framebuffer-local. Moving/scaling a static CSS image (or
  // merely darkening it) cannot change its alpha silhouette here.
  expect(views.silhouette).toBeGreaterThan(0.12);
  expect(views.color).toBeGreaterThan(8);
  const idleLeft = await compare(page, "idle", "left");
  const idleRight = await compare(page, "idle", "right");
  expect(idleLeft.silhouette).toBeGreaterThan(0.08);
  expect(idleRight.silhouette).toBeGreaterThan(0.08);
  if (process.env.BEHOLDER_DEPTH_EVIDENCE_DIR) console.log({ drawCalls, views, idleLeft, idleRight });

  await expect(flight).toHaveAttribute("data-flight", "parked", { timeout: 4000 });
  // Parked is the position; the last damped eye/stalk motion can still finish
  // on the next few frames. Require a sustained quiet GPU rather than one
  // frame count at a wall-time guess that varies with the browser's pacing.
  await expect(async () => {
    const parked = await page.evaluate(() => window.testDepthDraws());
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.testDepthDraws())).toBe(parked);
  }).toPass({ timeout: 2400, intervals: [100] });
});

test("the central eyeball is spherical with gold pigment around its sides", async ({ request }) => {
  const response = await request.get("/beholder/mascot.glb");
  await expect(response).toBeOK();
  const asset = await response.body();
  const jsonEnd = 20 + asset.readUInt32LE(12);
  const gltf = JSON.parse(asset.toString("utf8", 20, jsonEnd));
  const index = gltf.nodes.findIndex(node => node.name === "Central lantern eye · spherical amber eyeball");
  expect(index).toBeGreaterThanOrEqual(0);
  const eye = gltf.nodes[index];
  const { attributes } = gltf.meshes[eye.mesh].primitives[0];
  const scale = [1, 1, 1];
  for (let child = index; child >= 0;) {
    const node = gltf.nodes[child];
    for (let axis = 0; axis < 3; axis++) scale[axis] *= node.scale?.[axis] ?? 1;
    child = gltf.nodes.findIndex(parent => parent.children?.includes(child));
  }

  function vectors(id) {
    const accessor = gltf.accessors[id];
    const view = gltf.bufferViews[accessor.bufferView];
    expect(accessor.componentType).toBe(5126);
    expect(accessor.type).toBe("VEC3");
    const start = jsonEnd + 8 + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return Array.from({ length: accessor.count }, (_, i) =>
      [0, 1, 2].map(axis => asset.readFloatLE(start + i * (view.byteStride ?? 12) + axis * 4)));
  }

  const positions = vectors(attributes.POSITION);
  const colors = vectors(attributes.COLOR_0);
  expect(colors).toHaveLength(positions.length);
  const world = positions.map(point => point.map((value, axis) => value * scale[axis]));
  const radii = world.map(point => Math.hypot(...point));
  const radius = Math.max(...radii);
  expect(radius).toBeCloseTo(0.0558, 4);
  expect(radius - Math.min(...radii)).toBeLessThan(radius * 1e-5);
  for (let axis = 0; axis < 3; axis++) {
    const values = world.map(point => point[axis]);
    expect(Math.max(...values) - Math.min(...values)).toBeCloseTo(2 * radius, 6);
  }

  const sidePigment = colors.filter((_, i) => world[i][2] <= radius * 0.6);
  expect(sidePigment.length).toBeGreaterThan(colors.length / 2);
  expect(sidePigment.every(([r, g, b]) => r > 0.35 && r > g && g > b)).toBe(true);
  expect(gltf.nodes.some(node =>
    node.children?.some(child => gltf.nodes[child].name === "Central lantern eye · sclera and shadow cup"))).toBe(false);
});

test("blocked WebGL keeps the visible WebP at its anchor and never requests or animates a model", async ({ page }) => {
  const downloads = [];
  page.on("request", r => { if (new URL(r.url()).pathname === "/beholder/mascot.glb") downloads.push(r.url()); });
  await graphics(page, true);
  await page.goto("/");
  const anchor = page.getByTestId("beholder-portrait");
  const flight = page.getByTestId("beholder-flight");
  const poster = page.getByTestId("beholder-poster");
  const scoped = await page.evaluate(() => typeof WebGL2RenderingContext !== "undefined");
  if (scoped) await expect.poll(() => page.evaluate(() => Boolean(window.testBlockedGraphics))).toBe(true);
  await expect(anchor).toHaveAttribute("data-presentation", "static");
  await expect(poster).toHaveCSS("opacity", "1");
  const home = await anchor.boundingBox();
  await page.mouse.move(600, 580, { steps: 8 });
  await expect(anchor).toHaveAttribute("data-flight", "parked");
  if (scoped) await expect(flight).toHaveCSS("opacity", "0");
  expect(await anchor.boundingBox()).toEqual(home);
  expect(downloads).toEqual([]);
});
