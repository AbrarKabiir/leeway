import { dayOf, weekday, weekStart, ymd, type Day, WEEKDAYS, fromYmd } from "./time.ts";
import type { CalEvent, Recur } from "./types.ts";

const lastDayOfMonth = (y: number, m: number) => ymd(fromYmd(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1)! - 1).d;

export function occursOn(r: Recur, day: Day): boolean {
  if (day < r.from || (r.until != null && day > r.until)) return false;
  const every = Math.max(1, r.interval);
  switch (r.freq) {
    case "day":
      return (day - r.from) % every === 0;
    case "week": {
      const weeks = (weekStart(day, 1) - weekStart(r.from, 1)) / 7;
      return weeks % every === 0 && r.days.includes(weekday(day));
    }
    case "month": {
      const a = ymd(r.from);
      const b = ymd(day);
      const months = (b.y - a.y) * 12 + (b.m - a.m);
      // "The 31st" falls on the last day of shorter months.
      return months % every === 0 && b.d === Math.min(a.d, lastDayOfMonth(b.y, b.m));
    }
  }
}

export function nextOccurrence(r: Recur, from: Day): Day | null {
  const stop = Math.max(from, r.from) + 366 * Math.max(1, r.interval);
  for (let d = Math.max(from, r.from); d <= stop; d++) if (occursOn(r, d)) return d;
  return null;
}

export interface Occurrence {
  event: CalEvent;
  day: Day;
  start: number;
  end: number;
}

/** Every instance of an event that touches [from, to), given as days. */
export function expandEvent(e: CalEvent, from: Day, to: Day): Occurrence[] {
  if (!e.recur) {
    const end = e.start + e.duration;
    return end > from * 1440 && e.start < to * 1440 ? [{ event: e, day: dayOf(e.start), start: e.start, end }] : [];
  }
  const out: Occurrence[] = [];
  const minute = e.start - dayOf(e.start) * 1440;
  const reach = Math.ceil((minute + e.duration) / 1440) - 1;
  for (let d = from - Math.max(0, reach); d < to; d++) {
    if (!occursOn(e.recur, d) || e.except.includes(d)) continue;
    const start = d * 1440 + minute;
    if (start + e.duration > from * 1440) out.push({ event: e, day: d, start, end: start + e.duration });
  }
  return out;
}

export function describeRecur(r: Recur): string {
  const every = Math.max(1, r.interval);
  if (r.freq === "day") return every === 1 ? "Every day" : every === 2 ? "Every other day" : `Every ${every} days`;
  if (r.freq === "month") {
    const n = ymd(r.from).d;
    const s = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th";
    return `${every === 1 ? "Monthly" : `Every ${every} months`} on the ${n}${s}`;
  }
  const days = [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const key = days.join();
  const names =
    key === "1,2,3,4,5" ? "weekday" : key === "6,0" ? "weekend day"
    : days.length === 7 ? "day" : days.map((d) => WEEKDAYS[d]!.slice(0, 3)).join(", ");
  return every === 1 ? `Every ${names}` : every === 2 ? `Every other week, ${names}` : `Every ${every} weeks, ${names}`;
}
