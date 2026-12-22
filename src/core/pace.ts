/**
 * How long things really take you.
 *
 * For each tag, the typical ratio of tracked time to estimate over finished tasks,
 * averaged on a log scale (so 2x over and 2x under cancel out) and pulled toward 1
 * until there is enough evidence.
 */
import { clamp } from "./time.ts";
import type { World } from "./types.ts";

export interface PaceEntry {
  factor: number;
  samples: number;
}
export type Pace = Map<string, PaceEntry>;

const PRIOR = 2;
const MIN_SAMPLES = 3;
export const paceKey = (tag: string | null) => tag ?? "";

export function learnPace(w: World): Pace {
  const spent = new Map<string, number>();
  for (const s of w.sessions) if (s.state === "done" && s.occ == null) spent.set(s.taskId, (spent.get(s.taskId) ?? 0) + s.end - s.start);
  const logs = new Map<string, number[]>();
  for (const t of w.tasks) {
    const m = spent.get(t.id);
    if (!t.done || t.recur || !m) continue;
    const l = logs.get(paceKey(t.tag)) ?? [];
    l.push(Math.log(clamp(m / t.estimate, 1 / 3, 3)));
    logs.set(paceKey(t.tag), l);
  }
  const out: Pace = new Map();
  for (const [tag, l] of logs) {
    const mean = l.reduce((a, b) => a + b, 0) / (l.length + PRIOR);
    out.set(tag, { factor: Math.exp(mean), samples: l.length });
  }
  return out;
}

export function paceFor(p: Pace, tag: string | null): number {
  const e = p.get(paceKey(tag));
  return e && e.samples >= MIN_SAMPLES ? e.factor : 1;
}
