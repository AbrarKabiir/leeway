import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { add, begin, closeDialog, dialog, expect, settings, test } from "./helpers.ts";

/** WCAG A and AA, by machine. Animations are off, so nothing is measured half faded in. */
async function clean(p: Page, where: string) {
  // Whatever happens to be scrolled under a sticky bar is not a small target.
  await p.addStyleTag({ content: ".dialog > header, .dialog > footer { position: static !important; }" });
  const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  // A block is as tall as it is long, so a short one is small. Every one of them can also be opened from the list.
  const essential = (rule: string, html: string) => rule === "target-size" && html.includes('class="tile');
  const found = r.violations.flatMap((v) => v.nodes.filter((n) => !essential(v.id, n.html)).map((n) => `${v.id}: ${n.target.join(" ")} ${n.any[0]?.message ?? n.failureSummary ?? ""}`));
  expect.soft(found, where).toEqual([]);
}
/** Nothing inside a dialog may stick out of it. */
async function contained(p: Page, where: string) {
  const out = await dialog(p).evaluate((d) => {
    const box = d.getBoundingClientRect();
    const bad = [...d.querySelectorAll("input:not(.sr), button, select, textarea, li, p, b")].filter((el) => {
      const r = el.getBoundingClientRect();
      // Text wider than its own box is as broken as a box outside its dialog.
      if (el.matches("button") && el.scrollWidth > el.clientWidth + 1) return true;
      return r.width > 1 && (r.right > box.right - 8 || r.left < box.left + 4);
    });
    bad.push(...[...d.querySelectorAll(".choice span")].filter((el) => el.scrollWidth > el.clientWidth));
    return [...bad.map((el) => `${el.tagName}.${el.className} ${el.textContent!.slice(0, 20)}`), ...(d.scrollWidth > d.clientWidth ? ["scrolls sideways"] : [])];
  });
  expect.soft(out, where).toEqual([]);
}

type Visit = (name: string, open: () => Promise<void>) => Promise<void>;
const visitor = (p: Page): Visit => async (name, open) => {
  await open();
  await expect(dialog(p)).toBeVisible();
  await contained(p, name);
  await clean(p, name);
  await closeDialog(p);
  await expect(dialog(p)).toHaveCount(0);
};

for (const colorScheme of ["light", "dark"] as const)
  for (const [size, viewport] of [["desktop", { width: 1280, height: 860 }], ["phone", { width: 360, height: 740 }]] as const) {
    const options = { colorScheme, viewport, reducedMotion: "reduce" } as const;
    const show = async (p: Page, view: string) => {
      if (size === "phone") await p.getByRole("button", { name: view, exact: true }).click();
    };

    test(`accessible and contained, ${colorScheme} ${size}: dialogs`, async ({ device }) => {
      const p = await device(options);
      const visit = visitor(p);
      await visit("task", () => p.locator(".tasks .item .body").first().click());
      await visit("habit", () => p.locator(".tasks .item").filter({ hasText: "Flashcards" }).locator(".body").click());
      await visit("settings", () => settings(p));
      await visit("time off", () => p.locator(".sign").getByRole("button", { name: "Take time off" }).click());
      await visit("palette", () => p.getByRole("button", { name: "Find or do anything" }).click());
      await visit("begin", () => p.getByRole("button", { name: "Start my own" }).click());
      await show(p, "Calendar");
      await visit("event", () => p.locator(".tile.event").first().click());
    });

    test(`accessible and contained, ${colorScheme} ${size}: views`, async ({ device }) => {
      const p = await device(options);
      await clean(p, "sample");
      await show(p, "Calendar");
      await clean(p, "calendar");
      await p.locator("body").press("r");
      await expect(p.locator(".review table")).toBeVisible();
      await clean(p, "review");
    });

    test(`accessible and contained, ${colorScheme} ${size}: under pressure`, async ({ device }) => {
      const p = await device(options);
      await begin(p);
      await clean(p, "empty");
      await add(p, "Slides 3h by tomorrow 12pm");
      await add(p, "Thesis chapter 9h by tomorrow 5pm #thesis");
      await add(p, "Lab report 5h by tomorrow 6pm #cs");
      await clean(p, "over");
      const visit = visitor(p);
      await visit("rescue", () => p.getByRole("button", { name: "Show me what would fix it" }).click());
      await p.getByRole("button", { name: "Start now" }).click();
      await visit("focus", () => p.getByRole("button", { name: "Full screen" }).click());
    });
  }
