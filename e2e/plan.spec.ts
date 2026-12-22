import { NOW, add, begin, closeDialog, composer, dialog, expect, leeway, task, test, tile, toast } from "./helpers.ts";

test("a first visit shows a sample week that is on time", async ({ device }) => {
  const p = await device();
  await expect(p.getByText("This is a sample week.")).toBeVisible();
  await expect(leeway(p)).toHaveText(/\d+h/);
  await expect(p.locator(".sign")).toHaveClass(/good/);
  expect(await p.locator(".tile").count()).toBeGreaterThan(15);
});

test("typing shows what was understood and where it would go, before adding it", async ({ device }) => {
  const p = await device();
  await begin(p);
  await composer(p).pressSequentially("Essay 3h due thu 5pm #history !high");
  const reading = p.getByTestId("reading");
  await expect(reading.locator(".chip.kind")).toHaveText("Task");
  await expect(reading.getByRole("button", { name: "3h" })).toBeVisible();
  await expect(reading.getByRole("button", { name: "Due Thu 5 pm" })).toBeVisible();
  await expect(reading.locator(".verdict")).toContainText("Fits.");
  await expect(p.locator(".tile.draft").first()).toBeVisible();
  await expect(task(p, "Essay")).toHaveCount(0);
  await composer(p).press("Enter");
  await expect(toast(p)).toContainText("Essay: Fits.");
  await expect(p.locator(".tile.draft")).toHaveCount(0);
  await expect(task(p, "Essay")).toContainText("history · 3h · due Thu 5 pm");
  await expect(tile(p, "Essay").first()).toBeVisible();
});

test("a phrase can be kept as plain words", async ({ device }) => {
  const p = await device();
  await begin(p);
  await composer(p).fill("Read 1984 in 2h by friday");
  await p.getByTestId("reading").getByRole("button", { name: /Due Fri/ }).click();
  await expect(p.getByTestId("reading").getByRole("button", { name: /Due/ })).toHaveCount(0);
  await composer(p).press("Enter");
  await expect(task(p, "by friday")).toBeVisible();
});

test("the highlight sits exactly under the typed words", async ({ device }) => {
  const p = await device();
  await composer(p).fill("Illicit WWW llama 45m tomorrow");
  const off = await p.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#composer")!;
    const mirror = document.querySelector<HTMLElement>(".mirror")!;
    const [a, b] = [getComputedStyle(input), getComputedStyle(mirror)];
    const props = ["fontSize", "fontFamily", "fontWeight", "letterSpacing", "paddingLeft", "lineHeight", "wordSpacing", "fontKerning"] as const;
    const [x, y] = [input.getBoundingClientRect(), mirror.getBoundingClientRect()];
    return [props.filter((k) => a[k] !== b[k]), x.left - y.left, x.top - y.top];
  });
  expect(off).toEqual([[], 0, 0]);
});

test("undo and redo walk through edits", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "First 1h");
  await add(p, "Second 1h");
  await toast(p).getByRole("button", { name: "Undo" }).click();
  await expect(task(p, "Second")).toHaveCount(0);
  await expect(task(p, "First")).toBeVisible();
  await p.locator("body").click({ position: { x: 5, y: 300 } });
  await p.keyboard.press("Control+z");
  await expect(task(p, "First")).toHaveCount(0);
  await p.keyboard.press("Control+y");
  await expect(task(p, "First")).toBeVisible();
});

test("an old Undo button goes away once something else has changed", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "First 1h");
  await expect(toast(p).getByRole("button", { name: "Undo" })).toBeVisible();
  await task(p, "First").locator(".body").click();
  await dialog(p).getByLabel("High", { exact: true }).check();
  await closeDialog(p);
  await expect(toast(p).getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("dragging a block pins it and the rest moves around it", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Alpha 1h by fri");
  await add(p, "Beta 1h by fri");
  const canvas = (await p.locator(".canvas").boundingBox())!;
  const a = (await tile(p, "Alpha").boundingBox())!;
  const col = canvas.width / 7;
  await p.mouse.move(a.x + 30, a.y + 8);
  await p.mouse.down();
  await p.mouse.move(a.x + 60, a.y + 60, { steps: 4 });
  await p.mouse.move(canvas.x + col * 2 + 40, canvas.y + 14 * 60 + 8, { steps: 6 });
  await p.mouse.up();
  await expect(toast(p)).toContainText("Pinned here");
  await expect(dialog(p)).toHaveCount(0);
  await expect(tile(p, "Alpha")).toHaveClass(/pin/);
  await expect(tile(p, "Alpha")).toHaveAttribute("aria-label", "Alpha, 2–3 pm");
  await expect(tile(p, "Beta")).toHaveAttribute("aria-label", /10:20/);
  await tile(p, "Alpha").click();
  await dialog(p).getByRole("button", { name: "Let Leeway place it" }).click();
  await closeDialog(p);
  await expect(tile(p, "Alpha")).not.toHaveClass(/pin/);
});

test("Escape in the middle of a drag puts the block back", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Alpha 1h by fri");
  const before = await tile(p, "Alpha").getAttribute("aria-label");
  const a = (await tile(p, "Alpha").boundingBox())!;
  await p.mouse.move(a.x + 30, a.y + 8);
  await p.mouse.down();
  await p.mouse.move(a.x + 300, a.y + 100, { steps: 4 });
  await expect(p.locator(".tile.moving")).toHaveCount(1);
  await p.keyboard.press("Escape");
  await p.mouse.up();
  await expect(p.locator(".tile.moving")).toHaveCount(0);
  await expect(tile(p, "Alpha")).toHaveAttribute("aria-label", before!);
  await expect(dialog(p)).toHaveCount(0);
});

test("only the click that ends a drag is ignored, however fast or slow the hand", async ({ device }) => {
  const p = await device();
  await begin(p);
  // The first is under way once the clock moves, and work under way stays put. The second can be dragged.
  await add(p, "Alpha 1h by fri");
  await add(p, "Beta 1h by fri");
  await p.clock.pauseAt(new Date(Date.parse(NOW) + 60_000));
  const drag = async () => {
    const a = (await tile(p, "Beta").boundingBox())!;
    await p.mouse.move(a.x + 30, a.y + 8);
    await p.mouse.down();
    await p.mouse.move(a.x + 30, a.y + 38, { steps: 4 });
    await p.clock.runFor(50);
    await expect(p.locator(".tile.moving")).toHaveCount(1);
  };
  // Given up, and let go of a good while later: the block must not open.
  await drag();
  await p.keyboard.press("Escape");
  await p.clock.runFor(500);
  await p.mouse.up();
  await p.clock.runFor(100);
  await expect(dialog(p)).toHaveCount(0);
  // Dropped, then clicked almost at once: it must.
  await drag();
  await p.mouse.up();
  await p.clock.runFor(20);
  await expect(tile(p, "Beta")).toHaveClass(/pin/);
  await expect(dialog(p)).toHaveCount(0);
  const a = (await tile(p, "Beta").boundingBox())!;
  await p.mouse.click(a.x + 30, a.y + 8);
  await p.clock.runFor(50);
  await expect(dialog(p)).toBeVisible();
});

test("dragging across empty space makes an event", async ({ device }) => {
  const p = await device();
  await begin(p);
  const c = (await p.locator(".canvas").boundingBox())!;
  const x = c.x + (c.width / 7) * 1.5;
  await p.mouse.move(x, c.y + 13 * 60 + 2);
  await p.mouse.down();
  await p.mouse.move(x, c.y + 14 * 60 + 31, { steps: 5 });
  await p.mouse.up();
  await expect(dialog(p)).toContainText("New event");
  await dialog(p).getByLabel("Title").fill("Studio");
  await dialog(p).getByRole("button", { name: "Done" }).click();
  await expect(tile(p, "Studio")).toHaveAttribute("aria-label", "Studio, 1–2:30 pm");
});

test("a focused block moves with Alt and the arrows", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Call mum tomorrow 3pm 30m");
  await tile(p, "Call mum").focus();
  await p.keyboard.press("Alt+ArrowDown");
  await expect(tile(p, "Call mum")).toHaveAttribute("aria-label", "Call mum, 3:15–3:45 pm");
});

test("a repeating event can move once or always", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Standup every day 1pm 30m");
  await expect(tile(p, "Standup")).toHaveCount(7);
  await tile(p, "Standup").nth(2).focus();
  await p.keyboard.press("Alt+ArrowDown");
  await expect(p.locator('.tile[aria-label="Standup, 1:15–1:45 pm"]')).toHaveCount(1);
  await toast(p).getByRole("button", { name: "Move them all" }).click();
  await expect(p.locator('.tile[aria-label="Standup, 1:15–1:45 pm"]')).toHaveCount(7);
});

test("overcommitting turns the sign red, and one press fixes it", async ({ device }) => {
  const p = await device();
  await begin(p);
  await add(p, "Slides 3h by tomorrow 12pm");
  await add(p, "Thesis chapter 9h by tomorrow 5pm");
  await add(p, "Lab report 5h by tomorrow 6pm");
  await expect(p.locator(".sign")).toHaveClass(/over/);
  await expect(p.getByText("You are short by")).toBeVisible();
  await expect(p.locator(".group.late .item")).not.toHaveCount(0);
  await p.getByRole("button", { name: "Show me what would fix it" }).click();
  const options = dialog(p).locator(".options button");
  expect(await options.count()).toBeGreaterThan(0);
  await options.first().click();
  await expect(toast(p)).toContainText("is on time");
  await expect(p.locator(".sign")).not.toHaveClass(/over/);
  await expect(p.locator(".group.late")).toHaveCount(0);
});

test("time off is tried on the plan first, then planned around", async ({ device }) => {
  const p = await device();
  await p.locator(".sign").getByRole("button", { name: "Take time off" }).click();
  const safe = dialog(p).locator(".options button", { hasText: "Safe." }).first();
  await safe.click();
  await expect(toast(p)).toContainText("is yours");
  await expect(p.locator(".sign")).not.toHaveClass(/over/);
});
