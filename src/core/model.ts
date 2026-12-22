/** From stored documents to typed records, and from records to the planner's input. */
import { isGone, type Doc, type Json, type Kind } from "./doc.ts";
import { plan, windowHours, type Job, type Plan, type PlanInput } from "./plan.ts";
import { paceFor, type Pace, learnPace } from "./pace.ts";
import { expandEvent, occursOn } from "./recur.ts";
import { DAY, clamp, dayOf, isoDay, isZone, startOf, type Day, type Wall } from "./time.ts";
import {
  DEFAULT_SETTINGS, type CalEvent, type Calendar, type DayHours, type Hours, type Pin,
  type Recur, type Session, type Settings, type Tag, type Task, type Tick, type World,
} from "./types.ts";

export const HABIT_DAYS = 14;
export const HUES = 8;

export const jobId = (taskId: string, occ: Day | null) => (occ == null ? taskId : `${taskId}@${isoDay(occ)}`);
export const tickId = (taskId: string, day: Day) => `tick:${taskId}:${isoDay(day)}`;
export const dayId = (day: Day) => `day:${isoDay(day)}`;
/** The same block started on two devices must become one record, so its id is its identity. */
export const sessionId = (taskId: string, occ: Day | null, start: Wall) =>
  `ses:${taskId}:${occ == null ? "" : isoDay(occ)}:${start.toString(36)}`;
export const tagId = (name: string) =>
  "tag:" + Array.from(name, (ch) => (/[a-z0-9_-]/.test(ch) ? ch : `~${ch.codePointAt(0)!.toString(36)}`)).join("").slice(0, 110);

// Readers never trust a document: it may come from an older version or a hand-edited file.
const num = (x: Json | undefined, d: number, lo = -Infinity, hi = Infinity) =>
  typeof x === "number" && Number.isFinite(x) ? clamp(x, lo, hi) : d;
const numOr = (x: Json | undefined): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const str = (x: Json | undefined, d = "") => (typeof x === "string" ? x : d);
const strOr = (x: Json | undefined) => (typeof x === "string" && x ? x : null);
const oneOf = <T extends Json>(x: Json | undefined, all: readonly T[], d: T): T => (all.includes(x as T) ? (x as T) : d);
const obj = (x: Json | undefined): Record<string, Json> | null =>
  typeof x === "object" && x !== null && !Array.isArray(x) ? x : null;
const list = (x: Json | undefined): Json[] => (Array.isArray(x) ? x : []);

function hours(x: Json | undefined): Hours | null {
  const o = obj(x);
  if (!o) return null;
  const start = num(o.start, -1, 0, DAY);
  const end = num(o.end, -1, 0, DAY);
  return start < end ? { start, end } : null;
}

function recur(x: Json | undefined): Recur | null {
  const o = obj(x);
  if (!o || typeof o.from !== "number") return null;
  return {
    freq: oneOf(o.freq, ["day", "week", "month"] as const, "day"),
    interval: Math.round(num(o.interval, 1, 1, 366)),
    days: list(o.days).filter((d): d is number => typeof d === "number" && d >= 0 && d < 7),
    from: o.from, until: numOr(o.until),
  };
}

const READ = {
  settings: ({ f }: Doc): Settings => {
    const d = DEFAULT_SETTINGS;
    const week = list(f.hours);
    return {
      hours: week.length === 7 ? week.map(hours) : d.hours,
      peak: f.peak === undefined ? d.peak : hours(f.peak),
      cap: num(f.cap, d.cap, 15, DAY),
      minChunk: num(f.minChunk, d.minChunk, 5, 240),
      maxChunk: num(f.maxChunk, d.maxChunk, 15, 480),
      gap: num(f.gap, d.gap, 0, 60),
      h24: f.h24 === true,
      learnPace: f.learnPace !== false,
      tz: typeof f.tz === "string" && isZone(f.tz) ? f.tz : d.tz,
    };
  },
  task: ({ id, f }: Doc): Task => ({
    id, title: str(f.title, "Untitled"), notes: str(f.notes), estimate: num(f.estimate, 60, 5, 12_000),
    deadline: numOr(f.deadline), notBefore: numOr(f.notBefore), priority: oneOf(f.priority, [1, 2, 3], 2),
    energy: oneOf(f.energy, ["deep", "light", null], null),
    window: oneOf(f.window, ["morning", "afternoon", "evening", null], null),
    tag: strOr(f.tag), recur: recur(f.recur), done: f.done === true, doneAt: numOr(f.doneAt), createdAt: num(f.createdAt, 0),
  }),
  event: ({ id, f }: Doc): CalEvent => ({
    id, title: str(f.title, "Untitled"), notes: str(f.notes), start: Math.round(num(f.start, 0)),
    duration: num(f.duration, 60, 5, 60 * DAY), recur: recur(f.recur),
    except: list(f.except).filter((d): d is number => typeof d === "number"), tag: strOr(f.tag), busy: f.busy !== false,
  }),
  session: ({ id, f }: Doc): Session => ({
    id, taskId: str(f.taskId), occ: numOr(f.occ), start: num(f.start, 0), end: num(f.end, 0),
    state: oneOf(f.state, ["planned", "active", "done", "skipped"], "planned"), startedAt: numOr(f.startedAt),
  }),
  pin: ({ id, f }: Doc): Pin => ({ id, taskId: str(f.taskId), occ: numOr(f.occ), start: num(f.start, 0), end: num(f.end, 0) }),
  tick: ({ id, f }: Doc): Tick => ({ id, taskId: str(f.taskId), day: num(f.day, 0), done: f.done === true, skipped: f.skipped === true }),
  day: ({ id, f }: Doc): DayHours => ({ id, day: num(f.day, 0), hours: hours(f.hours) }),
  calendar: ({ id, f }: Doc): Calendar => ({
    id, name: str(f.name, "Calendar"), url: strOr(f.url), busy: f.busy !== false,
    fetchedAt: numOr(f.fetchedAt), error: strOr(f.error),
    events: list(f.events).flatMap((e) => {
      // Stored as [uid, title, start, end] tuples; a term's timetable is hundreds of rows.
      if (!Array.isArray(e) || typeof e[2] !== "number" || typeof e[3] !== "number" || e[3] <= e[2]) return [];
      return [{ uid: str(e[0]), title: str(e[1], "Busy"), start: e[2], end: e[3] }];
    }),
  }),
  tag: ({ id, f }: Doc): Tag => ({ id, name: str(f.name), hue: Math.round(num(f.hue, 0, 0, HUES - 1)) }),
};

export function readWorld(docs: Iterable<Doc>): World {
  const w: World = {
    settings: DEFAULT_SETTINGS, tasks: [], events: [], sessions: [], pins: [], ticks: [], dayHours: [], calendars: [], tags: [],
  };
  const into: Record<Exclude<Kind, "settings">, { push(x: never): unknown }> = {
    task: w.tasks, event: w.events, session: w.sessions, pin: w.pins, tick: w.ticks, day: w.dayHours, calendar: w.calendars, tag: w.tags,
  };
  for (const d of docs) {
    if (isGone(d)) continue;
    if (d.kind === "settings") w.settings = READ.settings(d);
    else into[d.kind].push(READ[d.kind](d) as never);
  }
  w.tasks.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  w.sessions.sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
  w.tags.sort((a, b) => a.name.localeCompare(b.name));
  return w;
}

export const isTicked = (w: World, taskId: string, day: Day) => w.ticks.some((t) => t.taskId === taskId && t.day === day && t.done);

/** Minutes of confirmed work on a job. */
export function workedOn(w: World, taskId: string, occ: Day | null): number {
  let m = 0;
  for (const s of w.sessions) if (s.taskId === taskId && s.occ === occ && s.state === "done") m += s.end - s.start;
  return m;
}

/** How long a block that passed unconfirmed is asked about, and presumed to have happened. */
export const CHECK_IN_WINDOW = 36 * 60;

/** Blocks whose time has passed without a word on how they went. */
export function pendingCheckIns(w: World, now: Wall): { s: Session; t: Task }[] {
  const tasks = new Map(w.tasks.map((t) => [t.id, t]));
  return w.sessions.flatMap((s) => {
    const t = tasks.get(s.taskId);
    if (!t || t.done || s.state !== "planned" || s.end > now || s.end < now - CHECK_IN_WINDOW) return [];
    return s.occ != null && isTicked(w, t.id, s.occ) ? [] : [{ s, t }];
  });
}

/** Everything the planner needs, and nothing it does not. */
export function planInput(w: World, now: Wall): PlanInput {
  const today = dayOf(now);
  const pace: Pace = w.settings.learnPace ? learnPace(w) : new Map();
  const live = (s: { taskId: string; occ: Day | null }) => tasks.has(s.taskId) && !(s.occ != null && ticked.has(jobId(s.taskId, s.occ)));
  const tasks = new Map(w.tasks.filter((t) => !t.done).map((t) => [t.id, t]));
  const ticked = new Set(w.ticks.filter((t) => t.done).map((t) => jobId(t.taskId, t.day)));

  const worked = new Map<string, number>();
  let workedToday = 0;
  for (const s of w.sessions) {
    if (s.state !== "done") continue;
    const id = jobId(s.taskId, s.occ);
    worked.set(id, (worked.get(id) ?? 0) + s.end - s.start);
    if (dayOf(s.start) === today && s.occ == null) workedToday += s.end - s.start;
  }
  // Someone busy working does not stop to say so. Until they answer, a block that has passed counts as
  // time spent, or the same work would be planned, and asked about, all over again. Unanswered, it lapses.
  const presumed = new Map<string, number>();
  for (const { s } of pendingCheckIns(w, now)) {
    const id = jobId(s.taskId, s.occ);
    presumed.set(id, (presumed.get(id) ?? 0) + s.end - s.start);
    if (dayOf(s.start) === today && s.occ == null) workedToday += s.end - s.start;
  }

  const fixed: PlanInput["fixed"] = [];
  for (const s of w.sessions) {
    if (!live(s)) continue;
    // The block under way holds its place; a running timer holds at least the next few minutes.
    const end = s.state === "active" ? Math.max(s.end, now + 5) : s.end;
    if ((s.state === "planned" || s.state === "active") && s.start <= now && end > now)
      fixed.push({ id: s.id, jobId: jobId(s.taskId, s.occ), start: s.start, end, kind: "session" });
  }
  for (const p of w.pins)
    if (p.start > now && live(p)) fixed.push({ id: p.id, jobId: jobId(p.taskId, p.occ), start: p.start, end: p.end, kind: "pin" });
  const held = new Map<string, number>();
  for (const f of fixed) held.set(f.jobId, (held.get(f.jobId) ?? 0) + f.end - f.start);

  const jobs: Job[] = [];
  const add = (t: Task, occ: Day | null, release: Wall, deadline: Wall | null) => {
    const id = jobId(t.id, occ);
    const done = worked.get(id) ?? 0;
    const need = occ == null ? t.estimate * paceFor(pace, t.tag) : t.estimate;
    // An open task that has used up its estimate still needs a little time to close.
    const left = Math.max(need - done, done > 0 ? 15 : 5) - (presumed.get(id) ?? 0);
    jobs.push({
      id, taskId: t.id, occ, title: t.title, remaining: Math.max(0, left - (held.get(id) ?? 0)),
      release, deadline, priority: t.priority, energy: t.energy, window: occ == null ? null : t.window, createdAt: t.createdAt,
    });
  };
  for (const t of tasks.values()) {
    if (!t.recur) {
      add(t, null, t.notBefore ?? now, t.deadline);
      continue;
    }
    const part = t.window ? windowHours(t.window) : { start: 0, end: DAY };
    for (let d = today; d < today + HABIT_DAYS; d++)
      if (occursOn(t.recur, d) && !ticked.has(jobId(t.id, d))) add(t, d, startOf(d) + part.start, startOf(d) + part.end);
  }

  const until = today + 92;
  const busy: PlanInput["busy"] = [];
  for (const e of w.events) if (e.busy) for (const o of expandEvent(e, today, until)) busy.push({ start: o.start, end: o.end });
  for (const c of w.calendars)
    if (c.busy) for (const e of c.events) if (e.end > now && e.start < until * DAY && e.end - e.start < DAY) busy.push(e);

  const special = new Map(w.dayHours.map((d) => [d.day, d.hours]));
  const s = w.settings;
  return {
    now, jobs, busy, fixed, workedToday,
    hoursOn: (d) => (special.has(d) ? special.get(d)! : s.hours[(((d + 4) % 7) + 7) % 7]!),
    peak: s.peak, cap: s.cap, minChunk: Math.min(s.minChunk, s.maxChunk), maxChunk: s.maxChunk, gap: s.gap,
  };
}

export const planWorld = (w: World, now: Wall): Plan => plan(planInput(w, now));
