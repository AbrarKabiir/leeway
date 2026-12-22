/**
 * The planner.
 *
 * A pure function from (jobs, free time, now) to a plan. Two ideas do the work:
 *
 * 1. `simulate` runs earliest-deadline-first over the free time. With work that
 *    can be split, EDF is optimal: if it misses a deadline, every other schedule
 *    misses one too. So it is an exact test for "can this still be done?".
 *
 * 2. `place` builds the plan a person would want (deep work at peak hours, sane
 *    chunk sizes, breaks, important things first) one chunk at a time, but only
 *    accepts a chunk if `simulate` says everything left can still be finished.
 *    When nothing nice passes that guard, it takes the simulation's own next
 *    step, which passes by construction.
 *
 * Together: a deadline is reported late only if meeting it is impossible given
 * the other commitments, and comfort never costs a deadline.
 */
import { DAY, GRID, ceilTo, clamp, dayOf, floorTo, startOf, type Day, type Wall } from "./time.ts";
import type { Energy, Hours, Priority, Window } from "./types.ts";

export interface Job {
  id: string;
  taskId: string;
  /** The day, for one instance of a habit. */
  occ: Day | null;
  title: string;
  /** Minutes still to schedule, excluding time already fixed. */
  remaining: number;
  release: Wall;
  deadline: Wall | null;
  priority: Priority;
  energy: Energy | null;
  /** Set on habits that asked for a part of the day. */
  window: Window | null;
  createdAt: number;
}

/** Time already promised to a job: a pin, or the block under way right now. */
export interface Fixed {
  id: string;
  jobId: string;
  start: Wall;
  end: Wall;
  kind: "pin" | "session";
}

export interface PlanInput {
  now: Wall;
  jobs: Job[];
  busy: { start: Wall; end: Wall }[];
  fixed: Fixed[];
  /** Working hours for a given day. */
  hoursOn: (day: Day) => Hours | null;
  peak: Hours | null;
  cap: number;
  /** Task minutes already worked today; they count against today's cap. */
  workedToday: number;
  minChunk: number;
  maxChunk: number;
  gap: number;
}

export type Reason =
  | { kind: "pin" }
  | { kind: "now" }
  | { kind: "habit" }
  | { kind: "only" }
  | { kind: "late" }
  | { kind: "forced"; over: string | null }
  | { kind: "due" | "peak" | "priority" | "flow" | "light" | "order"; over: string };

export interface Block {
  /** Stable across replans (`job#n`), so the interface can glide a block to its new place. */
  id: string;
  jobId: string;
  taskId: string;
  occ: Day | null;
  start: Wall;
  end: Wall;
  part: number;
  parts: number;
  kind: "auto" | "pin" | "session";
  ref: string | null;
  why: Reason;
}

export interface JobPlan {
  finish: Wall | null;
  /** Minutes past the deadline, or null when on time. */
  lateBy: number | null;
  /** Minutes that found no room before the horizon. */
  unplaced: number;
}

export interface Leeway {
  /**
   * Working minutes that could be lost, starting now, with every deadline still
   * met. Negative when over-committed: the minutes that are missing.
   */
  minutes: number;
  /** The latest moment work can start again. */
  until: Wall;
  /** The job that would be late first. */
  criticalJob: string;
}

export interface DayLoad {
  day: Day;
  /** Working minutes not taken by events, from now on. */
  free: number;
  planned: number;
  cap: number;
}

export interface Plan {
  now: Wall;
  horizon: Day;
  blocks: Block[];
  jobs: Map<string, JobPlan>;
  /** Habit instances with no room on their day. */
  skipped: string[];
  /** Null when nothing has a deadline. */
  leeway: Leeway | null;
  /** Set when deadlines force longer days than the user asked for. */
  stretch: { cap: number; until: Day } | null;
  days: DayLoad[];
}

interface Seg {
  s: Wall;
  e: Wall;
  day: Day;
}

const MIN_HORIZON = 28;
const MAX_HORIZON = 90;
const WINDOWS: Record<Window, Hours> = {
  morning: { start: 360, end: 720 },
  afternoon: { start: 720, end: 1020 },
  evening: { start: 1020, end: 1320 },
};
export const windowHours = (w: Window) => WINDOWS[w];

export function subtract(segs: Seg[], holes: { start: Wall; end: Wall }[]): Seg[] {
  const sorted = holes.filter((h) => h.end > h.start).sort((a, b) => a.start - b.start);
  const out: Seg[] = [];
  for (const seg of segs) {
    let s = seg.s;
    for (const h of sorted) {
      if (h.start >= seg.e) break;
      if (h.end <= s) continue;
      if (h.start > s) out.push({ s, e: h.start, day: seg.day });
      s = Math.max(s, h.end);
    }
    if (s < seg.e) out.push({ s, e: seg.e, day: seg.day });
  }
  return out;
}

// ---------------------------------------------------------------- feasibility

/** A deadline job as the simulation sees it. Kept flat: this is the hot path. */
interface Load {
  i: number;
  rel: Wall;
  due: Wall;
  capped: boolean;
}

interface Sim {
  ok: boolean;
  /** Index of the job that missed. */
  missed: number;
  /** The first stretch of work the simulation did. */
  first: { i: number; s: Wall; e: Wall } | null;
}

/** Per-day limits on capped work: the day's cap less what is already spent. */
type Budget = (day: Day) => number;

function simulate(loads: Load[], rem: Float64Array, segs: Seg[], from: number, t0: Wall, budget: Budget): Sim {
  const left = rem.slice();
  let open = 0;
  let uncapped = 0;
  for (const l of loads) {
    if (left[l.i]! <= 0) continue;
    open++;
    if (!l.capped) uncapped++;
  }
  let first: Sim["first"] = null;
  let day = -1;
  let allowance = 0;
  let head = 0;

  for (let k = from; k < segs.length && open > 0; k++) {
    const seg = segs[k]!;
    if (seg.e <= t0) continue;
    if (seg.day !== day) {
      day = seg.day;
      allowance = budget(day);
    }
    let t = Math.max(seg.s, t0);
    // Today's allowance is gone and only capped work is left: on to the next day.
    if (allowance <= 0 && uncapped === 0) continue;
    while (t < seg.e && open > 0) {
      while (head < loads.length && left[loads[head]!.i]! <= 0) head++;
      // `loads` is sorted by deadline, so the first runnable one is the EDF choice.
      let pick: Load | null = null;
      let next = seg.e;
      for (let j = head; j < loads.length; j++) {
        const l = loads[j]!;
        if (left[l.i]! <= 0) continue;
        if (l.rel > t) {
          if (l.rel < next) next = l.rel;
          continue;
        }
        if (l.capped && allowance <= 0) continue;
        pick = l;
        break;
      }
      if (!pick) {
        // Nothing can run now. Anything whose deadline has gone by is a miss.
        const l = loads[head]!;
        if (l.due <= t) return { ok: false, missed: l.i, first };
        t = next;
        continue;
      }
      const run = Math.min(left[pick.i]!, next - t, pick.capped ? allowance : Infinity);
      if (t + run > pick.due) return { ok: false, missed: pick.i, first };
      if (!first) first = { i: pick.i, s: t, e: t + run };
      left[pick.i]! -= run;
      if (left[pick.i]! <= 0) {
        open--;
        if (!pick.capped) uncapped--;
      }
      if (pick.capped) allowance -= run;
      t += run;
    }
  }
  if (open > 0) {
    const l = loads.find((x) => left[x.i]! > 0)!;
    return { ok: false, missed: l.i, first };
  }
  return { ok: true, missed: -1, first };
}

// ---------------------------------------------------------------- planning

export function plan(input: PlanInput): Plan {
  const now = ceilTo(input.now, GRID);
  const today = dayOf(input.now);
  const minChunk = Math.max(GRID, ceilTo(input.minChunk, GRID));
  const maxChunk = Math.max(minChunk, ceilTo(input.maxChunk, GRID));
  const gap = ceilTo(input.gap, GRID);

  let last = today + MIN_HORIZON;
  for (const j of input.jobs) if (j.deadline != null) last = Math.max(last, dayOf(j.deadline) + 2);
  const horizon = Math.min(last, today + MAX_HORIZON);

  const jobs = input.jobs.map((j) => ({
    ...j,
    remaining: ceilTo(Math.max(0, j.remaining), GRID),
    release: ceilTo(Math.max(j.release, now), GRID),
    // A deadline beyond the horizon cannot be checked yet, so it does not constrain.
    deadline: j.deadline == null || j.deadline > startOf(horizon) ? null : floorTo(j.deadline, GRID),
  }));
  const index = new Map(jobs.map((j, i) => [j.id, i]));

  const holes = [
    ...input.busy.map((b) => ({ start: floorTo(b.start, GRID), end: ceilTo(b.end, GRID) })),
    ...input.fixed.map((f) => ({ start: floorTo(f.start, GRID), end: ceilTo(f.end, GRID) })),
  ];
  const hours: Seg[] = [];
  for (let d = today; d < horizon; d++) {
    const h = input.hoursOn(d);
    if (!h) continue;
    const s = Math.max(startOf(d) + ceilTo(h.start, GRID), now);
    const e = startOf(d) + floorTo(h.end, GRID);
    if (s < e) hours.push({ s, e, day: d });
  }

  const blocks: Block[] = [];
  const push = (i: number, start: Wall, end: Wall, why: Reason, kind: Block["kind"] = "auto", ref: string | null = null) =>
    blocks.push({
      id: "", jobId: jobs[i]!.id, taskId: jobs[i]!.taskId, occ: jobs[i]!.occ,
      start, end, part: 1, parts: 1, kind, ref, why,
    });

  const spent = new Map<Day, number>([[today, input.workedToday]]);
  const spend = (day: Day, m: number) => spent.set(day, (spent.get(day) ?? 0) + m);
  for (const f of input.fixed) {
    const i = index.get(f.jobId);
    if (i == null) continue;
    push(i, f.start, f.end, { kind: f.kind === "pin" ? "pin" : "now" }, f.kind, f.id);
    if (jobs[i]!.occ == null) spend(dayOf(f.start), f.end - f.start);
  }

  placeOffHours();
  const segs = subtract(hours, holes);

  const rem = Float64Array.from(jobs, (j) => j.remaining);
  const late = new Set<number>();
  const skipped = new Set<number>();
  let loads: Load[] = jobs
    .map((j, i) => ({ i, rel: j.release, due: j.deadline ?? Infinity, capped: j.occ == null }))
    .filter((l) => l.due < Infinity && rem[l.i]! > 0);
  const byDue = (a: Load, b: Load) => a.due - b.due || a.rel - b.rel || a.i - b.i;
  for (const l of loads) if (l.due <= now) (jobs[l.i]!.occ == null ? late : skipped).add(l.i);
  loads = loads.filter((l) => l.due > now).sort(byDue);

  const noCap: Budget = () => Infinity;
  const budgetFor = (cap: number, until: Day): Budget => (day) =>
    Math.max(0, (day <= until ? cap : input.cap) - (spent.get(day) ?? 0));
  const check = (set: Load[], budget: Budget, t = now) => simulate(set, rem, segs, 0, t, budget);

  dropImpossible();
  const stretch = findStretch();
  const capOn = (day: Day) => (stretch && day <= stretch.until ? stretch.cap : input.cap);
  const budget: Budget = (day) => Math.max(0, capOn(day) - (spent.get(day) ?? 0));

  const leeway = measureLeeway();
  place();

  return finish();

  /**
   * Personal habits ("run every morning") belong outside working hours when there
   * is room there. No work is ever planned in that time, so they can simply be put
   * down first without affecting anything else.
   */
  function placeOffHours() {
    for (const [i, j] of jobs.entries()) {
      if (j.occ == null || j.remaining <= 0) continue;
      const work = input.hoursOn(j.occ);
      if (!j.window && work) continue;
      const w = j.window ? WINDOWS[j.window] : { start: 540, end: 1260 };
      const s = Math.max(startOf(j.occ) + w.start, j.release);
      const e = Math.min(startOf(j.occ) + w.end, j.deadline ?? Infinity);
      if (s >= e) continue;
      const shifts = work ? [{ start: startOf(j.occ) + work.start, end: startOf(j.occ) + work.end }] : [];
      const near = holes.filter((h) => h.start < e && h.end > s);
      const free = subtract([{ s, e, day: j.occ }], [...near, ...shifts]).filter((x) => x.e - x.s >= j.remaining);
      const slot = j.window === "morning" ? free.at(-1) : free[0];
      if (!slot) continue;
      const start = j.window === "morning" && work ? slot.e - j.remaining : slot.s;
      push(i, start, start + j.remaining, { kind: "habit" });
      holes.push({ start, end: start + j.remaining });
      j.remaining = 0;
    }
  }

  /**
   * If not everything fits, decide what gives. Drop the least important job
   * competing for the time before the missed deadline (the largest, among equals)
   * until the rest fit; then put back anything that turns out to fit after all.
   */
  function dropImpossible() {
    const dropped: Load[] = [];
    for (;;) {
      const r = check(loads, noCap);
      if (r.ok) break;
      const due = jobs[r.missed]!.deadline!;
      let worst: Load | null = null;
      for (const l of loads) {
        if (l.due > due) break;
        if (!worst || weaker(l, worst)) worst = l;
      }
      dropped.push(worst!);
      loads = loads.filter((l) => l !== worst);
    }
    dropped.sort((a, b) => (weaker(a, b) ? 1 : -1));
    for (const l of dropped) {
      const trial = [...loads, l].sort(byDue);
      if (check(trial, noCap).ok) loads = trial;
      else if (jobs[l.i]!.occ != null) skipped.add(l.i);
      else late.add(l.i);
    }
  }

  function weaker(a: Load, b: Load): boolean {
    const [x, y] = [jobs[a.i]!, jobs[b.i]!];
    if (x.priority !== y.priority) return x.priority < y.priority;
    if ((x.occ != null) !== (y.occ != null)) return x.occ != null;
    if (rem[a.i] !== rem[b.i]) return rem[a.i]! > rem[b.i]!;
    return a.i > b.i;
  }

  /** The gentlest rise in daily hours, over the fewest days, that meets every deadline. */
  function findStretch(): Plan["stretch"] {
    if (check(loads, budgetFor(input.cap, -1)).ok) return null;
    let lo = input.cap;
    let hi = 2 * DAY; // more than any day holds, so the same as no cap
    while (hi - lo > 15) {
      const mid = floorTo((lo + hi) / 2, 15);
      if (check(loads, budgetFor(mid, horizon)).ok) hi = mid;
      else lo = mid;
    }
    let a = today;
    let b = horizon;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (check(loads, budgetFor(hi, mid)).ok) b = mid;
      else a = mid + 1;
    }
    return { cap: hi, until: b };
  }

  function measureLeeway(): Leeway | null {
    // Habits are excluded: skipping a run is not missing a deadline.
    const real = loads.filter((l) => jobs[l.i]!.occ == null);
    const lateJob = [...late].find((i) => rem[i]! > 0);
    if (lateJob != null) return { minutes: -shortfall(), until: now, criticalJob: jobs[lateJob]!.id };
    if (!real.length) return null;
    let lo = 0;
    let hi = Math.ceil((Math.max(...real.map((l) => l.due)) - now) / GRID);
    if (!check(real, budget).ok) return { minutes: 0, until: now, criticalJob: jobs[real[0]!.i]!.id };
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (check(real, budget, now + mid * GRID).ok) lo = mid;
      else hi = mid;
    }
    const until = now + lo * GRID;
    const perDay = new Map<Day, number>();
    for (const g of segs) {
      const m = Math.min(g.e, until) - g.s;
      if (m > 0) perDay.set(g.day, (perDay.get(g.day) ?? 0) + m);
    }
    let minutes = 0;
    for (const [day, m] of perDay) minutes += Math.min(m, budget(day));
    const miss = check(real, budget, until + GRID).missed;
    return { minutes, until, criticalJob: jobs[miss < 0 ? real[0]!.i : miss]!.id };
  }

  /** The most by which work due by some deadline exceeds the time before it. */
  function shortfall(): number {
    const due = jobs
      .map((j, i) => ({ due: j.deadline ?? Infinity, need: rem[i]! }))
      .filter((_, i) => jobs[i]!.occ == null)
      .filter((x) => x.due < Infinity && x.need > 0)
      .sort((a, b) => a.due - b.due);
    let need = 0;
    let worst: number = GRID;
    for (const d of due) {
      need += d.need;
      let room = 0;
      for (const g of segs) if (g.s < d.due) room += Math.min(g.e, d.due) - g.s;
      worst = Math.max(worst, need - room);
    }
    return worst;
  }

  function place() {
    const open = new Set<number>();
    jobs.forEach((_, i) => {
      if (rem[i]! > 0 && !skipped.has(i)) open.add(i);
    });
    // Free minutes from each segment on, to judge how much room a deadline has.
    const total = [0];
    for (const g of segs) total.push(total.at(-1)! + g.e - g.s);
    const freeUntil = (k: number, t: Wall, due: Wall) => {
      let n = k;
      while (n < segs.length && segs[n]!.e <= due) n++;
      const whole = total[n]! - total[k]! - (t - segs[k]!.s);
      return n < segs.length && segs[n]!.s < due ? whole + due - segs[n]!.s : whole;
    };

    let k = 0;
    let t = segs[0]?.s ?? 0;
    let prev = -1;
    let streak = 0;
    let resume = 0;

    while (k < segs.length && open.size) {
      const seg = segs[k]!;
      t = Math.max(t, seg.s);
      if (t >= seg.e) {
        k++;
        continue;
      }
      if (t - resume > 45) prev = -1;

      const room = seg.e - t;
      const allowance = budget(seg.day);
      const elective = Math.max(0, input.cap - (spent.get(seg.day) ?? 0));
      const candidates: { i: number; len: number; score: number; parts: Record<string, number> }[] = [];
      let nextRelease = Infinity;

      for (const i of open) {
        const j = jobs[i]!;
        if (j.release > t) {
          nextRelease = Math.min(nextRelease, j.release);
          continue;
        }
        const strict = j.deadline != null && !late.has(i);
        const limit = j.occ != null ? Infinity : strict || late.has(i) ? allowance : Math.min(allowance, elective);
        const len = chunk(rem[i]!, Math.min(room, limit, strict ? j.deadline! - t : Infinity), j.occ != null);
        if (len <= 0) continue;
        candidates.push({ i, len, ...score(i, t, k, prev, streak, freeUntil) });
      }
      candidates.sort((a, b) => b.score - a.score || jobs[a.i]!.createdAt - jobs[b.i]!.createdAt || a.i - b.i);

      const choice = candidates.find((c) => safe(c.i, c.len, t + c.len, k));
      if (choice) {
        const beaten = candidates.find((c) => c !== choice);
        commit(choice.i, t, t + choice.len, explain(choice, beaten, candidates[0] !== choice));
        continue;
      }

      // Nothing worth starting. Leave this time free if the deadlines allow it.
      const skipTo = Math.min(seg.e, nextRelease);
      if (check(loads, budget, skipTo).ok) {
        t = skipTo;
        continue;
      }
      // They do not: take the simulation's step, however short.
      const step = check(loads, budget, t).first;
      if (!step) {
        t = skipTo;
        continue;
      }
      t = step.s;
      while (segs[k]!.e <= t) k++;
      commit(step.i, step.s, Math.min(step.e, step.s + maxChunk), { kind: "forced", over: null });
    }

    function safe(i: number, len: number, resumeAt: Wall, k: number): boolean {
      const capped = jobs[i]!.occ == null;
      const day = segs[k]!.day;
      rem[i]! -= len;
      if (capped) spend(day, len);
      const ok = simulate(loads, rem, segs, k, resumeAt, budget).ok;
      rem[i]! += len;
      if (capped) spend(day, -len);
      return ok;
    }

    function commit(i: number, s: Wall, e: Wall, why: Reason) {
      const len = e - s;
      const joined = blocks.at(-1);
      if (joined && joined.kind === "auto" && joined.jobId === jobs[i]!.id && joined.end === s) joined.end = e;
      else push(i, s, e, why);
      rem[i]! -= len;
      if (jobs[i]!.occ == null) spend(dayOf(s), len);
      if (rem[i]! <= 0) open.delete(i);
      streak = prev === i ? streak + 1 : 1;
      prev = i;
      resume = e;
      // Take the break only if the deadlines can spare it.
      t = check(loads, budget, e + gap).ok ? e + gap : e;
    }
  }

  /** How long to work on something now: no overlong stretches, no useless scraps. */
  function chunk(left: number, room: number, whole: boolean): number {
    if (whole) return room >= left ? left : 0;
    if (left <= maxChunk * 1.25 && left <= room) return left;
    let len = Math.min(left, maxChunk, room);
    if (left - len > 0 && left - len < minChunk) len = floorTo(left - minChunk, GRID);
    return len >= minChunk ? len : 0;
  }

  function score(
    i: number, t: Wall, k: number, prev: number, streak: number,
    freeUntil: (k: number, t: Wall, due: Wall) => number,
  ) {
    const j = jobs[i]!;
    const parts: Record<string, number> = { due: 0, peak: 0, priority: 0, flow: 0, light: 0 };
    if (late.has(i)) parts.due = 60;
    else if (j.deadline != null) {
      const pressure = clamp(rem[i]! / Math.max(1, freeUntil(k, t, j.deadline)), 0, 1);
      parts.due = 45 * pressure + 26 * Math.exp(-(j.deadline - t) / (2.5 * DAY));
      if (j.occ != null) parts.due! *= 0.6;
    }
    parts.priority = 14 * (j.priority - 1);
    const m = t - startOf(dayOf(t));
    const atPeak = input.peak != null && m >= input.peak.start && m < input.peak.end;
    if (j.energy === "deep") parts.peak = atPeak ? 18 : -8;
    if (j.energy === "light") parts.light = atPeak ? -14 : 6;
    if (i === prev) parts.flow = streak < 2 ? 9 : -12;
    let total = 0;
    for (const v of Object.values(parts)) total += v;
    return { score: total, parts };
  }

  function explain(
    c: { i: number; parts: Record<string, number> },
    beaten: { i: number; parts: Record<string, number> } | undefined,
    guarded: boolean,
  ): Reason {
    if (jobs[c.i]!.occ != null) return { kind: "habit" };
    if (late.has(c.i)) return { kind: "late" };
    if (!beaten) return { kind: "only" };
    const over = jobs[beaten.i]!.title;
    if (guarded) return { kind: "forced", over };
    let best: "due" | "peak" | "priority" | "flow" | "light" | "order" = "order";
    let most = 1;
    for (const key of ["due", "peak", "priority", "flow", "light"] as const) {
      const lead = c.parts[key]! - beaten.parts[key]!;
      if (lead > most) [best, most] = [key, lead];
    }
    return { kind: best, over };
  }

  function finish(): Plan {
    blocks.sort((a, b) => a.start - b.start || a.end - b.end);
    const groups = new Map<string, Block[]>();
    for (const b of blocks) {
      const g = groups.get(b.jobId);
      if (g) g.push(b);
      else groups.set(b.jobId, [b]);
    }
    const result = new Map<string, JobPlan>();
    for (const [i, j] of jobs.entries()) {
      const mine = groups.get(j.id) ?? [];
      mine.forEach((b, n) => {
        b.part = n + 1;
        b.parts = mine.length;
        b.id = b.ref ?? `${j.id}#${n + 1}`;
      });
      const end = mine.length ? Math.max(...mine.map((b) => b.end)) : null;
      const due = input.jobs[i]!.deadline;
      const unplaced = skipped.has(i) ? 0 : rem[i]!;
      const lateBy = due == null || j.occ != null ? null
        : unplaced > 0 && due <= startOf(horizon) ? Math.max(1, startOf(horizon) - due)
        : end != null && end > due ? end - due : null;
      result.set(j.id, { finish: unplaced > 0 ? null : end, lateBy, unplaced });
    }

    const days: DayLoad[] = [];
    for (let d = today; d < horizon; d++) {
      let free = 0;
      for (const g of segs) if (g.day === d) free += g.e - g.s;
      let planned = 0;
      for (const b of blocks) if (dayOf(b.start) === d && b.occ == null) planned += b.end - b.start;
      const own = input.fixed.reduce((n, f) => n + (dayOf(f.start) === d ? f.end - f.start : 0), 0);
      days.push({ day: d, free: free + own, planned, cap: capOn(d) });
    }
    return {
      now: input.now, horizon, blocks, jobs: result,
      skipped: [...skipped].map((i) => jobs[i]!.id), leeway, stretch, days,
    };
  }
}
