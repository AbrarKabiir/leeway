import type { Day, Wall } from "./time.ts";

export type Priority = 1 | 2 | 3;
export type Energy = "deep" | "light";
export type Window = "morning" | "afternoon" | "evening";

export interface Recur {
  freq: "day" | "week" | "month";
  interval: number;
  /** Weekdays (0 = Sunday), for weekly rules. */
  days: number[];
  /** First day the rule applies to, and the origin its interval counts from. */
  from: Day;
  until?: Day | null;
}

export interface Task {
  id: string;
  title: string;
  notes: string;
  estimate: number;
  deadline: Wall | null;
  notBefore: Wall | null;
  priority: Priority;
  energy: Energy | null;
  window: Window | null;
  tag: string | null;
  /** A recurring task is a habit: one fresh instance per matching day. */
  recur: Recur | null;
  done: boolean;
  doneAt: Wall | null;
  createdAt: number;
}

export interface CalEvent {
  id: string;
  title: string;
  notes: string;
  start: Wall;
  duration: number;
  recur: Recur | null;
  /** Days a recurring event skips, because it was moved or cancelled. */
  except: Day[];
  tag: string | null;
  /** Events that do not block time are shown, but the planner works through them. */
  busy: boolean;
}

/**
 * Time given to a task, as fact. `planned` is a block whose start has passed
 * but which nobody has confirmed; only `done` counts as work.
 */
export interface Session {
  id: string;
  taskId: string;
  occ: Day | null;
  start: Wall;
  end: Wall;
  state: "planned" | "active" | "done" | "skipped";
  /** Real clock, for the running timer. */
  startedAt: number | null;
}

/** A block the user placed by hand. The planner works around it. */
export interface Pin {
  id: string;
  taskId: string;
  occ: Day | null;
  start: Wall;
  end: Wall;
}

/** One day of a habit, ticked off. */
export interface Tick {
  id: string;
  taskId: string;
  day: Day;
  /** Dealt with: done, or let go for the day if `skipped`. */
  done: boolean;
  skipped: boolean;
}

/** Working hours for one date, replacing the weekly ones. `null` is a day off. */
export interface DayHours {
  id: string;
  day: Day;
  hours: Hours | null;
}
export interface Hours {
  start: number;
  end: number;
}

/** An imported calendar. Events arrive already expanded into single instances. */
export interface Calendar {
  id: string;
  name: string;
  url: string | null;
  events: { uid: string; title: string; start: Wall; end: Wall }[];
  busy: boolean;
  fetchedAt: number | null;
  error: string | null;
}

export interface Tag {
  id: string;
  name: string;
  hue: number;
}

export interface Settings {
  /** Indexed by weekday, 0 = Sunday. */
  hours: (Hours | null)[];
  peak: Hours | null;
  /** Most task minutes to plan per day, unless a deadline needs more. */
  cap: number;
  minChunk: number;
  maxChunk: number;
  gap: number;
  h24: boolean;
  learnPace: boolean;
  tz: string;
}

export const DEFAULT_SETTINGS: Settings = {
  hours: [null, ...Array.from({ length: 5 }, () => ({ start: 540, end: 1140 })), { start: 600, end: 960 }],
  peak: { start: 540, end: 720 },
  cap: 360,
  minChunk: 30,
  maxChunk: 90,
  gap: 10,
  h24: false,
  learnPace: true,
  tz: "UTC",
};

/** The whole workspace, as plain typed collections. */
export interface World {
  settings: Settings;
  tasks: Task[];
  events: CalEvent[];
  sessions: Session[];
  pins: Pin[];
  ticks: Tick[];
  dayHours: DayHours[];
  calendars: Calendar[];
  tags: Tag[];
}
