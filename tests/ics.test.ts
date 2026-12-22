import { describe, expect, it } from "vitest";
import { exportIcs, importIcs } from "../src/core/ics.ts";
import { planWorld, readWorld } from "../src/core/model.ts";
import { fromYmd, startOf } from "../src/core/time.ts";
import { sampleDocs } from "../src/core/sample.ts";
import { Clock } from "../src/core/doc.ts";
import { at, MON } from "./helpers.ts";

const cal = (...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "X-WR-CALNAME:Uni", ...lines, "END:VCALENDAR"].join("\r\n");
const ev = (uid: string, ...l: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260101T000000Z", ...l, "END:VEVENT"];
const read = (text: string, tz = "America/New_York") => importIcs(text, { tz, from: MON - 14, to: MON + 100 });

describe("import", () => {
  it("converts zones to local wall time", () => {
    const r = read(
      cal(
        ...ev("utc", "DTSTART:20260105T150000Z", "DTEND:20260105T160000Z", "SUMMARY:UTC"),
        ...ev("la", "DTSTART;TZID=America/Los_Angeles:20260105T090000", "DURATION:PT1H30M", "SUMMARY:LA"),
        ...ev("win", "DTSTART;TZID=W. Europe Standard Time:20260105T180000", "DTEND;TZID=W. Europe Standard Time:20260105T190000", "SUMMARY:Berlin"),
        ...ev("float", "DTSTART:20260105T130000", "DTEND:20260105T140000", "SUMMARY:Floating"),
      ),
    );
    expect(r.name).toBe("Uni");
    expect(r.events.map((e) => [e[1], e[2] - at(0, 0), e[3] - e[2]])).toEqual([
      ["UTC", 600, 60], ["LA", 720, 90], ["Berlin", 720, 60], ["Floating", 780, 60],
    ].sort((a, b) => (a[1] as number) - (b[1] as number) || (a[2] as number) - (b[2] as number)));
  });
  it("expands repeats with exceptions, moved dates and cancellations", () => {
    const r = read(
      cal(
        ...ev("lec", "DTSTART;TZID=America/New_York:20260105T100000", "DTEND;TZID=America/New_York:20260105T110000",
          "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260122T000000Z", "EXDATE;TZID=America/New_York:20260107T100000", "SUMMARY:Lecture"),
        ...ev("lec", "RECURRENCE-ID;TZID=America/New_York:20260112T100000", "DTSTART;TZID=America/New_York:20260112T140000",
          "DTEND;TZID=America/New_York:20260112T150000", "SUMMARY:Lecture (moved)"),
        ...ev("lec", "RECURRENCE-ID;TZID=America/New_York:20260114T100000", "DTSTART;TZID=America/New_York:20260114T100000",
          "DTEND;TZID=America/New_York:20260114T110000", "STATUS:CANCELLED", "SUMMARY:Lecture"),
      ),
    );
    expect(r.events.map((e) => [e[1], e[2]])).toEqual([
      ["Lecture", at(0, 10)], ["Lecture (moved)", at(7, 14)], ["Lecture", at(14, 10)], ["Lecture", at(16, 10)],
    ]);
  });
  it("keeps repeating events at the same local time across daylight saving", () => {
    const r = read(cal(...ev("d", "DTSTART;TZID=America/New_York:20260302T090000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY;COUNT=3", "SUMMARY:x")));
    expect(r.events.map((e) => e[2] % 1440)).toEqual([540, 540, 540]);
  });
  it("skips free time, reads all-day events, and does not hang on endless rules", () => {
    const r = read(
      cal(
        ...ev("t", "DTSTART:20260105T150000Z", "DTEND:20260105T160000Z", "TRANSP:TRANSPARENT", "SUMMARY:free"),
        ...ev("h", "DTSTART;VALUE=DATE:20260106", "DTEND;VALUE=DATE:20260107", "SUMMARY:Holiday"),
        ...ev("old", "DTSTART:20200101T120000Z", "DURATION:PT5M", "RRULE:FREQ=DAILY", "SUMMARY:old"),
      ),
    );
    expect(r.events.find((e) => e[1] === "Holiday")!.slice(2)).toEqual([startOf(MON + 1), startOf(MON + 2)]);
    expect(r.events.some((e) => e[1] === "free")).toBe(false);
    expect(r.events.filter((e) => e[1] === "old")).toHaveLength(114);
  });
  it("explains itself when the file is not a calendar", () => {
    expect(() => read("<html>")).toThrow(/calendar/);
    expect(() => read("")).toThrow(/calendar/);
  });
});

describe("export", () => {
  it("writes a feed that reads back to the same times", () => {
    const now = at(0, 9);
    const docs = sampleDocs(now, "Asia/Tokyo", new Clock("s"), { h24: true });
    docs.find((d) => d.id === "sample-lab")!.f.title = "Lab; with, awkward \\ text 🎯 ".repeat(5).trim();
    const w = readWorld(docs);
    const p = planWorld(w, now);
    const text = exportIcs(w, p, { stamp: 0, events: false });
    for (const line of text.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    const back = importIcs(text, { tz: "Asia/Tokyo", from: MON - 1, to: MON + 100 });
    expect(back.events.map((e) => [e[2], e[3]])).toEqual(p.blocks.map((b) => [b.start, b.end]));
    expect(back.events.some((e) => e[1].startsWith("Lab; with, awkward \\ text 🎯"))).toBe(true);
    expect(fromYmd(2026, 1, 5)).toBe(MON);
  });
});
