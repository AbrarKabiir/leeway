/**
 * Documents that merge.
 *
 * Every record is a flat bag of fields, and every field carries the hybrid
 * logical clock (HLC) of its last write. Merging keeps the later write of each
 * field. That makes merge commutative, associative and idempotent, so devices can
 * exchange changes in any order, any number of times, and end up the same, and
 * two people-of-you editing different fields of one task never clash.
 */
export type Kind = "settings" | "task" | "event" | "session" | "pin" | "tick" | "day" | "calendar" | "tag";
export const KINDS: readonly Kind[] = ["settings", "task", "event", "session", "pin", "tick", "day", "calendar", "tag"];

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface Doc {
  id: string;
  kind: Kind;
  f: Record<string, Json>;
  /** Clock per field. A deleted record is one whose `gone` field is true. */
  c: Record<string, string>;
}

/** What one edit sends: the fields it touched, with their clocks. */
export type Patch = Doc;

/** `merge(a, b)` returns `a` itself when `b` brings nothing new. */
export function merge(a: Doc | undefined, b: Doc): Doc {
  if (!a) return b;
  let out: Doc | null = null;
  for (const key of Object.keys(b.c)) {
    if (!wins(b, a, key)) continue;
    out ??= { ...a, f: { ...a.f }, c: { ...a.c } };
    out.f[key] = b.f[key]!;
    out.c[key] = b.c[key]!;
  }
  return out ?? a;
}

function wins(b: Doc, a: Doc, key: string): boolean {
  const [x, y] = [b.c[key]!, a.c[key]];
  if (y === undefined || x > y) return true;
  if (x < y) return false;
  // Equal clocks mean the same write, unless a client misbehaves. Stay deterministic.
  return JSON.stringify(b.f[key]) > JSON.stringify(a.f[key]);
}

/** Fields of `a` that `b` has not seen. Null when `b` is up to date. */
export function missingFrom(a: Doc, b: Doc | undefined): Patch | null {
  const out: Doc = { id: a.id, kind: a.kind, f: {}, c: {} };
  let any = false;
  for (const key of Object.keys(a.c)) {
    if (b && !wins(a, b, key)) continue;
    out.f[key] = a.f[key]!;
    out.c[key] = a.c[key]!;
    any = true;
  }
  return any ? out : null;
}

export const isGone = (d: Doc) => d.f.gone === true;

// ---------------------------------------------------------------- clock

/**
 * Hybrid logical clock: `<ms, 11 chars base 36><counter, 4><node>`. Fixed width, so
 * string order is time order. It follows the real clock but never runs backwards,
 * and always moves past anything it has seen, so an edit made after reading
 * another device's edit wins even if this device's clock is slow.
 */
const MS = 11;
const COUNT = 4;
const HLC = /^[0-9a-z]{15}[0-9a-z]{4,16}$/;
export const isClock = (s: unknown): s is string => typeof s === "string" && HLC.test(s);

export class Clock {
  private ms = 0;
  private n = 0;
  constructor(readonly node: string, private readonly real: () => number = Date.now) {}

  next(): string {
    const t = this.real();
    if (t > this.ms) [this.ms, this.n] = [t, 0];
    else if (++this.n >= 36 ** COUNT) [this.ms, this.n] = [this.ms + 1, 0];
    return this.ms.toString(36).padStart(MS, "0") + this.n.toString(36).padStart(COUNT, "0") + this.node;
  }

  see(clock: string): void {
    const ms = parseInt(clock.slice(0, MS), 36);
    const n = parseInt(clock.slice(MS, MS + COUNT), 36);
    if (ms > this.ms || (ms === this.ms && n > this.n)) [this.ms, this.n] = [ms, n];
  }
}

export function newId(size = 12): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  let s = "";
  for (const b of bytes) s += (b % 36).toString(36);
  return s;
}

// ---------------------------------------------------------------- validation

export const LIMITS = { fields: 40, bytes: 200_000, batch: 500 };

/** Strict check for anything that arrives over the network or from a file. */
export function isDoc(x: unknown): x is Doc {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const d = x as Record<string, unknown>;
  if (typeof d.id !== "string" || !/^[a-zA-Z0-9_.:~-]{1,120}$/.test(d.id)) return false;
  if (!KINDS.includes(d.kind as Kind)) return false;
  if (!plain(d.f) || !plain(d.c)) return false;
  const [f, c] = [Object.keys(d.f), Object.keys(d.c)];
  if (!f.length || f.length > LIMITS.fields || f.length !== c.length) return false;
  return f.every((k) => /^[a-zA-Z0-9]{1,24}$/.test(k) && isClock((d.c as Record<string, unknown>)[k]));
}
const plain = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
