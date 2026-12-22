import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parse, readDuration } from "../src/core/parse.ts";
import { fmtWhen, fromYmd, startOf } from "../src/core/time.ts";

// Tuesday 6 January 2026, 10:00.
const TUE = fromYmd(2026, 1, 6)!;
const now = startOf(TUE) + 600;
const p = (s: string, o = {}) => parse(s, { now, ...o });
const w = (day: number, h = 0, m = 0) => startOf(TUE + day) + h * 60 + m;

describe("tasks", () => {
  it.each([
    ["OS lab 4h by fri 5pm #cs !high", { title: "OS lab", estimate: 240, deadline: w(3, 17), tag: "cs", priority: 3 }],
    ["Essay draft due tomorrow", { title: "Essay draft", deadline: w(2), assumed: true, estimate: 60 }],
    ["essay by 5pm fri 90m", { title: "Essay", deadline: w(3, 17), estimate: 90 }],
    ["Read chapter 4 1h30 before thursday", { title: "Read chapter 4", estimate: 90, deadline: w(3) }],
    ["Problem set 3 2.5 hours due jan 12", { title: "Problem set 3", estimate: 150, deadline: w(7) }],
    ["Problem set due 12 jan at 11:59pm", { title: "Problem set", deadline: w(6, 23, 59) }],
    ["Buy milk tonight 15m", { title: "Buy milk", estimate: 15, notBefore: w(0, 17), deadline: w(1), window: "evening" }],
    ["Review notes tomorrow 45 min", { title: "Review notes", notBefore: w(1), deadline: w(2), estimate: 45 }],
    ["Call bank by 3", { title: "Call bank", deadline: w(0, 15) }],
    ["Submit form by 9am", { title: "Submit form", deadline: w(1, 9) }],
    ["Slides next fri", { title: "Slides", notBefore: w(10), deadline: w(11) }],
    ["Report due end of month", { title: "Report", deadline: w(26) }],
    ["Report due in 2 weeks", { title: "Report", deadline: w(15) }],
    ["Tidy repo after thursday by 2026-01-20 ~light", { title: "Tidy repo", notBefore: w(2), deadline: w(15), energy: "light" }],
    ["Half an hour of piano", { title: "Of piano", estimate: 30 }],
    ["Write tests 2 hours and 15 minutes", { title: "Write tests", estimate: 135 }],
    ["Laundry", { title: "Laundry", deadline: null, start: null, recur: null }],
  ])("%s", (text, want) => {
    expect(p(text)).toMatchObject({ kind: "task", ...want });
  });
});

describe("events", () => {
  it.each([
    ["Lunch with Sam tomorrow 12:30 45m", { title: "Lunch with Sam", start: w(1, 12, 30), estimate: 45 }],
    ["Gym 6-7pm", { title: "Gym", start: w(0, 18), estimate: 60 }],
    ["Dentist fri at 3", { title: "Dentist", start: w(3, 15), estimate: 60, assumed: true }],
    ["Seminar 11-1pm thu", { title: "Seminar", start: w(2, 11), estimate: 120 }],
    ["Standup at 9:15 for 15m", { title: "Standup", start: w(1, 9, 15), estimate: 15 }],
    ["Party sat 10pm-1am", { title: "Party", start: w(4, 22), estimate: 180 }],
    ["Office hours from 2 to 4pm wednesday", { title: "Office hours", start: w(1, 14), estimate: 120 }],
    ["Class 14:00-15:30 on jan 20", { title: "Class", start: w(14, 14), estimate: 90 }],
    ["Lunch noon", { title: "Lunch", start: w(0, 12) }],
    ["Exam 9 to 11 am friday", { title: "Exam", start: w(3, 9), estimate: 120 }],
  ])("%s", (text, want) => {
    const r = p(text);
    expect(r, r.start == null ? "no start" : fmtWhen(r.start, TUE)).toMatchObject({ kind: "event", ...want });
  });
});

describe("repeats", () => {
  it("reads repeating events", () => {
    expect(p("Algorithms lecture every tue and thu 10-11:30am")).toMatchObject({
      kind: "event", title: "Algorithms lecture", start: w(0, 10), estimate: 90, recur: { freq: "week", days: [2, 4], interval: 1 },
    });
    expect(p("Therapy every other monday at 4pm")).toMatchObject({
      kind: "event", title: "Therapy", start: w(6, 16), recur: { freq: "week", days: [1], interval: 2, from: TUE + 6 },
    });
    expect(p("Rent monthly at 9am on feb 1")).toMatchObject({ title: "Rent", start: w(26, 9), recur: { freq: "month" } });
  });
  it("reads habits, which have no time", () => {
    expect(p("Run 30m every morning")).toMatchObject({
      kind: "task", title: "Run", estimate: 30, window: "morning", recur: { freq: "day", interval: 1 }, deadline: null,
    });
    expect(p("Flashcards every weekday until feb 20 20m")).toMatchObject({
      title: "Flashcards", estimate: 20, recur: { freq: "week", days: [1, 2, 3, 4, 5], until: fromYmd(2026, 2, 20) },
    });
    expect(p("Gym 1h every mon, wed and fri")).toMatchObject({ title: "Gym", estimate: 60, recur: { days: [1, 3, 5] } });
    expect(p("Shift every mon-fri 9am to 5pm")).toMatchObject({ kind: "event", title: "Shift", estimate: 480, recur: { days: [1, 2, 3, 4, 5] } });
    expect(p("Gym 1h every mon, wed and fri")).toMatchObject({ recur: { from: TUE + 1 } });
    expect(p("Water plants every 3 days")).toMatchObject({ title: "Water plants", recur: { freq: "day", interval: 3 } });
  });
});

describe("restraint", () => {
  it.each([
    "Read War and Peace", "May the 4th be with you", "Ask Mark about the march", "Fix bug 1234", "Buy 2 lamps",
    "Watch 1917", "Section 3.2 proofs", "Email prof. Friday-Smith", "Meet the second reader", "Ch. 5-7 summary",
  ])("leaves %s alone", (text) => {
    const r = p(text);
    if (text.startsWith("May")) return expect(r.title).toContain("be with you");
    expect(r.title).toBe(text);
    expect(r.kind).toBe("task");
    expect(r.tokens).toEqual([]);
  });
  it("treats quoted text as literal", () => {
    expect(p('Watch "Friday Night Lights" tomorrow 1h')).toMatchObject({ title: "Watch Friday Night Lights", notBefore: w(1) });
  });
  it("hands a phrase back when asked to ignore it", () => {
    expect(p("Plan friday talk 1h", { ignore: ["friday"] })).toMatchObject({ title: "Plan friday talk", deadline: null, estimate: 60 });
  });
  it("respects day-first dates", () => {
    expect(p("Pay 3/2", { dayFirst: true }).notBefore).toBe(startOf(fromYmd(2026, 2, 3)!));
    expect(p("Pay 3/2").notBefore).toBe(startOf(fromYmd(2026, 3, 2)!));
  });
  it("ignores dates that do not exist", () => {
    expect(p("Thing due feb 31").deadline).toBeNull();
  });
});

it("never throws, and token spans always match the text", async () => {
  const words = fc.constantFrom(
    "every", "by", "due", "fri", "5pm", "5", "-", "to", "at", "tomorrow", "2h", "30m", "#x", "!", "lab", "jan", "31", "until",
    "next", "week", "in", "3", "days", "noon", "from", "morning", "~deep", "1/2", "99", '"', ",", "and", "12:30", "é", "🎯",
  );
  await fc.assert(
    fc.property(fc.oneof(fc.string({ unit: "grapheme" }), fc.array(words, { maxLength: 9 }).map((a) => a.join(" "))), (s) => {
      const r = p(s);
      for (const t of r.tokens) {
        expect(s.slice(t.start, t.end)).toBe(t.text);
        expect(t.label.length).toBeGreaterThan(0);
      }
      for (let i = 1; i < r.tokens.length; i++) expect(r.tokens[i]!.start).toBeGreaterThanOrEqual(r.tokens[i - 1]!.end);
      expect(Number.isFinite(r.estimate)).toBe(true);
      if (r.kind === "event") expect(Number.isFinite(r.start)).toBe(true);
    }),
    { numRuns: 5000 },
  );
});

it("reads durations typed into a field", () => {
  expect(["90", "2", "1h30", "2.5h", "1:15", "45 min", "1h 30m", "x", "", "0", "3h lab"].map(readDuration)).toEqual([90, 120, 90, 150, 75, 45, 90, null, null, null, null]);
});
