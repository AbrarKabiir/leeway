import type { Job, PlanInput } from "../src/core/plan.ts";
import { fromYmd, startOf } from "../src/core/time.ts";

/** Monday 5 January 2026. */
export const MON = fromYmd(2026, 1, 5)!;
export const at = (day: number, h: number, m = 0) => startOf(MON + day) + h * 60 + m;

export const job = (id: string, remaining: number, o: Partial<Job> = {}): Job => ({
  id, taskId: id, occ: null, title: id, remaining, release: 0, deadline: null,
  priority: 2, energy: null, window: null, createdAt: 0, ...o,
});

export const input = (jobs: Job[], o: Partial<PlanInput> = {}): PlanInput => ({
  now: at(0, 9), jobs, busy: [], fixed: [], hoursOn: () => ({ start: 540, end: 1080 }),
  peak: null, cap: 1440, workedToday: 0, minChunk: 30, maxChunk: 90, gap: 10, ...o,
});
