import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const PORT = 4399;
// Some machines ship a browser at a fixed path instead of Playwright's own download.
const chromium = "/opt/pw-browsers/chromium";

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
  webServer: {
    command: "node dist/server/index.js",
    url: `http://127.0.0.1:${PORT}/healthz`,
    env: { PORT: String(PORT), LEEWAY_DB: join(tmpdir(), `leeway-e2e-${process.pid}-${Date.now()}.db`) },
  },
});
