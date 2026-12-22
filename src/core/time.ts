/**
 * Wall time.
 *
 * Every time in Leeway is a "wall minute": the number of minutes since
 * 1970-01-01 00:00 *as read off the clock on the wall*, with no time zone.
 * A plan is about the clock on the wall, so days are always 1440 minutes long
 * and daylight saving cannot bend the grid. Conversion to real instants happens
 * only at the edges (calendar import, feed export, the focus timer).
 */
export type Wall = number;
/** Whole days since 1970-01-01. */
export type Day = number;

export const DAY = 1440;
/** Everything the planner places sits on this grid, in minutes. */
export const GRID = 5;

export const dayOf = (w: Wall): Day => Math.floor(w / DAY);
export const startOf = (d: Day): Wall => d * DAY;
export const minuteOf = (w: Wall): number => w - dayOf(w) * DAY;
/** 0 = Sunday. 1970-01-01 was a Thursday. */
export const weekday = (d: Day): number => (((d + 4) % 7) + 7) % 7;
export const weekStart = (d: Day, firstDay: number): Day => d - ((weekday(d) - firstDay + 7) % 7);

export const floorTo = (w: number, step: number) => Math.floor(w / step) * step;
export const ceilTo = (w: number, step: number) => Math.ceil(w / step) * step;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function ymd(d: Day): { y: number; m: number; d: number } {
  const t = new Date(d * 86_400_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** Returns null for dates that do not exist, such as 31 February. */
export function fromYmd(y: number, m: number, d: number): Day | null {
  const day = Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
  const back = ymd(day);
  return back.y === y && back.m === m && back.d === d ? day : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const isoDay = (d: Day): string => {
  const p = ymd(d);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};
export function parseIsoDay(s: string): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? fromYmd(+m[1]!, +m[2]!, +m[3]!) : null;
}

/** The device's wall clock. */
export function wallNow(at: Date = new Date()): Wall {
  return Math.floor(
    Date.UTC(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()) / 60_000,
  );
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(tz: string) {
  let f = zoneFormats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    zoneFormats.set(tz, f);
  }
  return f;
}

export function isZone(tz: string): boolean {
  try {
    zoneFormat(tz);
    return true;
  } catch {
    return false;
  }
}

export function utcToWall(ms: number, tz: string): Wall {
  const p: Record<string, number> = {};
  for (const part of zoneFormat(tz).formatToParts(ms)) p[part.type] = +part.value;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) / 60_000;
}

/**
 * Wall time in a zone to a real instant. A time skipped by a daylight-saving
 * jump maps to the instant just after it; a repeated one maps to its first pass.
 */
export function wallToUtc(w: Wall, tz: string): number {
  const guess = w * 60_000;
  const offset = (ms: number) => utcToWall(ms, tz) * 60_000 - floorTo(ms, 60_000);
  const before = guess - offset(guess - 86_400_000);
  if (utcToWall(before, tz) === w) return before;
  const after = guess - offset(guess + 86_400_000);
  return utcToWall(after, tz) === w ? after : before;
}

// ---------------------------------------------------------------- formatting

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
export const wd3 = (d: Day) => WEEKDAYS[weekday(d)]!.slice(0, 3);

export function fmtTime(w: Wall, h24 = false): string {
  const m = ((w % DAY) + DAY) % DAY;
  const h = Math.floor(m / 60);
  const mm = pad(m % 60);
  if (h24) return `${pad(h)}:${mm}`;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m % 60 ? ":" + mm : ""} ${h < 12 ? "am" : "pm"}`;
}

export function fmtRange(a: Wall, b: Wall, h24 = false): string {
  if (h24) return `${fmtTime(a, true)}–${fmtTime(b, true)}`;
  const [x, y] = [fmtTime(a), fmtTime(b)];
  return x.slice(-2) === y.slice(-2) ? `${x.slice(0, -3)}–${y}` : `${x} – ${y}`;
}

export function fmtDur(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  if (!h) return `${m}m`;
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** "today", "tomorrow", "Fri", or "Fri 12 Jan" once a bare weekday would be ambiguous. */
export function fmtDay(d: Day, today: Day): string {
  if (d === today) return "today";
  if (d === today + 1) return "tomorrow";
  if (d === today - 1) return "yesterday";
  const p = ymd(d);
  if (d > today && d < today + 7) return wd3(d);
  const year = p.y === ymd(today).y ? "" : ` ${p.y}`;
  return `${wd3(d)} ${p.d} ${MONTHS[p.m - 1]!.slice(0, 3)}${year}`;
}

/** Deadlines at midnight mean "by the end of the day before". */
export function fmtDeadline(w: Wall, today: Day, h24 = false): string {
  if (minuteOf(w) === 0) return fmtDay(dayOf(w) - 1, today);
  return `${fmtDay(dayOf(w), today)} ${fmtTime(w, h24)}`;
}
export const fmtWhen = (w: Wall, today: Day, h24 = false) => `${fmtDay(dayOf(w), today)} ${fmtTime(w, h24)}`;
