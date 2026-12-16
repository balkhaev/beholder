import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Env, Hono } from "hono";

// This dependency is exact-pinned in package.json / package-lock.json. Keep
// its version in the URL so the two matching files can be cached together.
const assets = "/docs/assets/swagger-ui-5.36.0";
const require = createRequire(import.meta.url);
const distDirectory = dirname(require.resolve("swagger-ui-dist/package.json"));
const cssType = "text/css; charset=utf-8";
const jsType = "application/javascript; charset=utf-8";
const docsHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Beholder API</title>
  <link rel="stylesheet" href="${assets}/swagger-ui.css">
  <script defer src="${assets}/swagger-ui-bundle.js"></script>
  <script defer src="/docs/init.js"></script>
</head>
<body><main id="swagger-ui"></main></body>
</html>`;

const docsInit = `SwaggerUIBundle({
  url: "/openapi.json",
  dom_id: "#swagger-ui",
  presets: [SwaggerUIBundle.presets.apis],
  layout: "BaseLayout",
  validatorUrl: null,
  queryConfigEnabled: false,
  supportedSubmitMethods: ["get", "post"]
});`;

const docsPolicy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function registerDocs<E extends Env>(app: Hono<E>): void {
  // Literal routes only: no user path can be turned into a filesystem read.
  for (const [filename, mime] of [["swagger-ui.css", cssType], ["swagger-ui-bundle.js", jsType]] as const) {
    let source: Promise<string> | undefined;
    app.get(`${assets}/${filename}`, async (c) => {
      source ??= readFile(join(distDirectory, filename), "utf8").catch((error: unknown) => {
        source = undefined;
        throw error;
      });
      return c.body(await source, 200, {
        "Content-Type": mime,
        "Cache-Control": "private, max-age=86400, immutable",
        "X-Content-Type-Options": "nosniff",
      });
    });
  }

  app.get("/docs", (c) => c.html(docsHtml, 200, {
    "Cache-Control": "no-store",
    "Content-Security-Policy": docsPolicy,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  }));
  app.get("/docs/init.js", (c) => c.body(docsInit, 200, {
    "Content-Type": jsType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  }));
}
