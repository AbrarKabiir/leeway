import AxeBuilder from "@axe-core/playwright";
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

export const who = () => `user-${Math.random().toString(36).slice(2, 10)}`;
export async function account(p: Page, how: "Make an account" | "Sign in", name: string) {
  await settings(p);
  if (how === "Sign in") await dialog(p).getByRole("button", { name: "I have one" }).click();
  await dialog(p).getByLabel("Name", { exact: true }).fill(name);
  await dialog(p).getByLabel("Password", { exact: true }).fill("correct horse battery");
  await dialog(p).getByRole("button", { name: how }).click();
  await expect(dialog(p)).toContainText(`Signed in as ${name}`);
  await closeDialog(p);
}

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

/** WCAG A and AA, by machine. Animations are off, so nothing is measured half faded in. */
export async function clean(p: Page, where: string) {
  // Whatever happens to be scrolled under a sticky bar is not a small target.
  await p.addStyleTag({ content: ".dialog > header, .dialog > footer { position: static !important; }" });
  const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  // A block is as tall as it is long, so a short one is small. Every one of them can also be opened from the list.
  const essential = (rule: string, html: string) => rule === "target-size" && html.includes('class="tile');
  const found = r.violations.flatMap((v) => v.nodes.filter((n) => !essential(v.id, n.html)).map((n) => `${v.id}: ${n.target.join(" ")} ${n.any[0]?.message ?? n.failureSummary ?? ""}`));
  expect.soft(found, where).toEqual([]);
}
