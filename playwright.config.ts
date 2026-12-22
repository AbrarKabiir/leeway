import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = 4399;
// Some machines ship a browser at a fixed path instead of Playwright's own download.
const chromium = "/opt/pw-browsers/chromium";

const db = (name: string) => join(tmpdir(), `leeway-e2e-${name}-${process.pid}-${Date.now()}.db`);

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  // Mostly waiting on the browser, so a few more workers than cores pays off.
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    timezoneId: "America/New_York",
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    launchOptions: existsSync(chromium) ? { executablePath: chromium } : {},
  },
  webServer: [
    {
      command: "node dist/server/index.js",
      url: `http://127.0.0.1:${PORT}/healthz`,
      env: { PORT: String(PORT), LEEWAY_DB: db("free") },
    },
    // A second server that charges, through a stand-in for Stripe.
    { command: "npx tsx e2e/fake-stripe.ts", url: "http://127.0.0.1:4397/v1/prices/price_month" },
    {
      command: "node dist/server/index.js",
      url: "http://127.0.0.1:4398/healthz",
      env: {
        PORT: "4398", LEEWAY_DB: db("paid"), LEEWAY_URL: "http://127.0.0.1:4398", STRIPE_API_BASE: "http://127.0.0.1:4397",
        STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_test", STRIPE_PRICE_MONTH: "price_month", STRIPE_PRICE_YEAR: "price_year",
        LEEWAY_TRIAL_DAYS: "3",
      },
    },
    // And one whose trials are over the moment they begin.
    {
      command: "node dist/server/index.js",
      url: "http://127.0.0.1:4396/healthz",
      env: {
        PORT: "4396", LEEWAY_DB: db("ended"), LEEWAY_URL: "http://127.0.0.1:4396", STRIPE_API_BASE: "http://127.0.0.1:4397",
        STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_test", STRIPE_PRICE_MONTH: "price_month", LEEWAY_TRIAL_DAYS: "0",
      },
    },
  ],
});
