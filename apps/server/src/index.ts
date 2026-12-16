import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { publicOriginEnv } from "./env.server";
import { db } from "./services";

const port = Number(process.env.PORT ?? 8000);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("PORT must be an integer from 1 to 65535");
}

const app = createApp(db, {
  publicOrigin: publicOriginEnv(),
  demoResetEnabled: process.env.BEHOLDER_DEMO_RESET === "1",
  traceLogEnabled: process.env.BEHOLDER_TRACE_LOG === "1",
});
const server = serve({
  fetch: app.fetch,
  port,
  hostname: process.env.HOST ?? "0.0.0.0",
}, () => console.log(`Beholder API is listening on port ${port}.`));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void db.$client.end());
  });
}
