import { describe, expect, it } from "vitest";
import { Clock, type Doc, type Json, type Kind } from "../src/core/doc.ts";
import { pendingCheckIns, planInput, planWorld, readWorld, sessionId, tagId, tickId } from "../src/core/model.ts";
import { learnPace, paceFor } from "../src/core/pace.ts";
import { plan } from "../src/core/plan.ts";
import { rescue } from "../src/core/rescue.ts";
import { sampleDocs } from "../src/core/sample.ts";
import { expandEvent, occursOn } from "../src/core/recur.ts";
import { DAY, fromYmd, startOf, utcToWall, wallToUtc, ymd } from "../src/core/time.ts";
import { at, input, job, MON } from "./helpers.ts";

const clock = new Clock("test");
const doc = (kind: Kind, id: string, f: Record<string, Json>): Doc => ({
  id, kind, f, c: Object.fromEntries(Object.keys(f).map((k) => [k, clock.next()])),
});
const task = (id: string, f: Record<string, Json> = {}) => doc("task", id, { title: id, estimate: 60, ...f });

describe("model", () => {
  it("presumes a block that has passed happened, asks once, and lets that lapse", () => {
    const w = readWorld([
      task("a", { estimate: 180 }),
      doc("session", "s1", { taskId: "a", occ: null, start: at(0, 9), end: at(0, 10), state: "done" }),
      doc("session", "s2", { taskId: "a", occ: null, start: at(0, 10), end: at(0, 11), state: "planned" }),
    ]);
    const soon = planInput(w, at(0, 12));
    expect(soon.jobs[0]!.remaining).toBe(60);
    expect(soon.workedToday).toBe(120);
    expect(pendingCheckIns(w, at(0, 12)).map((x) => x.s.id)).toEqual(["s2"]);
    const later = at(2, 12);
    expect(planInput(w, later).jobs[0]!.remaining).toBe(120);
    expect(pendingCheckIns(w, later)).toEqual([]);
  });
  it("plans nothing more for a task whose whole estimate is awaiting an answer", () => {
    const s = { taskId: "a", occ: null, start: at(0, 10), end: at(0, 11) };
    const asking = [task("a", { deadline: at(0, 17) }), doc("session", "s", { ...s, state: "planned" })];
    const p = planWorld(readWorld(asking), at(0, 12));
    expect(p.blocks).toEqual([]);
    expect(p.jobs.get("a")!.lateBy).toBeNull();
    const missed = planWorld(readWorld([asking[0]!, doc("session", "s", { ...s, state: "skipped" })]), at(0, 12));
    expect(missed.blocks).toHaveLength(1);
  });
  it("holds the current block in place", () => {
    const w = readWorld([
      task("a", { estimate: 120 }),
      doc("session", "s", { taskId: "a", occ: null, start: at(0, 9), end: at(0, 10, 30), state: "planned" }),
    ]);
    const p = planWorld(w, at(0, 9, 40));
    expect(p.blocks[0]).toMatchObject({ kind: "session", start: at(0, 9), end: at(0, 10, 30) });
    expect(p.blocks[1]).toMatchObject({ kind: "auto", start: at(0, 10, 40) - 10 + 0 });
  });
  it("gives a habit one instance a day until it is ticked off", () => {
    const f = { recur: { freq: "day", interval: 1, days: [], from: MON, until: null }, estimate: 30 };
    const w = readWorld([task("h", f), doc("tick", tickId("h", MON), { taskId: "h", day: MON, done: true })]);
    const p = planWorld(w, at(0, 9));
    expect(p.blocks.some((b) => b.occ === MON)).toBe(false);
    expect(p.blocks.filter((b) => b.occ === MON + 1)).toHaveLength(1);
  });
  it("replaces weekly hours on a day off", () => {
    const w = readWorld([task("a"), doc("day", "day:x", { day: MON, hours: null })]);
    expect(planWorld(w, at(0, 9)).blocks[0]!.start).toBe(at(1, 9));
  });
  it("reads garbage without falling over", () => {
    const w = readWorld([
      doc("task", "a", { title: 5, estimate: "lots", deadline: {}, priority: 9, recur: { from: "x" } }),
      doc("event", "e", { start: null, except: "no", recur: [] }),
      doc("settings", "settings", { hours: [1, 2], cap: -5, tz: "Mars/Base" }),
      doc("calendar", "c", { events: [1, ["u", "t", 5, 1], null] }),
    ]);
    expect(w.tasks[0]).toMatchObject({ title: "Untitled", estimate: 60, priority: 2, recur: null });
    expect(w.settings.tz).toBe("UTC");
    expect(w.calendars[0]!.events).toEqual([]);
    expect(() => planWorld(w, at(0, 9))).not.toThrow();
  });
  it("makes safe, distinct ids", () => {
    expect(tagId("réseaux")).toMatch(/^tag:[a-z0-9_~-]+$/);
    expect(sessionId("a", null, 5)).not.toBe(sessionId("a", 5, 5));
  });
});

describe("pace", () => {
  const history = (n: number, ratio: number) =>
    Array.from({ length: n }, (_, i) => [
      task(`d${i}`, { tag: "cs", estimate: 60, done: true }),
      doc("session", `s${i}`, { taskId: `d${i}`, occ: null, start: at(-i - 1, 9), end: at(-i - 1, 9) + 60 * ratio, state: "done" }),
    ]).flat();
  it("needs evidence before it believes anything", () => {
    expect(paceFor(learnPace(readWorld(history(2, 2))), "cs")).toBe(1);
    const f = paceFor(learnPace(readWorld(history(8, 1.5))), "cs");
    expect(f).toBeGreaterThan(1.35);
    expect(f).toBeLessThan(1.5);
    expect(paceFor(learnPace(readWorld(history(8, 1.5))), "maths")).toBe(1);
  });
  it("reserves the extra time", () => {
    const w = readWorld([...history(20, 1.5), task("new", { tag: "cs", estimate: 120 })]);
    expect(planInput(w, at(0, 9)).jobs[0]!.remaining).toBeGreaterThan(165);
  });
});

describe("rescue", () => {
  const inp = input([
    job("minor", 300, { deadline: at(1, 0), priority: 1, title: "Minor" }),
    job("major", 400, { deadline: at(1, 0), priority: 3 }),
  ]);
  it("offers only remedies that work", () => {
    const p = plan(inp);
    const found = rescue(inp, p, "minor");
    expect(found.map((r) => r.kind)).toEqual(["hours", "trim", "move"]);
    const hours = found.find((r) => r.kind === "hours")!;
    expect(hours).toMatchObject({ extra: 180 });
    const trim = found.find((r) => r.kind === "trim")!;
    expect(trim).toMatchObject({ to: 135 });
    const again = plan({ ...inp, jobs: inp.jobs.map((j) => (j.id === "minor" ? { ...j, remaining: 135 } : j)) });
    expect([...again.jobs.values()].every((j) => j.lateBy == null)).toBe(true);
  });
  it("does not suggest working late when the deadline is at six", () => {
    const six = { ...inp, jobs: inp.jobs.map((j) => ({ ...j, deadline: at(0, 18) })) };
    expect(rescue(six, plan(six), "minor").map((r) => r.kind)).toEqual(["trim", "move"]);
  });
  it("suggests who should give way", () => {
    const two = input([
      job("a", 400, { deadline: at(0, 18), title: "A", createdAt: 1 }),
      job("b", 400, { deadline: at(0, 18), title: "B", createdAt: 2 }),
    ]);
    const p = plan(two);
    const late = [...p.jobs].find(([, j]) => j.lateBy != null)![0];
    expect(rescue(two, p, late)).toContainEqual(expect.objectContaining({ kind: "yield", taskId: late === "a" ? "b" : "a" }));
  });
  it("says nothing about jobs that are fine", () => {
    expect(rescue(inp, plan(inp), "major")).toEqual([]);
  });
});

describe("repeats", () => {
  it("handles month ends, intervals and limits", () => {
    const r = { freq: "month" as const, interval: 1, days: [], from: fromYmd(2026, 1, 31)! };
    expect(occursOn(r, fromYmd(2026, 2, 28)!)).toBe(true);
    expect(occursOn(r, fromYmd(2026, 3, 28)!)).toBe(false);
    expect(occursOn({ ...r, until: fromYmd(2026, 2, 1)! }, fromYmd(2026, 2, 28)!)).toBe(false);
    const alt = { freq: "week" as const, interval: 2, days: [1, 3], from: MON };
    expect([0, 2, 7, 9, 14, 16].map((d) => occursOn(alt, MON + d))).toEqual([true, true, false, false, true, true]);
  });
  it("includes events that began yesterday, and skips cancelled dates", () => {
    const e = {
      id: "e", title: "", notes: "", start: at(0, 23), duration: 120, tag: null, busy: true, except: [MON + 1],
      recur: { freq: "day" as const, interval: 1, days: [], from: MON },
    };
    expect(expandEvent(e, MON + 1, MON + 3).map((o) => o.day - MON)).toEqual([0, 2]);
  });
});

describe("time zones", () => {
  it("round-trips through real instants, including across daylight saving", () => {
    const w = startOf(fromYmd(2026, 7, 1)!) + 600;
    for (const tz of ["America/New_York", "Asia/Kolkata", "Europe/London", "Pacific/Auckland", "UTC"]) {
      for (let d = 0; d < 366; d += 3) expect(utcToWall(wallToUtc(w + d * DAY, tz), tz)).toBe(w + d * DAY);
    }
    expect(new Date(wallToUtc(startOf(fromYmd(2026, 1, 5)!) + 540, "America/New_York")).toISOString()).toBe("2026-01-05T14:00:00.000Z");
  });
  it("moves times skipped by daylight saving forward", () => {
    const gap = startOf(fromYmd(2026, 3, 8)!) + 150; // 02:30 does not exist in New York
    expect(utcToWall(wallToUtc(gap, "America/New_York"), "America/New_York")).toBe(gap + 60);
  });
});

it("sample data plans cleanly at any hour of any day", () => {
  for (let h = 0; h < 24 * 7; h += 5) {
    const now = startOf(MON) + h * 60 + 7;
    const w = readWorld(sampleDocs(now, "UTC", new Clock("s"), { h24: false }));
    const p = planWorld(w, now);
    const late = [...p.jobs].filter(([, j]) => j.lateBy != null).map(([id]) => id);
    expect(late, `${ymd(Math.floor(now / DAY)).d} Jan, hour ${h % 24}`).toEqual([]);
    expect(p.leeway!.minutes).toBeGreaterThan(120);
  }
});
