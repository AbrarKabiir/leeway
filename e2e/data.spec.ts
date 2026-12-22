import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { add, begin, closeDialog, dialog, expect, leeway, settings, task, test, tile, toast } from "./helpers.ts";

const who = () => `user-${Math.random().toString(36).slice(2, 10)}`;
async function account(p: Page, how: "Make an account" | "Sign in", name: string) {
  await settings(p);
  if (how === "Sign in") await dialog(p).getByRole("button", { name: "I have one" }).click();
  await dialog(p).getByLabel("Name", { exact: true }).fill(name);
  await dialog(p).getByLabel("Password", { exact: true }).fill("correct horse battery");
  await dialog(p).getByRole("button", { name: how }).click();
  await expect(dialog(p)).toContainText(`Signed in as ${name}`);
  await closeDialog(p);
}
const synced = (p: Page) => expect(p.locator(".sync")).toHaveClass(/synced/);

test("work survives a reload", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Keep me 1h by fri");
  await p.waitForTimeout(300);
  await p.reload();
  await expect(task(p, "Keep me")).toBeVisible();
  await expect(p.getByText("This is a sample week.")).toHaveCount(0);
});

test("two tabs stay together", async ({ device }) => {
  const p = await device();
  await begin(p);
  const q = await p.context().newPage();
  await q.goto("/");
  await add(p, "From the first tab 30m");
  await expect(task(q, "From the first tab")).toBeVisible();
});

test("the app opens and works offline, then syncs when the connection returns", async ({ device }) => {
  const name = who();
  const a = await device();
  await begin(a);
  await account(a, "Make an account", name);
  await synced(a);
  await a.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
  await a.reload();
  await synced(a);
  await a.context().setOffline(true);
  await a.reload();
  await expect(leeway(a)).toBeVisible();
  await add(a, "Written on a train 1h by fri");
  await expect(task(a, "Written on a train")).toBeVisible();
  await expect(a.locator(".sync")).toHaveClass(/offline/);
  await settings(a);
  const ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:20261223T150000Z\r\nDTEND:20261223T160000Z\r\nSUMMARY:Seminar\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  await dialog(a).locator('input[accept*=".ics"]').setInputFiles({ name: "x.ics", mimeType: "text/calendar", buffer: Buffer.from(ics) });
  await expect(dialog(a)).toContainText("1 event");
  await closeDialog(a);

  const b = await device();
  await account(b, "Sign in", name);
  await expect(task(b, "Written on a train")).toHaveCount(0);
  await a.context().setOffline(false);
  await a.clock.runFor(20_000);
  await synced(a);
  await expect(task(b, "Written on a train")).toBeVisible();
});

test("two devices see each other's changes live, and edits to different fields both survive", async ({ device }) => {
  const name = who();
  const a = await device();
  await begin(a);
  await add(a, "Shared essay 2h by fri");
  await account(a, "Make an account", name);
  await synced(a);
  const b = await device();
  await account(b, "Sign in", name);
  await expect(task(b, "Shared essay")).toBeVisible();

  await a.context().setOffline(true);
  await b.context().setOffline(true);
  for (const [p, label, value] of [[a, "Takes", "4h"], [b, "Title", "Shared essay, final"]] as const) {
    await task(p, "Shared essay").locator(".body").click();
    await dialog(p).getByLabel(label).fill(value);
    await closeDialog(p);
  }
  for (const p of [a, b]) {
    await p.context().setOffline(false);
    await p.clock.runFor(20_000);
    await synced(p);
  }
  for (const p of [a, b]) await expect(task(p, "Shared essay, final")).toContainText("4h");
});

test("signing out leaves nothing behind on the device", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Private thing 1h");
  await account(p, "Make an account", who());
  await settings(p);
  await dialog(p).getByRole("button", { name: "Sign out" }).click();
  await expect(p.getByText("This is a sample week.")).toBeVisible();
  await expect(task(p, "Private thing")).toHaveCount(0);
  await p.reload();
  await expect(p.getByText("This is a sample week.")).toBeVisible();
});

test("a calendar file is planned around", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Focus 1h by today 6pm");
  await expect(tile(p, "Focus")).toHaveAttribute("aria-label", /10:20/);
  await settings(p);
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//x//y//EN", "X-WR-CALNAME:Uni", "BEGIN:VEVENT", "UID:1", "DTSTAMP:20261201T000000Z", "DTSTART:20261222T150000Z", "DTEND:20261222T190000Z", "SUMMARY:Exam", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  await dialog(p).locator('input[accept*=".ics"]').setInputFiles({ name: "uni.ics", mimeType: "text/calendar", buffer: Buffer.from(ics) });
  await expect(dialog(p)).toContainText("1 event");
  await closeDialog(p);
  await expect(tile(p, "Exam")).toHaveAttribute("aria-label", "Exam, 10 am – 2 pm");
  await expect(tile(p, "Focus")).toHaveAttribute("aria-label", "Focus, 2–3 pm");
});

test("a backup restores everything on a clean device", async ({ device }) => {
  const a = await device();
  await begin(a);
  await add(a, "Backed up 2h by fri #safe");
  await settings(a);
  const [file] = await Promise.all([a.waitForEvent("download"), dialog(a).getByRole("button", { name: "Download a backup" }).click()]);
  const buffer = await readFile(await file.path());
  const b = await device();
  await settings(b);
  await dialog(b).locator('input[accept*=".json"]').setInputFiles({ name: "leeway.json", mimeType: "application/json", buffer });
  await closeDialog(b);
  await expect(task(b, "Backed up")).toContainText("safe · 2h");
  await expect(toast(b)).toContainText("Restored");
});

test("the plan can be read by other calendars through a feed", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Dinner with Sam tomorrow 7pm");
  await account(p, "Make an account", who());
  await settings(p);
  await dialog(p).getByLabel(/Share my plan/).click();
  const url = await dialog(p).getByLabel("Feed address").inputValue();
  const r = await p.request.get(url);
  expect(r.headers()["content-type"]).toContain("text/calendar");
  expect(await r.text()).toContain("SUMMARY:Dinner with Sam");
});
