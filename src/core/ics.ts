/** iCalendar in and out. Import flattens everything to plain instances in wall time. */
import ICAL from "ical.js";
import { DAY, dayOf, isZone, startOf, utcToWall, wallToUtc, type Day, type Wall } from "./time.ts";
import { expandEvent } from "./recur.ts";
import type { Plan } from "./plan.ts";
import type { World } from "./types.ts";

/** Stored compactly: [uid, title, start, end]. */
export type EventRow = [string, string, Wall, Wall];
export interface Imported {
  name: string | null;
  events: EventRow[];
  /** The calendar has more events in range than are kept. */
  truncated: boolean;
}

export const MAX_EVENTS = 1500;

/** Outlook writes Windows zone names. These cover the common ones. */
const WINDOWS_ZONES: Record<string, string> = {
  "Eastern Standard Time": "America/New_York", "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver", "US Mountain Standard Time": "America/Phoenix",
  "Pacific Standard Time": "America/Los_Angeles", "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu", "Atlantic Standard Time": "America/Halifax",
  "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris",
  "Central Europe Standard Time": "Europe/Budapest", "Central European Standard Time": "Europe/Warsaw",
  "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev", "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow", "Turkey Standard Time": "Europe/Istanbul", "Israel Standard Time": "Asia/Jerusalem",
  "Egypt Standard Time": "Africa/Cairo", "South Africa Standard Time": "Africa/Johannesburg",
  "Arabian Standard Time": "Asia/Dubai", "Arab Standard Time": "Asia/Riyadh", "Pakistan Standard Time": "Asia/Karachi",
  "India Standard Time": "Asia/Kolkata", "Bangladesh Standard Time": "Asia/Dhaka", "SE Asia Standard Time": "Asia/Bangkok",
  "China Standard Time": "Asia/Shanghai", "Singapore Standard Time": "Asia/Singapore", "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul", "AUS Eastern Standard Time": "Australia/Sydney", "E. Australia Standard Time": "Australia/Brisbane",
  "W. Australia Standard Time": "Australia/Perth", "New Zealand Standard Time": "Pacific/Auckland",
  "E. South America Standard Time": "America/Sao_Paulo", "Argentina Standard Time": "America/Buenos_Aires",
  "SA Pacific Standard Time": "America/Bogota", UTC: "UTC",
};

export function importIcs(text: string, opt: { tz: string; from: Day; to: Day }): Imported {
  let root: ICAL.Component;
  try {
    const parsed = ICAL.parse(text.replace(/^\uFEFF/, "").trim());
    root = new ICAL.Component((Array.isArray(parsed[0]) ? parsed[0] : parsed) as ConstructorParameters<typeof ICAL.Component>[0]);
  } catch {
    throw new Error("This is not a calendar file Leeway can read.");
  }
  if (root.name !== "vcalendar") throw new Error("This file has no calendar in it.");
  for (const z of root.getAllSubcomponents("vtimezone")) {
    const id = String(z.getFirstPropertyValue("tzid") ?? "");
    if (id && !ICAL.TimezoneService.has(id)) ICAL.TimezoneService.register(z);
  }

  const [lo, hi] = [startOf(opt.from), startOf(opt.to)];
  const rows: EventRow[] = [];
  const masters = new Map<string, ICAL.Event>();
  const overrides: ICAL.Component[] = [];
  const singles: ICAL.Event[] = [];
  for (const c of root.getAllSubcomponents("vevent")) {
    if (c.hasProperty("recurrence-id")) overrides.push(c);
    else {
      const e = new ICAL.Event(c, { strictExceptions: true });
      if (!e.startDate) continue;
      if (e.isRecurring()) masters.set(e.uid, e);
      else singles.push(e);
    }
  }
  for (const o of overrides) {
    const m = masters.get(String(o.getFirstPropertyValue("uid")));
    if (m) m.relateException(o);
    // The series itself may be missing when only one of its dates was shared.
    else singles.push(new ICAL.Event(o));
  }

  const skip = (e: ICAL.Event) => {
    const status = String(e.component.getFirstPropertyValue("status") ?? "").toUpperCase();
    const transparent = String(e.component.getFirstPropertyValue("transp") ?? "").toUpperCase() === "TRANSPARENT";
    return status === "CANCELLED" || transparent;
  };
  const add = (e: ICAL.Event, uid: string, start: Wall, end: Wall) => {
    if (end > lo && start < hi && end > start && !skip(e)) rows.push([uid.slice(0, 200), (e.summary || "Busy").slice(0, 200), start, end]);
  };

  for (const e of singles) {
    const start = toWall(e.startDate, e, "dtstart", opt.tz);
    add(e, e.uid ?? "", start, endOf(e, start, e.endDate, opt.tz));
  }
  for (const [uid, e] of masters) {
    const it = e.iterator();
    for (let n = 0, next = it.next(); next && n < 20_000; n++, next = it.next()) {
      if (toWall(next, e, "dtstart", opt.tz) >= hi) break;
      const o = e.getOccurrenceDetails(next);
      const start = toWall(o.startDate, o.item, "dtstart", opt.tz);
      add(o.item, `${uid}/${next.toString()}`, start, endOf(o.item, start, o.endDate, opt.tz));
    }
  }
  rows.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  const name = root.getFirstPropertyValue("x-wr-calname");
  return { name: name ? String(name).slice(0, 80) : null, events: rows.slice(0, MAX_EVENTS), truncated: rows.length > MAX_EVENTS };
}

function endOf(e: ICAL.Event, start: Wall, end: ICAL.Time, tz: string): Wall {
  return end ? toWall(end, e, e.component.hasProperty("dtend") ? "dtend" : "dtstart", tz) : start;
}

function toWall(t: ICAL.Time, e: ICAL.Event, prop: string, tz: string): Wall {
  const fields = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute) / 60_000;
  if (t.isDate) return fields;
  // Trust the platform's zone database over the rules embedded in the file.
  const named = String(e.component.getFirstProperty(prop)?.getParameter("tzid") ?? "");
  const zone = WINDOWS_ZONES[named] ?? named;
  if (zone && isZone(zone)) return utcToWall(wallToUtc(fields, zone), tz);
  if (t.zone && t.zone !== ICAL.Timezone.localTimezone) return utcToWall(t.toUnixTime() * 1000, tz);
  return fields;
}

// ---------------------------------------------------------------- export

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");

/** Lines are limited to 75 bytes, and a multi-byte character must not be cut. */
function fold(line: string): string {
  const enc = new TextEncoder();
  let out = "";
  let width = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (width + n > 74) {
      out += "\r\n ";
      width = 1;
    }
    out += ch;
    width += n;
  }
  return out;
}

/** The current plan as a calendar feed other apps can subscribe to. */
export function exportIcs(w: World, p: Plan, opt: { stamp: number; events: boolean }): string {
  const utc = (wall: Wall) => new Date(wallToUtc(wall, w.settings.tz)).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const stamp = new Date(opt.stamp).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Leeway//Plan//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Leeway plan", "REFRESH-INTERVAL;VALUE=DURATION:PT15M", "X-PUBLISHED-TTL:PT15M",
  ];
  const add = (uid: string, title: string, start: Wall, end: Wall, note = "") => {
    lines.push("BEGIN:VEVENT", `UID:${uid}@leeway`, `DTSTAMP:${stamp}`, `DTSTART:${utc(start)}`, `DTEND:${utc(end)}`, `SUMMARY:${esc(title)}`);
    if (note) lines.push(`DESCRIPTION:${esc(note)}`);
    lines.push("END:VEVENT");
  };
  const titles = new Map(w.tasks.map((t) => [t.id, t]));
  for (const b of p.blocks) {
    const t = titles.get(b.taskId);
    if (t) add(b.id.replace(/[^\w@#:-]/g, "-"), b.parts > 1 ? `${t.title} (${b.part}/${b.parts})` : t.title, b.start, b.end, t.notes);
  }
  if (opt.events) {
    const today = dayOf(p.now);
    for (const e of w.events)
      for (const o of expandEvent(e, today, today + 60)) add(`${e.id}-${o.day}`, e.title, o.start, o.end, e.notes);
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

export const importRange = (now: Wall) => ({ from: dayOf(now) - 14, to: dayOf(now) + 370 });
export const isAllDay = (e: { start: Wall; end: Wall }) => e.start % DAY === 0 && e.end % DAY === 0;
