/** A believable student's fortnight, built relative to now so it always looks alive. */
import { Clock, type Doc, type Json, type Kind } from "./doc.ts";
import { dayId, sessionId, tagId } from "./model.ts";
import { dayOf, startOf, weekday, type Wall } from "./time.ts";
import { DEFAULT_SETTINGS } from "./types.ts";

export function sampleDocs(now: Wall, tz: string, clock: Clock, prefs: { h24: boolean }): Doc[] {
  const today = dayOf(now);
  const docs: Doc[] = [];
  const add = (kind: Kind, id: string, f: Record<string, Json>) => {
    const c: Record<string, string> = {};
    for (const k of Object.keys(f)) c[k] = clock.next();
    docs.push({ id, kind, f, c });
  };
  const at = (day: number, h: number, m = 0) => startOf(today + day) + h * 60 + m;

  add("settings", "settings", {
    hours: [{ start: 660, end: 1080 }, ...Array.from({ length: 5 }, () => ({ start: 540, end: 1140 })), { start: 600, end: 960 }],
    peak: { start: 540, end: 720 }, cap: DEFAULT_SETTINGS.cap, h24: prefs.h24, tz,
  });
  (["cs", "maths", "writing", "life"] as const).forEach((name, hue) => add("tag", tagId(name), { name, hue }));

  const weekly = (days: number[]) => ({ freq: "week", interval: 1, days, from: today - 21, until: null });
  const event = (id: string, title: string, start: Wall, duration: number, tag: string | null, days?: number[]) =>
    add("event", id, { title, start, duration, tag, recur: days ? weekly(days) : null, except: [], notes: "", busy: true });
  event("sample-os", "Operating systems lecture", at(-21, 10), 90, "cs", [1, 3]);
  event("sample-la", "Linear algebra lecture", at(-21, 11), 90, "maths", [2, 4]);
  event("sample-sem", "History seminar", at(-21, 14), 120, "writing", [2]);
  event("sample-grp", "Project group", at(-21, 16), 90, "cs", [3, 5]);
  event("sample-din", "Dinner with Maya", at(2, 19, 30), 90, "life");
  event("sample-den", "Dentist", at(weekday(today + 3) === 0 ? 4 : 3, 14), 45, "life");

  let made = 0;
  const task = (id: string, title: string, estimate: number, o: Record<string, Json> = {}) =>
    add("task", id, {
      title, estimate, notes: "", deadline: null, notBefore: null, priority: 2, energy: null, window: null,
      tag: null, recur: null, done: false, doneAt: null, createdAt: now * 60_000 + made++, ...o,
    });
  task("sample-lab", "OS lab 3: write a scheduler", 270, {
    tag: "cs", deadline: at(5, 0), priority: 3, energy: "deep", notes: "Round robin first, then priority queues. Tests are in lab3/tests.",
  });
  task("sample-ps", "Linear algebra problem set 6", 150, { tag: "maths", deadline: at(3, 17), energy: "deep" });
  task("sample-essay", "History essay, first draft", 270, { tag: "writing", deadline: at(7, 0), energy: "deep" });
  task("sample-mail", "Reply about the internship", 20, { deadline: at(2, 12), energy: "light", priority: 3 });
  task("sample-read", "Read chapter 7: virtual memory", 90, { tag: "cs", deadline: at(6, 0) });
  task("sample-api", "Group project: API design", 150, { tag: "cs", deadline: at(9, 0) });
  task("sample-books", "Renew library books", 15, { tag: "life", energy: "light", deadline: at(2, 0) });
  task("sample-mid", "Revise for the linear algebra midterm", 360, { tag: "maths", deadline: at(12, 9), energy: "deep" });
  task("sample-notes", "Tidy lecture notes", 45, { energy: "light", priority: 1 });
  const habit = (id: string, title: string, estimate: number, days: number[], window: string | null) =>
    task(id, title, estimate, { recur: weekly(days), window, tag: "life" });
  habit("sample-run", "Run", 40, [1, 3, 5, 6], "morning");
  habit("sample-cards", "Flashcards", 20, [0, 1, 2, 3, 4, 5, 6], "evening");

  // A little history: enough for Leeway to have learned that CS work runs long.
  const past: [day: number, hour: number, title: string, tag: string, estimate: number, actual: number][] = [
    [-13, 9, "OS lab 1: processes", "cs", 120, 170], [-12, 13, "Linear algebra problem set 4", "maths", 120, 125],
    [-11, 9, "Source notes for the essay", "writing", 90, 100], [-10, 13, "Read chapter 5: threads", "cs", 60, 80],
    [-9, 9, "Annotated bibliography", "writing", 120, 150], [-8, 15, "Group project: proposal", "cs", 90, 115],
    [-7, 13, "Linear algebra problem set 5", "maths", 150, 140], [-6, 9, "OS lab 2: threads", "cs", 180, 240],
    [-5, 13, "Seminar reading", "writing", 60, 60], [-4, 9, "Essay outline", "writing", 90, 110],
    [-3, 13, "Eigenvalue practice", "maths", 60, 70], [-2, 9, "Read chapter 6: scheduling", "cs", 60, 85], [-1, 13, "Lab 3 set-up", "cs", 30, 40],
  ];
  past.forEach(([day, hour, title, tag, estimate, actual], i) => {
    const id = `sample-past-${i}`;
    const start = at(day, hour);
    task(id, title, estimate, { tag, done: true, doneAt: start + actual, createdAt: (start - 2880) * 60_000 });
    add("session", sessionId(id, null, start), { taskId: id, occ: null, start, end: start + actual, state: "done", startedAt: null });
  });
  if (weekday(today + 5) !== 0) add("day", dayId(today + 5), { day: today + 5, hours: { start: 600, end: 1020 } });
  return docs;
}
