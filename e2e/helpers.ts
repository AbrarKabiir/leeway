import { expect, test as base, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

/** Tuesday 22 December 2026, 10:20 in New York. */
export const NOW = "2026-12-22T15:20:00Z";

/** Every page in every test must stay free of errors. */
export const test = base.extend<{ device: (o?: { at?: string } & BrowserContextOptions) => Promise<Page> }>({
  device: async ({ browser }, use) => {
    const errors: string[] = [];
    const contexts: Awaited<ReturnType<Browser["newContext"]>>[] = [];
    await use(async ({ at = NOW, ...o } = {}) => {
      const context = await browser.newContext(o);
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text()) && errors.push(m.text()));
      await page.clock.install({ time: new Date(at) });
      await page.goto("/");
      await expect(page.getByTestId("leeway")).toBeVisible();
      return page;
    });
    for (const c of contexts) await c.close();
    expect(errors).toEqual([]);
  },
});
export { expect };

export const leeway = (p: Page) => p.getByTestId("leeway");
export const composer = (p: Page) => p.getByLabel("Add a task or event");
export const tile = (p: Page, name: string | RegExp) => p.locator(".tile").filter({ hasText: name });
export const task = (p: Page, name: string) => p.locator(".tasks .item").filter({ hasText: name });
export const toast = (p: Page) => p.locator(".toast");
export const dialog = (p: Page) => p.getByRole("dialog");

/** Leave the sample for an empty week of one's own. */
export async function begin(p: Page) {
  await p.getByRole("button", { name: "Start my own" }).click();
  await p.getByRole("button", { name: "Start with an empty week" }).click();
  await expect(leeway(p)).toHaveText("All clear");
}
export async function add(p: Page, text: string) {
  await composer(p).fill(text);
  await composer(p).press("Enter");
  await expect(composer(p)).toHaveValue("");
}
export async function settings(p: Page) {
  await p.getByRole("button", { name: /^Settings/ }).click();
  await expect(dialog(p)).toBeVisible();
}
export const closeDialog = (p: Page) => p.keyboard.press("Escape");
export const top = async (p: Page, name: string | RegExp) => (await tile(p, name).first().boundingBox())!;
