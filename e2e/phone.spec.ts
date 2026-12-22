import { devices } from "@playwright/test";
import { add, begin, dialog, expect, task, test, tile } from "./helpers.ts";

const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];

test("the phone layout: plan, calendar and review, one at a time", async ({ device }) => {
  const p = await device(phone);
  await begin(p);
  await add(p, "Pay rent 15m by fri");
  await expect(task(p, "Pay rent")).toBeVisible();
  await expect(p.locator(".calendar")).toBeHidden();
  await p.getByRole("button", { name: "Calendar", exact: true }).tap();
  await expect(tile(p, "Pay rent")).toBeVisible();
  // Opens on now, though it was hidden when the page loaded.
  await expect(p.locator(".nowline")).toBeInViewport();
  await tile(p, "Pay rent").tap();
  await expect(dialog(p)).toContainText("Edit task");
  await dialog(p).getByRole("button", { name: "Close" }).tap();
  await p.getByRole("button", { name: "Review" }).tap();
  await expect(p.locator(".review")).toBeVisible();
});

test("nothing scrolls sideways at any width", async ({ device }) => {
  const p = await device();
  for (const width of [320, 360, 390, 480, 600, 760, 761, 900, 1100, 1181, 1440, 1920]) {
    await p.setViewportSize({ width, height: 800 });
    await p.waitForTimeout(60);
    const wide = await p.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll(".app, .top, .composer, .tools, .sign, .now, main, .calendar, .sample")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.right > innerWidth + 0.5) out.push(`${el.className} ${r.right}`);
      }
      return out;
    });
    expect(wide, `at ${width}px`).toEqual([]);
  }
});
