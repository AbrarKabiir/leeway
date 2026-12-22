/**
 * Quick add: one line of plain English to a task, event or habit.
 *
 * A recursive-descent scan over the text. Each recognised phrase claims its span;
 * whatever is left over is the title. Nothing is guessed silently: every span is
 * returned as a token, so the interface can show what was understood and let the
 * user turn any of it back into plain words.
 */
import {
  DAY, clamp, dayOf, fmtDay, fmtDeadline, fmtDur, fmtRange, fmtTime, fromYmd,
  minuteOf, startOf, weekday, weekStart, ymd, type Day, type Wall,
} from "./time.ts";
import { describeRecur, nextOccurrence } from "./recur.ts";
import type { Energy, Priority, Recur, Window } from "./types.ts";

export type TokenKind = "tag" | "priority" | "energy" | "recur" | "when" | "due" | "after" | "duration" | "window";
export interface Token {
  kind: TokenKind;
  start: number;
  end: number;
  text: string;
  label: string;
}

export interface Parsed {
  kind: "task" | "event";
  title: string;
  tokens: Token[];
  estimate: number;
  /** No duration was given, so `estimate` is only a default. */
  assumed: boolean;
  start: Wall | null;
  deadline: Wall | null;
  notBefore: Wall | null;
  recur: Recur | null;
  window: Window | null;
  tag: string | null;
  priority: Priority;
  energy: Energy | null;
}

export interface ParseOptions {
  now: Wall;
  h24?: boolean;
  /** Read 3/4 as the 3rd of April. */
  dayFirst?: boolean;
  /** Phrases the user has chosen to keep as plain words. */
  ignore?: readonly string[];
}

const DAYS: Record<string, number> = {};
["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].forEach((n, i) => {
  DAYS[n] = i;
  DAYS[n.slice(0, 3)] = i;
});
Object.assign(DAYS, { tues: 2, weds: 3, thur: 4, thurs: 4 });
const MONTH: Record<string, number> = {};
["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].forEach(
  (n, i) => {
    MONTH[n] = i + 1;
    MONTH[n.slice(0, 3)] = i + 1;
  },
);
MONTH.sept = 9;

const alt = (o: Record<string, number>) => Object.keys(o).sort((a, b) => b.length - a.length).join("|");
const DAY_RE = `(?:${alt(DAYS)})`;
const MON_RE = `(?:${alt(MONTH)})`;
const END = "(?![\\p{L}\\p{N}])";
/** As END, but "Friday-Smith" is a name, not a day. */
const WORD_END = "(?![\\p{L}\\p{N}]|-\\p{L})";
const re = (src: string) => new RegExp(src, "iuy");

const R = {
  rel: re(`(today|tonight|tomorrow|tmrw|tmr|day after tomorrow)${WORD_END}`),
  weekday: re(`(?:(next|this)\\s+)?(${DAY_RE})${WORD_END}`),
  inN: re(`in\\s+(\\d{1,3}|a|an|one|two|three)\\s+(day|week)s?${END}`),
  endOf: re(`(?:the\\s+)?end\\s+of\\s+(?:the\\s+|this\\s+)?(day|week|month)${END}`),
  nextWeek: re(`next\\s+week${END}`),
  monthDay: re(`(${MON_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${END}(?!:)`),
  dayMonth: re(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON_RE})(?:\\s+(\\d{4}))?${END}`),
  iso: re(`(\\d{4})-(\\d{2})-(\\d{2})${END}`),
  slash: re(`(\\d{1,2})/(\\d{1,2})(?:/(\\d{4}|\\d{2}))?${END}(?!/)`),
  clock: re(`(\\d{1,2})(?::([0-5]\\d))?\\s*(a\\.?m\\.?|p\\.?m\\.?)${END}|([01]?\\d|2[0-3]):([0-5]\\d)${END}|(noon|midday|midnight)${END}`),
  bare: re(`(\\d{1,2})${END}(?!\\s*[/:.%]\\s*\\d)`),
  dash: re("\\s*(?:-|–|—|to|until|till)\\s*"),
  hours: re(
    `(?:for\\s+)?(?:(\\d{1,2}(?:\\.\\d{1,2})?)\\s*(?:hours|hour|hrs|hr|h)(?:\\s*(?:and\\s+)?(\\d{1,2})\\s*(?:minutes|minute|mins|min|m)?)?|(half\\s+an?\\s+hour|half\\s+hour)|(an?\\s+hour(?:\\s+and\\s+a\\s+half)?))${END}`,
  ),
  mins: re(`(?:for\\s+)?(\\d{1,3})\\s*(?:minutes|minute|mins|min|m)${END}`),
  tag: /(^|\s)#([\p{L}\p{N}][\p{L}\p{N}_-]*)/u,
  prio: /(^|\s)(!(?:high|low|normal)|!{1,3})(?=\s|$)/iu,
  energy: /(^|\s)~(deep|light)(?=\s|$)/iu,
  due: re(`(?:(?:is\\s+)?due(?:\\s+(?:by|on|at))?|by|before|no\\s+later\\s+than|deadline)\\s+`),
  after: re(`(?:not\\s+before|after|starting|from)\\s+`),
  on: re("(?:on|at|@|from)\\s*"),
  sep: re("(?:\\s*,\\s*|\\s+)(?:(?:at|on|@|from)\\s+)?"),
  window: re(`(?:in\\s+the\\s+)(morning|afternoon|evening)${END}`),
  every: re(`(?:every\\s+(other\\s+|\\d{1,2}\\s+)?|(daily|weekly|monthly|weekdays|mornings|evenings)${END})`),
  unit: re(`(days?|weekdays?|weekends?|weeks?|months?|mornings?|afternoons?|evenings?|nights?)${END}`),
  dayName: re(`(${DAY_RE})s?${END}`),
  dayRange: re(`\\s*(?:-|–|to|through|thru)\\s*(${DAY_RE})${END}`),
  listSep: re("\\s*(?:,\\s*and\\s+|,|/|&|\\+|and\\s)\\s*"),
  until: re("\\s*,?\\s*(?:until|till|through|ending)\\s+"),
};

const WINDOW_NAME: Record<Window, string> = { morning: "Morning", afternoon: "Afternoon", evening: "Evening" };
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };

interface When {
  day: Day | null;
  time: number | null;
  /** End of a time range, in minutes after `time`. */
  span: number | null;
  window: Window | null;
  end: number;
}

export function parse(text: string, opt: ParseOptions): Parsed {
  const { now, h24 = false } = opt;
  const today = dayOf(now);
  const ignore = new Set((opt.ignore ?? []).map((s) => s.toLowerCase()));
  const tokens: Token[] = [];
  /** Same length as the text, with claimed and quoted characters blanked out. */
  let work = text.replace(/"[^"]*"/g, (m) => "\u0000".repeat(m.length));

  const at = (r: RegExp, i: number): RegExpExecArray | null => {
    r.lastIndex = i;
    return r.exec(work);
  };
  const claim = (kind: TokenKind, start: number, end: number, label: string): boolean => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const t = raw.trim();
    // Blank the span either way, so an ignored phrase is not picked up in part.
    work = work.slice(0, start) + "\u0000".repeat(end - start) + work.slice(end);
    if (ignore.has(t.toLowerCase())) return false;
    tokens.push({ kind, start: start + lead, end: start + lead + t.length, text: t, label });
    return true;
  };

  let tag: string | null = null;
  let priority: Priority = 2;
  let energy: Energy | null = null;
  let recur: Recur | null = null;
  let window: Window | null = null;
  let duration: number | null = null;
  let when: When | null = null;
  let due: Wall | null = null;
  let after: Wall | null = null;

  let m = R.tag.exec(work);
  if (m && claim("tag", m.index, m.index + m[0].length, `#${m[2]}`)) tag = m[2]!.toLowerCase();
  m = R.prio.exec(work);
  if (m) {
    const p: Priority = m[2]!.toLowerCase() === "!low" ? 1 : m[2]!.toLowerCase() === "!normal" ? 2 : 3;
    if (claim("priority", m.index, m.index + m[0].length, ["Low", "Normal", "High"][p - 1] + " priority")) priority = p;
  }
  m = R.energy.exec(work);
  if (m) {
    const e = m[2]!.toLowerCase() as Energy;
    if (claim("energy", m.index, m.index + m[0].length, e === "deep" ? "Deep work" : "Light work")) energy = e;
  }

  // One pass, left to right, trying each kind of phrase at every word start.
  for (let i = 0; i < work.length; i++) {
    if (!/[\p{L}\p{N}@]/u.test(work[i]!) || (i > 0 && /[\p{L}\p{N}'’.$€£#-]/u.test(work[i - 1]!))) continue;

    if (!recur) {
      const e = readRecur(i);
      if (e) {
        if (claim("recur", i, e.end, "")) {
          recur = e.recur;
          window ??= e.window;
          tokens.at(-1)!.label = describeRecur(recur) + (e.window ? `, ${e.window}` : "");
        }
        i = e.end - 1;
        continue;
      }
    }
    let p = at(R.due, i);
    if (p && due == null) {
      const w = readWhen(i + p[0].length, true);
      if (w && w.span == null) {
        const d = resolveDue(w);
        if (claim("due", i, w.end, `Due ${fmtDeadline(d, today, h24)}`)) due = d;
        i = w.end - 1;
        continue;
      }
    }
    p = at(R.after, i);
    if (p && after == null) {
      const w = readWhen(i + p[0].length, true);
      // "from 2 to 4" is a time range, not a start date.
      if (w && w.span == null && (w.day != null || !/^from/i.test(p[0]))) {
        const d = w.day ?? (w.time! > minuteOf(now) ? today : today + 1);
        const a = startOf(d) + (w.time ?? 0);
        if (claim("after", i, w.end, `Not before ${w.time == null ? fmtDay(d, today) : `${fmtDay(d, today)} ${fmtTime(a, h24)}`}`)) after = a;
        i = w.end - 1;
        continue;
      }
    }
    const dur = readDuration(i);
    if (dur && duration == null) {
      if (claim("duration", i, dur.end, fmtDur(dur.min))) duration = dur.min;
      i = dur.end - 1;
      continue;
    }
    if (!when) {
      const on = at(R.on, i);
      const skip = on?.[0].length ?? 0;
      const w = (skip ? readWhen(i + skip, /^(at|@|from)/i.test(on![0])) : null) ?? readWhen(i, false);
      if (w) {
        if (claim("when", i, w.end, "")) when = w;
        i = w.end - 1;
        continue;
      }
    }
    const win = at(R.window, i);
    if (win && !window) {
      const w = win[1]!.toLowerCase() as Window;
      if (claim("window", i, i + win[0].length, WINDOW_NAME[w])) window = w;
      i += win[0].length - 1;
    }
  }
  window ??= when?.window ?? null;

  // ------------------------------------------------------------ decide what it is

  const label = (kind: TokenKind, s: string) => {
    const t = tokens.find((x) => x.kind === kind);
    if (t) t.label = s;
  };
  const time = when?.time ?? null;
  const isEvent = time != null;
  const span = when?.span ?? duration ?? 60;
  let start: Wall | null = null;
  let deadline = due;
  let notBefore = after;

  if (isEvent) {
    let day = when!.day ?? (startOf(today) + time! > now ? today : today + 1);
    if (recur) {
      recur.from = when!.day ?? (after != null ? dayOf(after) : today);
      if (recur.freq === "week" && !recur.days.length) recur.days = [weekday(when!.day ?? today)];
      // "Every other Monday" counts from the first Monday, not from this week.
      day = nextOccurrence({ ...recur, interval: 1 }, recur.from) ?? day;
      if (when!.day == null && startOf(day) + time! + span <= now) day = nextOccurrence({ ...recur, interval: 1 }, day + 1) ?? day;
      recur.from = day;
    }
    start = startOf(day) + time!;
    notBefore = null;
    deadline = null;
    const clock = when!.span != null ? fmtRange(start, start + span, h24) : fmtTime(start, h24);
    label("when", `${cap(fmtDay(day, today))}, ${clock}`);
  } else if (recur) {
    recur.from = when?.day ?? (after != null ? dayOf(after) : today);
    if (recur.freq === "week" && !recur.days.length) recur.days = [weekday(recur.from)];
    recur.from = nextOccurrence({ ...recur, interval: 1 }, recur.from) ?? recur.from;
    if (when) label("when", `From ${fmtDay(recur.from, today)}`);
    // "until" on a habit arrives as part of the rule; a due date ends it too.
    if (due != null) recur.until ??= dayOf(due - 1);
    deadline = null;
    notBefore = null;
  } else if (when) {
    // A day without a time means "do it that day".
    notBefore ??= startOf(when.day!);
    deadline ??= startOf(when.day! + 1);
    label("when", `On ${fmtDay(when.day!, today)}${window ? `, ${window}` : ""}`.replace("On today", "Today").replace("On tomorrow", "Tomorrow"));
  }
  if (!isEvent && !recur && window && notBefore != null && deadline === startOf(dayOf(notBefore) + 1)) {
    const edge = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, DAY] }[window] as [number, number];
    deadline = startOf(dayOf(notBefore)) + edge[1];
    notBefore = startOf(dayOf(notBefore)) + edge[0];
  }
  if (recur) label("recur", describeRecur(recur) + (window ? `, ${window}` : "") + (recur.until != null ? `, until ${fmtDay(recur.until, today)}` : ""));

  tokens.sort((a, b) => a.start - b.start);
  let title = "";
  let pos = 0;
  for (const t of tokens) {
    title += text.slice(pos, t.start) + " ";
    pos = t.end;
  }
  title += text.slice(pos);
  title = title
    .replace(/"([^"]*)"/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "")
    .replace(/\s+(?:for|on|at|by|every|and)$/i, "")
    .trim();

  return {
    kind: isEvent ? "event" : "task",
    title: title && title[0]!.toUpperCase() + title.slice(1),
    tokens, estimate: clamp(isEvent ? span : (duration ?? (recur ? 30 : 60)), 5, isEvent ? 7 * DAY : 200 * 60),
    assumed: isEvent ? when!.span == null && duration == null : duration == null,
    start, deadline, notBefore, recur, window: isEvent ? null : window, tag, priority, energy,
  };

  // ------------------------------------------------------------ phrase readers

  function resolveDue(w: When): Wall {
    if (w.time == null) return startOf(w.day! + 1);
    const d = w.day ?? (startOf(today) + w.time > now ? today : today + 1);
    return startOf(d) + w.time;
  }

  /** A date, a time, or both in either order. `loose` accepts a bare "5" as a time. */
  function readWhen(i: number, loose: boolean): When | null {
    let j = i;
    let date = readDate(j);
    let clock = date ? null : readClock(j, loose);
    if (!date && !clock) return null;
    j = (date ?? clock)!.end;
    const sep = at(R.sep, j);
    if (sep) {
      const k = j + sep[0].length;
      const strong = /at|@|from/i.test(sep[0]);
      if (date) clock = readClock(k, strong);
      else date = readDate(k);
      if (date && clock) j = Math.max(date.end, clock.end);
      else {
        const w = date && at(R.window, k);
        const bareWin = date && !w && at(re(`(morning|afternoon|evening|night)${END}`), k);
        const hit = w || bareWin;
        if (hit) {
          const name = hit[1]!.toLowerCase();
          return { day: date!.day, time: null, span: null, window: (name === "night" ? "evening" : name) as Window, end: k + hit[0].length };
        }
      }
    }
    return { day: date?.day ?? null, time: clock?.time ?? null, span: clock?.span ?? null, window: date?.window ?? null, end: j };
  }

  function readDate(i: number): { day: Day; end: number; window: Window | null } | null {
    const hit = (m: RegExpExecArray, day: Day | null, window: Window | null = null) =>
      day == null ? null : { day, end: i + m[0].length, window };
    let m = at(R.rel, i);
    if (m) {
      const w = m[1]!.toLowerCase();
      return hit(m, today + (w === "today" || w === "tonight" ? 0 : w.startsWith("day") ? 2 : 1), w === "tonight" ? "evening" : null);
    }
    m = at(R.nextWeek, i);
    if (m) return hit(m, weekStart(today, 1) + 7);
    m = at(R.weekday, i);
    if (m) {
      const target = DAYS[m[2]!.toLowerCase()]!;
      if (m[1]?.toLowerCase() === "next") return hit(m, weekStart(today, 1) + 7 + ((target + 6) % 7));
      return hit(m, today + (((target - weekday(today) + 6) % 7) + 1));
    }
    m = at(R.inN, i);
    if (m) {
      const n = NUM[m[1]!.toLowerCase()] ?? +m[1]!;
      return hit(m, today + n * (m[2]!.toLowerCase() === "week" ? 7 : 1));
    }
    m = at(R.endOf, i);
    if (m) {
      const u = m[1]!.toLowerCase();
      const t = ymd(today);
      return hit(
        m,
        u === "day" ? today
        : u === "week" ? weekStart(today, 1) + (weekday(today) === 0 || weekday(today) === 6 ? 6 : 4)
        : fromYmd(t.m === 12 ? t.y + 1 : t.y, t.m === 12 ? 1 : t.m + 1, 1)! - 1,
      );
    }
    m = at(R.iso, i);
    if (m) return hit(m, fromYmd(+m[1]!, +m[2]!, +m[3]!));
    m = at(R.monthDay, i);
    if (m) return hit(m, soonest(MONTH[m[1]!.toLowerCase()]!, +m[2]!, m[3]));
    m = at(R.dayMonth, i);
    if (m) return hit(m, soonest(MONTH[m[2]!.toLowerCase()]!, +m[1]!, m[3]));
    m = at(R.slash, i);
    if (m) {
      const [a, b] = [+m[1]!, +m[2]!];
      const year = m[3] && (m[3].length === 2 ? `20${m[3]}` : m[3]);
      return hit(m, opt.dayFirst ? soonest(b, a, year) : soonest(a, b, year));
    }
    return null;
  }

  /** A date without a year means the next time it comes round. */
  function soonest(month: number, day: number, year?: string): Day | null {
    if (year) return fromYmd(+year, month, day);
    const y = ymd(today).y;
    for (let k = 0; k < 9; k++) {
      const d = fromYmd(y + k, month, day);
      if (d != null && d >= today) return d;
    }
    return null;
  }

  function readClock(i: number, loose: boolean): { time: number; span: number | null; end: number } | null {
    const a = oneClock(i);
    const dash = at(R.dash, a?.end ?? bareEnd(i));
    if (dash) {
      const k = (a?.end ?? bareEnd(i)) + dash[0].length;
      const b = oneClock(k) ?? (loose || a ? bareClock(k) : null);
      const from = a ?? (b ? bareClock(i) : null);
      if (from && b) {
        const end = b.time;
        let time = from.time;
        if (!from.exact) {
          // "6-7pm" and "11-1pm": the start is the latest reading that is before the end.
          const h = from.hour % 12;
          const min = 0;
          const options = [h * 60 + min, h * 60 + 720 + min].filter((x) => x < end);
          time = b.exact && options.length ? options.at(-1)! : from.time;
        }
        let stop = end;
        if (!b.exact) {
          stop = (b.hour % 12) * 60;
          while (stop <= time) stop += 720;
        }
        if (stop <= time) stop += DAY;
        return { time, span: stop - time, end: b.end };
      }
    }
    if (a) return { time: a.time, span: null, end: a.end };
    if (loose) {
      const b = bareClock(i);
      if (b && !at(re("\\s*(?:%|people|pages|more|other|times)"), b.end)) return { time: b.time, span: null, end: b.end };
    }
    return null;
  }

  function oneClock(i: number): { time: number; hour: number; exact: boolean; end: number } | null {
    const m = at(R.clock, i);
    if (!m) return null;
    const end = i + m[0].length;
    if (m[6]) return { time: m[6].toLowerCase() === "midnight" ? 0 : 720, hour: 12, exact: true, end };
    if (m[4]) return { time: +m[4] * 60 + +m[5]!, hour: +m[4], exact: true, end };
    const h = +m[1]!;
    if (h < 1 || h > 12) return null;
    return { time: ((h % 12) + (/^p/i.test(m[3]!) ? 12 : 0)) * 60 + +(m[2] ?? 0), hour: h, exact: true, end };
  }
  function bareEnd(i: number): number {
    const m = at(R.bare, i) ?? at(/\d{1,2}(?=\s*[-–—])/y, i);
    return m ? i + m[0].length : i;
  }
  /** "at 5" means 5 pm; "at 9" means 9 am. */
  function bareClock(i: number): { time: number; hour: number; exact: boolean; end: number } | null {
    const m = at(R.bare, i) ?? at(/\d{1,2}(?=\s*[-–—])/y, i);
    if (!m) return null;
    const h = +m[0];
    if (h > 23 || h < 1) return null;
    return { time: (h < 8 ? h + 12 : h) * 60, hour: h, exact: h > 12, end: i + m[0].length };
  }

  function readDuration(i: number): { min: number; end: number } | null {
    let m = at(R.hours, i);
    if (m) {
      const min = m[1] ? Math.round(+m[1] * 60) + +(m[2] ?? 0) : m[3] ? 30 : /half/i.test(m[4]!) ? 90 : 60;
      return min > 0 ? { min, end: i + m[0].length } : null;
    }
    m = at(R.mins, i);
    return m && +m[1]! > 0 ? { min: +m[1]!, end: i + m[0].length } : null;
  }

  function readRecur(i: number): { recur: Recur; window: Window | null; end: number } | null {
    const m = at(R.every, i);
    if (!m) return null;
    let j = i + m[0].length;
    const rule: Recur = { freq: "day", interval: 1, days: [], from: today, until: null };
    let win: Window | null = null;
    const word = m[2]?.toLowerCase();
    if (word) {
      if (word === "weekly") rule.freq = "week";
      else if (word === "monthly") rule.freq = "month";
      else if (word === "weekdays") (rule.freq = "week"), (rule.days = [1, 2, 3, 4, 5]);
      else if (word !== "daily") win = word.slice(0, -1) as Window;
    } else {
      const n = m[1]?.trim().toLowerCase();
      rule.interval = !n ? 1 : n === "other" ? 2 : clamp(+n, 1, 52);
      const u = at(R.unit, j);
      if (u) {
        j += u[0].length;
        const unit = u[1]!.toLowerCase().replace(/s$/, "");
        if (unit === "weekday") (rule.freq = "week"), (rule.days = [1, 2, 3, 4, 5]);
        else if (unit === "weekend") (rule.freq = "week"), (rule.days = [6, 0]);
        else if (unit === "week") rule.freq = "week";
        else if (unit === "month") rule.freq = "month";
        else if (unit !== "day") win = unit === "night" ? "evening" : (unit as Window);
        // "every week on tue and thu"
        const on = unit === "week" && at(re("\\s+on\\s+"), j);
        if (on) {
          const list = dayList(j + on[0].length);
          if (list) (rule.days = list.days), (j = list.end);
        }
      } else {
        const list = dayList(j);
        if (!list) return null;
        rule.freq = "week";
        rule.days = list.days;
        j = list.end;
        const w = at(re(`\\s+(morning|afternoon|evening|night)s?${END}`), j);
        if (w) {
          win = (w[1]!.toLowerCase() === "night" ? "evening" : w[1]!.toLowerCase()) as Window;
          j += w[0].length;
        }
      }
    }
    const until = at(R.until, j);
    if (until) {
      const d = readDate(j + until[0].length);
      if (d) (rule.until = d.day), (j = d.end);
    }
    return { recur: rule, window: win, end: j };
  }

  function dayList(i: number): { days: number[]; end: number } | null {
    const days = new Set<number>();
    let j = i;
    let end = i;
    for (;;) {
      const m = at(R.dayName, j);
      if (!m) break;
      const first = DAYS[m[1]!.toLowerCase()]!;
      days.add(first);
      end = j + m[0].length;
      const range = at(R.dayRange, end);
      if (range) {
        for (let d = first; d !== DAYS[range[1]!.toLowerCase()]!; ) days.add((d = (d + 1) % 7));
        end += range[0].length;
      }
      const s = at(R.listSep, end) ?? at(re("\\s+"), end);
      if (!s) break;
      j = end + s[0].length;
    }
    return days.size ? { days: [...days], end } : null;
  }
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** A duration typed on its own: "90", "1h30", "2.5 hours". Bare numbers up to 10 are hours. */
export function readDuration(text: string): number | null {
  const s = text.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return clampDuration(+s <= 10 ? +s * 60 : +s);
  if (/^\d{1,2}:[0-5]\d$/.test(s)) return clampDuration(+s.split(":")[0]! * 60 + +s.split(":")[1]!);
  const p = parse(s, { now: 0 });
  return p.assumed || p.kind === "event" || p.title ? null : clampDuration(p.estimate);
}
const clampDuration = (m: number) => (m > 0 ? clamp(Math.round(m / 5) * 5, 5, 200 * 60) : null);
