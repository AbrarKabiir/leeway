import { add, begin, closeDialog, composer, dialog, expect, leeway, settings, task, test, tile, toast } from "./helpers.ts";

test("start, watch the timer, go full screen, finish", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Write report 1h by fri");
  await p.getByRole("button", { name: "Start now" }).click();
  await expect(p.getByLabel("Now", { exact: true })).toContainText("Working on");
  await p.clock.fastForward("10:00");
  await expect(p.getByLabel("Now", { exact: true }).getByRole("timer")).toHaveText(/^(49|50):/);
  await p.getByRole("button", { name: "Full screen" }).click();
  await expect(dialog(p).getByRole("timer")).toHaveText(/^(49|50):/);
  await dialog(p).getByRole("button", { name: "Finished" }).click();
  await expect(dialog(p)).toHaveCount(0);
  await expect(toast(p)).toContainText("Finished");
  await expect(p.locator(".tile.past")).toHaveCount(1);
  await p.getByRole("button", { name: /Finished/ }).click();
  await expect(task(p, "Write report")).toContainText("Took 10m");
});

test("a block that passes unconfirmed is asked about once, and planned again if it was missed", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Problem set 1h by fri");
  await add(p, "Emails 30m by fri");
  // Five hours with the page open and nobody touching it, five minutes at a time.
  for (let i = 0; i < 60; i++) await p.clock.fastForward("05:00");
  const ask = p.getByLabel("Check in", { exact: true });
  await expect(ask.locator("li")).toHaveCount(2);
  await expect(p.locator(".sign")).toContainText("This assumes the 2 blocks below went as planned.");
  await expect(tile(p, "Problem set")).toHaveCount(1);
  await expect(task(p, "Problem set")).toContainText("check in above");
  await ask.locator("li", { hasText: "Problem set" }).getByRole("button", { name: "Missed" }).click();
  await ask.locator("li", { hasText: "Emails" }).getByRole("button", { name: "Finished" }).click();
  await expect(ask).toHaveCount(0);
  await expect(task(p, "Emails")).toHaveCount(0);
  await expect(tile(p, "Problem set")).toHaveAttribute("aria-label", /3:\d\d/);
});

test("a whole day of blocks can be answered at once", async ({ device }) => {
  const p = await device();
  await begin(p);
  for (const t of ["Alpha", "Bravo", "Charlie", "Delta", "Echo"]) await add(p, `${t} 30m by fri`);
  for (let i = 0; i < 24; i++) await p.clock.fastForward("15:00");
  const ask = p.getByLabel("Check in", { exact: true });
  await expect(ask).toContainText("1 earlier");
  await ask.getByRole("button", { name: "All 5 as planned" }).click();
  await expect(ask).toHaveCount(0);
  await expect(p.locator(".tile.past")).toHaveCount(5);
  await expect(task(p, "Alpha")).toContainText("30m of 30m");
});

test("saying it was done counts the time", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Problem set 2h by fri");
  await p.clock.fastForward("02:00:00");
  await p.getByLabel("Check in", { exact: true }).getByRole("button", { name: "Worked on it" }).first().click();
  await expect(task(p, "Problem set")).toContainText(/of 2h/);
});

test("a habit is ticked for the day and can be unticked with undo", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Stretch 15m every day");
  await task(p, "Stretch").getByRole("checkbox").click();
  await expect(task(p, "Stretch")).toHaveCount(0);
  await toast(p).getByRole("button", { name: "Undo" }).click();
  await expect(task(p, "Stretch")).toBeVisible();
});

test("the editor changes a task and the plan follows", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Reading 1h by fri");
  await task(p, "Reading").locator(".body").click();
  await dialog(p).getByLabel("Takes").fill("2h 30m");
  await dialog(p).getByLabel("Title").fill("Reading, chapters 1 to 3");
  await dialog(p).getByLabel("Tag").fill("#Philosophy");
  await dialog(p).getByLabel("Notes").fill("Skip the appendix");
  await closeDialog(p);
  await expect(task(p, "Reading, chapters 1 to 3")).toContainText("philosophy · 2h 30m · due Fri");
  await task(p, "Reading").locator(".body").click();
  await expect(dialog(p).getByLabel("Notes")).toHaveValue("Skip the appendix");
  await dialog(p).getByRole("button", { name: "Delete" }).click();
  await expect(task(p, "Reading")).toHaveCount(0);
});

test("find anything from the keyboard", async ({ device }) => {
  const p = await device();
  await p.keyboard.press("Control+k");
  await dialog(p).getByRole("combobox").fill("essay");
  await p.keyboard.press("Enter");
  await expect(dialog(p)).toContainText("Edit task");
  await expect(dialog(p).getByLabel("Title")).toHaveValue(/essay/i);
  await closeDialog(p);
  await expect(dialog(p)).toHaveCount(0);
  await p.keyboard.press("n");
  await expect(composer(p)).toBeFocused();
  await expect(composer(p)).toHaveValue("");
});

test("working hours change where work goes", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Deep read 1h by fri");
  await expect(tile(p, "Deep read")).toHaveAttribute("aria-label", /10:20/);
  await settings(p);
  await dialog(p).getByLabel("Tuesday, from").fill("14:00");
  await closeDialog(p);
  await expect(tile(p, "Deep read")).toHaveAttribute("aria-label", "Deep read, 2–3 pm");
});

test("the review draws what happened, with a table of the same numbers", async ({ device }) => {
  const p = await device();
  await p.keyboard.press("r");
  await expect(p.locator(".review .bars .bar")).toHaveCount(14);
  await p.locator(".review .bars .bar").nth(9).hover();
  await expect(p.locator(".review .tip")).toBeVisible();
  await expect(p.locator(".review table")).toHaveCount(1);
  await p.keyboard.press("r");
  await expect(p.locator(".calendar")).toBeVisible();
});

test("midnight passes with the page open", async ({ device }) => {
  const p = await device({ at: "2026-12-23T04:58:00Z" });
  await expect(p.locator(".head.today")).toContainText("22");
  await p.clock.fastForward("05:00");
  await expect(p.locator(".head.today")).toContainText("23");
  await expect(p.locator(".heads .head").first()).toHaveClass(/today/);
  await expect(leeway(p)).toBeVisible();
});
