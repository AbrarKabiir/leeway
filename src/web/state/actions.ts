/** Everything a person can do, as edits. Pure decisions about data; no interface here. */
import type { Json } from "../../core/doc.ts";
import { newId } from "../../core/doc.ts";
import { CHECK_IN_WINDOW, HUES, dayId, isTicked, jobId, sessionId, tagId, tickId } from "../../core/model.ts";
import { learnPace, paceFor } from "../../core/pace.ts";
import type { Parsed } from "../../core/parse.ts";
import type { Block, Plan } from "../../core/plan.ts";
import type { Occurrence } from "../../core/recur.ts";
import type { Remedy } from "../../core/rescue.ts";
import { DAY, dayOf, minuteOf, startOf, type Day, type Wall } from "../../core/time.ts";
import type { CalEvent, Hours, Recur, Session, Settings, Task, World } from "../../core/types.ts";
import type { Edit, Workspace } from "./workspace.ts";

const json = (x: unknown) => x as Json;

/** Edits that create a tag the first time it is used, in the least used colour. */
export function ensureTag(w: World, name: string | null): Edit[] {
  if (!name || w.tags.some((t) => t.name === name)) return [];
  const used = new Array<number>(HUES).fill(0);
  for (const t of w.tags) used[t.hue]!++;
  return [{ kind: "tag", id: tagId(name), set: { name, hue: used.indexOf(Math.min(...used)), gone: false } }];
}

export function itemFields(p: Parsed, createdAt: number): Record<string, Json> {
  const common = { title: p.title || "Untitled", notes: "", tag: p.tag, recur: json(p.recur) };
  return p.kind === "event"
    ? { ...common, start: p.start, duration: p.estimate, except: [], busy: true }
    : {
        ...common, estimate: p.estimate, deadline: p.deadline, notBefore: p.notBefore, priority: p.priority,
        energy: p.energy, window: p.window, done: false, doneAt: null, createdAt,
      };
}

export function add(ws: Workspace, p: Parsed): { id: string; kind: "task" | "event" } {
  const id = newId();
  ws.edit([...ensureTag(ws.world, p.tag), { kind: p.kind, id, set: itemFields(p, Date.now()) }], `add "${p.title || "Untitled"}"`);
  return { id, kind: p.kind };
}

export function update(ws: Workspace, kind: "task" | "event", id: string, set: Partial<Task> | Partial<CalEvent>, title: string) {
  const tag = "tag" in set ? ensureTag(ws.world, set.tag ?? null) : [];
  ws.edit([...tag, { kind, id, set: json(set) as Record<string, Json> }], `change "${title}"`);
}

export function remove(ws: Workspace, kind: "task" | "event", id: string, title: string) {
  const pins = kind === "task" ? ws.world.pins.filter((p) => p.taskId === id) : [];
  ws.edit([{ kind, id, set: { gone: true } }, ...pins.map((p): Edit => ({ kind: "pin", id: p.id, set: { gone: true } }))], `delete "${title}"`);
}

/** Credit a block that is under way, when the work it belongs to is finished or set aside. */
function closeSession(s: Session, now: Wall): Edit {
  const end = Math.max(s.start, Math.min(now, s.state === "active" ? now : s.end));
  return { kind: "session", id: s.id, set: end > s.start ? { state: "done", end, startedAt: null } : { state: "skipped", startedAt: null } };
}
const underWay = (w: World, taskId: string, occ: Day | null, now: Wall) =>
  w.sessions.filter((s) => s.taskId === taskId && s.occ === occ && (s.state === "active" || (s.state === "planned" && s.start <= now && s.end > now)));

export function complete(ws: Workspace, t: Task, occ: Day | null, now: Wall, done: boolean) {
  const w = ws.world;
  const edits: Edit[] = done ? underWay(w, t.id, occ, now).map((s) => closeSession(s, now)) : [];
  if (occ != null) edits.push({ kind: "tick", id: tickId(t.id, occ), set: { taskId: t.id, day: occ, done } });
  else edits.push({ kind: "task", id: t.id, set: { done, doneAt: done ? now : null } });
  ws.edit(edits, `${done ? "finish" : "reopen"} "${t.title}"`);
}

// ---------------------------------------------------------------- blocks

type BlockRef = Pick<Block, "taskId" | "occ" | "kind" | "ref">;

export function pinBlock(ws: Workspace, b: BlockRef, start: Wall, end: Wall, title: string) {
  const set = { taskId: b.taskId, occ: b.occ, start, end };
  const id = b.kind === "pin" ? b.ref! : newId();
  ws.edit([{ kind: "pin", id, set }], `move "${title}"`);
}
export const unpin = (ws: Workspace, id: string, title: string) =>
  ws.edit([{ kind: "pin", id, set: { gone: true } }], `unpin "${title}"`);

/** Moving one date of a repeating event detaches it from the series. */
export function moveEvent(ws: Workspace, o: Occurrence, start: Wall, duration: number) {
  const e = o.event;
  if (!e.recur) return ws.edit([{ kind: "event", id: e.id, set: { start, duration } }], `move "${e.title}"`);
  ws.edit(
    [
      { kind: "event", id: e.id, set: { except: [...e.except, o.day] } },
      { kind: "event", id: newId(), set: { title: e.title, notes: e.notes, tag: e.tag, busy: e.busy, start, duration, recur: null, except: [] } },
    ],
    `move "${e.title}"`,
  );
}
/** Move the whole series by however far one of its dates was moved. */
export function moveSeries(ws: Workspace, e: CalEvent, from: Wall, start: Wall, duration: number) {
  const shift = dayOf(start) - dayOf(from);
  const recur: Recur | null = e.recur && {
    ...e.recur, from: e.recur.from + shift, until: e.recur.until == null ? null : e.recur.until + shift,
    days: e.recur.days.map((d) => (((d + shift) % 7) + 7) % 7),
  };
  ws.edit(
    [{ kind: "event", id: e.id, set: { start: e.start + shift * DAY - minuteOf(e.start) + minuteOf(start), duration, recur: json(recur), except: e.except.map((d) => d + shift) } }],
    `move every "${e.title}"`,
  );
}
export const skipDate = (ws: Workspace, o: Occurrence) =>
  ws.edit([{ kind: "event", id: o.event.id, set: { except: [...o.event.except, o.day] } }], `remove one "${o.event.title}"`);

// ---------------------------------------------------------------- doing the work

export function startWork(ws: Workspace, t: Task, occ: Day | null, now: Wall, minutes: number) {
  const w = ws.world;
  const edits: Edit[] = w.sessions.filter((s) => s.state === "active").map((s) => closeSession(s, now));
  const held = w.sessions.find((s) => s.taskId === t.id && s.occ === occ && s.state === "planned" && s.start <= now && s.end > now);
  // Whatever else was meant to be happening now gives way.
  for (const s of w.sessions) if (s !== held && s.state === "planned" && s.start <= now && s.end > now) edits.push({ kind: "session", id: s.id, set: { state: "skipped" } });
  const id = held?.id ?? sessionId(t.id, occ, now);
  const end = held ? Math.max(held.end, now + 5) : now + Math.max(5, minutes);
  edits.push({ kind: "session", id, set: { taskId: t.id, occ, start: now, end, state: "active", startedAt: Date.now(), gone: false } });
  ws.edit(edits, `start "${t.title}"`);
}
export function stopWork(ws: Workspace, s: Session, now: Wall, title: string) {
  ws.edit([closeSession(s, now)], `stop "${title}"`);
}

/** "Not now": let go of the current block and keep the task out of the way for an hour. */
export function postpone(ws: Workspace, s: Session, t: Task, now: Wall) {
  const edits: Edit[] = [{ kind: "session", id: s.id, set: { state: "skipped", startedAt: null } }];
  if (s.occ == null) edits.push({ kind: "task", id: t.id, set: { notBefore: Math.max(t.notBefore ?? 0, now + 60) } });
  else edits.push({ kind: "tick", id: tickId(t.id, s.occ), set: { taskId: t.id, day: s.occ, done: true, skipped: true } });
  ws.edit(edits, `put off "${t.title}"`);
}

export type CheckIn = "worked" | "finished" | "missed";
export function checkIn(ws: Workspace, list: { s: Session; t: Task }[], answer: CheckIn, now: Wall) {
  const edits: Edit[] = [];
  for (const { s, t } of list) {
    edits.push({ kind: "session", id: s.id, set: { state: answer === "missed" ? "skipped" : "done" } });
    if (answer === "missed") continue;
    if (s.occ != null) edits.push({ kind: "tick", id: tickId(t.id, s.occ), set: { taskId: t.id, day: s.occ, done: true } });
    else if (answer === "finished") edits.push({ kind: "task", id: t.id, set: { done: true, doneAt: Math.min(now, s.end) } });
  }
  ws.edit(edits, list.length > 1 ? "answer the check-in" : `check in "${list[0]?.t.title}"`);
}

/** What the plan said would happen, kept so time that passed while the app was closed can be asked about. */
export type Promise = Pick<Block, "taskId" | "occ" | "start" | "end" | "kind" | "ref">;
export const promises = (p: Plan): Promise[] =>
  p.blocks
    .filter((b) => b.kind !== "session" && b.start < p.now + 2 * DAY)
    .map(({ taskId, occ, start, end, kind, ref }) => ({ taskId, occ, start, end, kind, ref }));

/** Turn planned blocks whose start has passed into sessions. Bookkeeping, so not undoable. */
export function beginBlocks(ws: Workspace, promised: Promise[], now: Wall) {
  const w = ws.world;
  const tasks = new Map(w.tasks.filter((t) => !t.done).map((t) => [t.id, t]));
  const edits: Edit[] = [];
  for (const b of promised) {
    if (b.start > now || b.end < now - CHECK_IN_WINDOW) continue;
    if (b.kind === "pin" && b.ref) edits.push({ kind: "pin", id: b.ref, set: { gone: true } });
    if (!tasks.has(b.taskId) || (b.occ != null && isTicked(w, b.taskId, b.occ))) continue;
    if (w.sessions.some((s) => s.state !== "skipped" && s.start < b.end && s.end > b.start)) continue;
    const id = sessionId(b.taskId, b.occ, b.start);
    if (ws.get(id)) continue;
    edits.push({ kind: "session", id, set: { taskId: b.taskId, occ: b.occ, start: b.start, end: b.end, state: "planned", startedAt: null } });
  }
  if (edits.length) ws.edit(edits);
}

// ---------------------------------------------------------------- room to breathe

export interface TimeOff {
  key: string;
  label: string;
  start: Wall;
  end: Wall;
}
export function timeOffOptions(now: Wall, hoursOn: (d: Day) => Hours | null): TimeOff[] {
  const today = dayOf(now);
  const t = Math.ceil(now / 5) * 5;
  const h = hoursOn(today);
  const out: TimeOff[] = [];
  const end = h ? startOf(today) + h.end : 0;
  if (h && t < end - 60) out.push({ key: "1h", label: "The next hour", start: t, end: t + 60 });
  if (h && t < end - 180) out.push({ key: "3h", label: "The next 3 hours", start: t, end: t + 180 });
  if (h && t < end) out.push({ key: "today", label: "The rest of today", start: t, end: startOf(today + 1) });
  let d = today + 1;
  while (d < today + 7 && !hoursOn(d)) d++;
  if (hoursOn(d)) out.push({ key: "day", label: d === today + 1 ? "All of tomorrow" : "", start: startOf(d), end: startOf(d + 1) });
  return out;
}
export function takeOff(ws: Workspace, o: TimeOff) {
  const edit: Edit =
    minuteOf(o.start) === 0 && o.end - o.start === DAY
      ? { kind: "day", id: dayId(dayOf(o.start)), set: { day: dayOf(o.start), hours: null, gone: false } }
      : { kind: "event", id: newId(), set: { title: "Time off", notes: "", start: o.start, duration: o.end - o.start, recur: null, except: [], tag: null, busy: true } };
  ws.edit([edit], "take time off");
}
export function setDayHours(ws: Workspace, day: Day, hours: Hours | null | undefined) {
  ws.edit([{ kind: "day", id: dayId(day), set: hours === undefined ? { gone: true } : { day, hours: json(hours), gone: false } }], "change the hours of one day");
}

export function applyRemedy(ws: Workspace, r: Remedy, late: Task) {
  switch (r.kind) {
    case "move":
    case "yield":
      return ws.edit([{ kind: "task", id: r.taskId, set: { deadline: r.to } }], "move a deadline");
    case "trim":
      return ws.edit([{ kind: "task", id: late.id, set: { estimate: trimmed(ws.world, late, r) } }], "trim a task");
    case "hours":
      return ws.edit(r.days.map((d): Edit => ({ kind: "day", id: dayId(d.day), set: { day: d.day, hours: json(d.hours), gone: false } })), "work longer days");
  }
}

export const saveSettings = (ws: Workspace, set: Partial<Settings>, label = "change settings") =>
  ws.edit([{ kind: "settings", id: "settings", set: json(set) as Record<string, Json> }], label);

/** Remedies speak of time left to do; an estimate also covers work already done, and is scaled by pace. */
export function trimmed(w: World, t: Task, r: { to: number; from: number }): number {
  const pace = w.settings.learnPace ? paceFor(learnPace(w), t.tag) : 1;
  return Math.max(5, Math.floor((t.estimate - (r.from - r.to) / pace) / 5) * 5);
}

/** Tasks in the order the plan gets to them. */
export function inPlanOrder(w: World, p: Plan): { t: Task; next: Block | null }[] {
  const first = new Map<string, Block>();
  for (const b of p.blocks) if (!first.has(b.taskId)) first.set(b.taskId, b);
  return w.tasks
    .filter((t) => !t.done)
    .map((t) => ({ t, next: first.get(t.id) ?? null }))
    .sort((a, b) => (a.next?.start ?? Infinity) - (b.next?.start ?? Infinity) || a.t.createdAt - b.t.createdAt);
}
export { jobId };
