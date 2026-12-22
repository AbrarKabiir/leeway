import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";
import { hashPassword, newToken } from "./auth.ts";
import { Billing, billingConfig } from "./billing.ts";
import { Store } from "./db.ts";

const env = process.env;
const port = Number(env.PORT ?? 4321);
const host = env.HOST ?? "127.0.0.1";
const store = new Store(env.LEEWAY_DB ?? "data/leeway.db");

// There is no email, so whoever runs the server is the way back in for someone locked out.
if (process.argv[2] === "reset-password") {
  const user = store.byName(process.argv[3] ?? "");
  if (!user) {
    console.error("Usage: reset-password <name>, for an account that exists.");
    process.exit(1);
  }
  const password = newToken().slice(0, 16);
  store.setPass(user.id, await hashPassword(password));
  store.logoutOthers(user.id, "");
  console.log(`New password for ${user.name}: ${password}\nThey have been signed out everywhere and should change it after signing in.`);
  process.exit(0);
}

const selling = billingConfig(env);
const billing = selling && new Billing(store, selling);
const app = createApp({ billing, store, signups: env.LEEWAY_SIGNUPS !== "off", proxied: env.LEEWAY_PROXY === "on" });

const web = join(dirname(fileURLToPath(import.meta.url)), "../web");
if (existsSync(web)) {
  const root = relative(process.cwd(), web) || ".";
  app.use("/assets/*", async (c, next) => {
    await next();
    if (c.res.ok) c.header("cache-control", "public, max-age=31536000, immutable");
  });
  app.use("*", serveStatic({ root, onFound: (path, c) => void (path.includes("/assets/") || c.header("cache-control", "no-cache")) }));
}

const server = serve({ fetch: app.fetch, port, hostname: host }, (at) => {
  if (billing) console.log("Charging for accounts through Stripe.");
  console.log(`Leeway is running at http://${host === "0.0.0.0" ? "localhost" : host}:${at.port}`);
});

let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    if (closing) process.exit(1);
    closing = true;
    server.close(() => {
      store.close();
      process.exit(0);
    });
    // Live-update streams never end by themselves.
    if ("closeAllConnections" in server) setTimeout(() => server.closeAllConnections(), 500).unref();
  });
