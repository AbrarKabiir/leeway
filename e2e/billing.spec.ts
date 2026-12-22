import { account, add, begin, clean, closeDialog, dialog, expect, settings, task, test, toast, who } from "./helpers.ts";

const now = () => new Date().toISOString();
const TRIAL = "http://127.0.0.1:4398";
const ENDED = "http://127.0.0.1:4396";

test("from free trial to subscriber to cancelled, in one sitting", async ({ device }) => {
  const p = await device({ at: now(), baseURL: TRIAL });
  await begin(p);
  await add(p, "Invoice 30m by tomorrow");
  await settings(p);
  await expect(dialog(p)).toContainText("Free for 3 days, no card needed, then $5 a month or $48 a year.");
  await closeDialog(p);
  await account(p, "Make an account", who());
  await expect(p.locator(".sample")).toContainText("Your free trial ends on");
  await p.getByRole("button", { name: "See plans" }).click();
  await expect(dialog(p).getByRole("button", { name: "$5 a month" })).toBeInViewport();
  await clean(p, "plans");
  await dialog(p).getByRole("button", { name: "$48 a year" }).click();

  await p.getByRole("link", { name: "Pay" }).click();
  await expect(toast(p)).toContainText("You are subscribed.");
  expect(new URL(p.url()).search).toBe("");
  await expect(p.locator(".sample")).toHaveCount(0);
  await expect(task(p, "Invoice")).toBeVisible();

  await settings(p);
  await dialog(p).getByRole("button", { name: "Manage or cancel" }).click();
  await p.getByRole("link", { name: "Cancel plan" }).click();
  // The trial still had days to run, so it picks up where it was.
  await expect(p.locator(".sample")).toContainText("Your free trial ends on");
});

test("changing your mind at the payment page changes nothing", async ({ device }) => {
  const p = await device({ at: now(), baseURL: TRIAL });
  await begin(p);
  await account(p, "Make an account", who());
  await p.getByRole("button", { name: "See plans" }).click();
  await dialog(p).getByRole("button", { name: "$5 a month" }).click();
  await p.getByRole("link", { name: "Back" }).click();
  await expect(p.locator(".sample")).toContainText("Your free trial ends on");
  await expect(toast(p)).toHaveCount(0);
});

test("after the trial the planner still works, nothing is lost on sign-out, and paying catches up", async ({ device }) => {
  const name = who();
  const p = await device({ at: now(), baseURL: ENDED });
  await begin(p);
  await account(p, "Make an account", name);
  await expect(p.locator(".sample")).toContainText("Your free trial has ended");
  await clean(p, "trial ended");
  await add(p, "Made while unpaid 1h by tomorrow");
  await expect(task(p, "Made while unpaid")).toBeVisible();
  await expect(p.locator(".sync")).toHaveClass(/problem/);

  await settings(p);
  await dialog(p).getByRole("button", { name: "Sign out" }).click();
  await expect(toast(p)).toContainText("it stays on this device");
  await closeDialog(p);
  await p.reload();
  await expect(task(p, "Made while unpaid")).toBeVisible();

  await account(p, "Sign in", name);
  await p.getByRole("button", { name: "See plans" }).click();
  await dialog(p).getByRole("button", { name: "$5 a month" }).click();
  await p.getByRole("link", { name: "Pay" }).click();
  await expect(p.locator(".sync")).toHaveClass(/synced/);

  const q = await device({ at: now(), baseURL: ENDED });
  await account(q, "Sign in", name);
  await expect(task(q, "Made while unpaid")).toBeVisible();
});
