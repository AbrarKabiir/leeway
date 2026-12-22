import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { plan, type Job, type PlanInput } from "../src/core/plan.ts";
import { DAY, dayOf, startOf } from "../src/core/time.ts";
import { at, input, job, MON } from "./helpers.ts";

/**
 * An independent answer to "can all of this be done?", by maximum flow from jobs
 * to stretches of free time. It shares no code or idea with the planner.
 */
function feasible(inp: PlanInput, jobs: Job[]): boolean {
  const live = jobs.filter((j) => j.deadline != null && j.remaining > 0);
  if (!live.length) return true;
  const marks = new Set<number>([inp.now]);
  for (const j of live) marks.add(Math.max(j.release, inp.now)).add(j.deadline!);
  for (const b of inp.busy) marks.add(b.start).add(b.end);
  const last = Math.max(...live.map((j) => dayOf(j.deadline!)));
  for (let d = dayOf(inp.now); d <= last; d++) {
    const h = inp.hoursOn(d);
    if (h) marks.add(startOf(d) + h.start).add(startOf(d) + h.end);
  }
  const m = [...marks].filter((x) => x >= inp.now).sort((a, b) => a - b);
  const cells: { s: number; e: number }[] = [];
  for (let i = 0; i + 1 < m.length; i++) {
    const [s, e] = [m[i]!, m[i + 1]!];
    const h = inp.hoursOn(dayOf(s));
    if (!h || s < startOf(dayOf(s)) + h.start || e > startOf(dayOf(s)) + h.end) continue;
    if (inp.busy.some((b) => b.start < e && b.end > s)) continue;
    cells.push({ s, e });
  }
  const n = 2 + live.length + cells.length;
  const cap = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  live.forEach((j, a) => {
    cap[0]![2 + a] = j.remaining;
    cells.forEach((c, b) => {
      if (c.s >= j.release && c.e <= j.deadline!) cap[2 + a]![2 + live.length + b] = c.e - c.s;
    });
  });
  cells.forEach((c, b) => (cap[2 + live.length + b]![1] = c.e - c.s));
  let flow = 0;
  for (;;) {
    const from = new Array<number>(n).fill(-1);
    from[0] = 0;
    const queue = [0];
    while (queue.length && from[1] === -1) {
      const u = queue.shift()!;
      for (let v = 0; v < n; v++) if (from[v] === -1 && cap[u]![v]! > 0) (from[v] = u), queue.push(v);
    }
    if (from[1] === -1) break;
    let f = Infinity;
    for (let v = 1; v !== 0; v = from[v]!) f = Math.min(f, cap[from[v]!]![v]!);
    for (let v = 1; v !== 0; v = from[v]!) (cap[from[v]!]![v]! -= f), (cap[v]![from[v]!]! += f);
    flow += f;
  }
  return flow === live.reduce((s, j) => s + j.remaining, 0);
}

const five = (min: number, max: number) => fc.integer({ min: min / 5, max: max / 5 }).map((x) => x * 5);
const arbJob = fc.record({
  remaining: five(5, 420),
  releaseIn: fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, five(0, 3 * DAY)),
  dueIn: fc.oneof({ weight: 1, arbitrary: fc.constant(null) }, { weight: 4, arbitrary: five(30, 5 * DAY) }),
  priority: fc.constantFrom(1 as const, 2 as const, 3 as const),
  energy: fc.constantFrom(null, "deep" as const, "light" as const),
});
const arbInput = fc
  .record({
    jobs: fc.array(arbJob, { minLength: 1, maxLength: 9 }),
    busy: fc.array(fc.tuple(five(0, 5 * DAY), five(5, 240)), { maxLength: 10 }),
    startMinute: five(0, DAY - 5),
    cap: fc.constantFrom(120, 240, 360, 1440),
    gap: fc.constantFrom(0, 5, 10, 15),
    chunk: fc.constantFrom([15, 60], [30, 90], [45, 120]),
    offDay: fc.integer({ min: 0, max: 4 }),
  })
  .map((r) => {
    const now = startOf(MON) + r.startMinute;
    return input(
      r.jobs.map((j, i) =>
        job(`j${i}`, j.remaining, {
          release: now + j.releaseIn,
          deadline: j.dueIn == null ? null : now + j.releaseIn + j.dueIn,
          priority: j.priority, energy: j.energy, createdAt: i,
        }),
      ),
      {
        now, cap: r.cap, gap: r.gap, minChunk: r.chunk[0]!, maxChunk: r.chunk[1]!,
        peak: { start: 540, end: 720 },
        busy: r.busy.map(([s, len]) => ({ start: now + s, end: now + s + len })),
        hoursOn: (d) => (d === MON + r.offDay ? null : { start: 540, end: 1080 }),
      },
    );
  });

const RUNS = { numRuns: 1500 };

describe("planner guarantees", () => {
  it("never overlaps blocks, never leaves working hours, never crosses an event, never starts early", async () => {
    await fc.assert(
      fc.property(arbInput, (inp) => {
        const p = plan(inp);
        let end = -Infinity;
        for (const b of p.blocks) {
          expect(b.start).toBeGreaterThanOrEqual(end);
          expect(b.end).toBeGreaterThan(b.start);
          expect(b.start).toBeGreaterThanOrEqual(inp.now);
          const h = inp.hoursOn(dayOf(b.start))!;
          expect(h).not.toBeNull();
          expect(b.start).toBeGreaterThanOrEqual(startOf(dayOf(b.start)) + h.start);
          expect(b.end).toBeLessThanOrEqual(startOf(dayOf(b.start)) + h.end);
          for (const e of inp.busy) expect(e.end <= b.start || e.start >= b.end).toBe(true);
          expect(b.start).toBeGreaterThanOrEqual(inp.jobs.find((j) => j.id === b.jobId)!.release);
          end = b.end;
        }
      }),
      RUNS,
    );
  });

  it("schedules exactly the work asked for", async () => {
    await fc.assert(
      fc.property(arbInput, (inp) => {
        const p = plan(inp);
        for (const j of inp.jobs) {
          const got = p.blocks.filter((b) => b.jobId === j.id).reduce((s, b) => s + b.end - b.start, 0);
          expect(got + p.jobs.get(j.id)!.unplaced).toBe(j.remaining);
        }
      }),
      RUNS,
    );
  });

  it("meets every deadline whenever that is possible at all", async () => {
    let yes = 0;
    await fc.assert(
      fc.property(arbInput, (inp) => {
        const p = plan(inp);
        const late = inp.jobs.filter((j) => p.jobs.get(j.id)!.lateBy != null);
        if (feasible(inp, inp.jobs)) {
          yes++;
          expect(late).toEqual([]);
        } else expect(late.length).toBeGreaterThan(0);
      }),
      RUNS,
    );
    expect(yes).toBeGreaterThan(200);
  });

  it("only lets a job be late if it cannot fit beside the ones kept on time", async () => {
    await fc.assert(
      fc.property(arbInput, (inp) => {
        const p = plan(inp);
        const kept = inp.jobs.filter((j) => j.deadline != null && p.jobs.get(j.id)!.lateBy == null);
        for (const j of inp.jobs) {
          const lateBy = p.jobs.get(j.id)!.lateBy;
          if (lateBy != null) expect(feasible(inp, [...kept, j])).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("reports leeway that is safe to use and cannot be exceeded", async () => {
    await fc.assert(
      fc.property(arbInput, (raw) => {
        // With no cap, leeway is exact, so the oracle can check both sides of it.
        const inp = { ...raw, cap: 1440 };
        const p = plan(inp);
        const l = p.leeway;
        if (!l || l.minutes < 0) return;
        expect(feasible({ ...inp, now: l.until }, inp.jobs)).toBe(true);
        expect(feasible({ ...inp, now: l.until + 5 }, inp.jobs)).toBe(false);
      }),
      RUNS,
    );
  });

  it("is deterministic", async () => {
    await fc.assert(
      fc.property(arbInput, (inp) => {
        expect(plan(inp)).toEqual(plan(inp));
      }),
      { numRuns: 200 },
    );
  });
});

describe("planner judgement", () => {
  it("keeps to the daily cap when nothing forces more", () => {
    const p = plan(input([job("a", 900)], { cap: 240 }));
    for (const d of p.days) expect(d.planned).toBeLessThanOrEqual(240);
    expect(p.stretch).toBeNull();
  });

  it("stretches the cap, no further than needed, when a deadline demands it", () => {
    const p = plan(input([job("a", 700, { deadline: at(1, 18) })], { cap: 240 }));
    expect(p.jobs.get("a")!.lateBy).toBeNull();
    expect(p.stretch).not.toBeNull();
    expect(p.stretch!.cap).toBeLessThanOrEqual(375);
    expect(p.stretch!.until).toBe(MON + 1);
  });

  it("puts deep work in peak hours and light work outside them", () => {
    const p = plan(
      input([job("mail", 60, { energy: "light" }), job("proof", 60, { energy: "deep" })], {
        peak: { start: 540, end: 660 }, gap: 0,
      }),
    );
    expect(p.blocks[0]!.jobId).toBe("proof");
    expect(p.blocks[0]!.why).toEqual({ kind: "peak", over: "mail" });
  });

  it("splits long work into chunks with breaks and leaves no scraps", () => {
    const p = plan(input([job("a", 200)]));
    expect(p.blocks.map((b) => b.end - b.start)).toEqual([90, 110]);
    expect(p.blocks[1]!.start - p.blocks[0]!.end).toBe(10);
    expect(p.blocks.map((b) => b.id)).toEqual(["a#1", "a#2"]);
  });

  it("gives up breaks before it gives up a deadline", () => {
    const p = plan(input([job("a", 540, { deadline: at(0, 18) })]));
    expect(p.jobs.get("a")!.lateBy).toBeNull();
    expect(p.leeway!.minutes).toBe(0);
  });

  it("sacrifices the least important job when not everything fits", () => {
    const p = plan(
      input([
        job("minor", 300, { deadline: at(0, 18), priority: 1 }),
        job("major", 400, { deadline: at(0, 18), priority: 3 }),
      ]),
    );
    expect(p.jobs.get("major")!.lateBy).toBeNull();
    expect(p.jobs.get("minor")!.lateBy).toBeGreaterThan(0);
    expect(p.leeway!.minutes).toBe(-160);
  });

  it("does not drop small jobs for one that was never possible", () => {
    const p = plan(
      input([
        job("tiny", 30, { deadline: at(0, 10), priority: 1 }),
        job("hopeless", 900, { deadline: at(0, 12), priority: 3 }),
      ]),
    );
    expect(p.jobs.get("tiny")!.lateBy).toBeNull();
    expect(p.jobs.get("hopeless")!.lateBy).toBeGreaterThan(0);
  });

  it("measures leeway in working minutes", () => {
    const p = plan(input([job("a", 120, { deadline: at(1, 18) })]));
    expect(p.leeway).toEqual({ minutes: 540 + 420, until: at(1, 16), criticalJob: "a" });
  });

  it("places morning habits before work and evening habits after it", () => {
    const h = { occ: MON, priority: 2 as const };
    const p = plan(
      input(
        [
          job("run", 45, { ...h, window: "morning", release: at(0, 6), deadline: at(0, 12) }),
          job("read", 30, { ...h, window: "evening", release: at(0, 17), deadline: at(0, 22) }),
        ],
        { now: at(0, 5) },
      ),
    );
    expect(p.blocks.map((b) => [b.jobId, b.start, b.end])).toEqual([
      ["run", at(0, 8, 15), at(0, 9)],
      ["read", at(0, 18), at(0, 18, 30)],
    ]);
  });

  it("skips a habit whose time has gone instead of calling it late", () => {
    const p = plan(
      input([job("run", 45, { occ: MON, window: "morning", release: at(0, 6), deadline: at(0, 12) })], { now: at(0, 13) }),
    );
    expect(p.blocks).toEqual([]);
    expect(p.skipped).toEqual(["run"]);
    expect(p.leeway).toBeNull();
  });

  it("works around pins and counts them toward the job", () => {
    const p = plan(
      input([job("a", 60)], { fixed: [{ id: "pin1", jobId: "a", start: at(0, 9), end: at(0, 10), kind: "pin" }] }),
    );
    expect(p.blocks.map((b) => [b.kind, b.start, b.id])).toEqual([
      ["pin", at(0, 9), "pin1"],
      ["auto", at(0, 10), "a#2"],
    ]);
  });

  it("survives having no working hours at all", () => {
    const p = plan(input([job("a", 60, { deadline: at(1, 0) }), job("b", 60)], { hoursOn: () => null }));
    expect(p.blocks).toEqual([]);
    expect(p.jobs.get("a")!.lateBy).toBeGreaterThan(0);
    expect(p.jobs.get("b")!.unplaced).toBe(60);
  });
});
