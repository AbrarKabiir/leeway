/**
 * When something will be late: what would fix it?
 *
 * Each remedy is found by running the real planner on a changed input, so every
 * option offered is one that works, with its side effects already known.
 */
import { plan, type Job, type Plan, type PlanInput } from "./plan.ts";
import { GRID, ceilTo, dayOf, floorTo, startOf, type Day, type Wall } from "./time.ts";
import type { Hours } from "./types.ts";

export type Remedy =
  | { kind: "move"; taskId: string; to: Wall }
  | { kind: "trim"; taskId: string; to: number; from: number }
  | { kind: "yield"; taskId: string; title: string; to: Wall }
  | { kind: "hours"; extra: number; days: { day: Day; hours: Hours }[] };

const lateJobs = (p: Plan) => new Set([...p.jobs].filter(([, j]) => j.lateBy != null).map(([id]) => id));

export function rescue(input: PlanInput, current: Plan, jobId: string): Remedy[] {
  const job = input.jobs.find((j) => j.id === jobId);
  if (!job || job.deadline == null || current.jobs.get(jobId)?.lateBy == null) return [];
  const before = lateJobs(current);
  const out: Remedy[] = [];
  const swap = (id: string, change: Partial<Job>): PlanInput => ({
    ...input, jobs: input.jobs.map((j) => (j.id === id ? { ...j, ...change } : j)),
  });
  /** True if the job is now on time and nothing else became late. */
  const fixes = (p: Plan) => p.jobs.get(jobId)!.lateBy == null && [...lateJobs(p)].every((id) => before.has(id));

  // Work longer on the days before the deadline.
  const last = dayOf(job.deadline - 1);
  const today = dayOf(input.now);
  if (last >= today && last - today < 21) {
    for (const extra of [30, 60, 90, 120, 180, 240]) {
      const days: { day: Day; hours: Hours }[] = [];
      for (let day = today; day <= last; day++) {
        const h = input.hoursOn(day);
        const end = h && Math.min(h.end + extra, 23 * 60);
        if (h && end! > h.end && startOf(day) + end! > input.now) days.push({ day, hours: { start: h.start, end: end! } });
      }
      if (!days.length) break;
      const by = new Map(days.map((d) => [d.day, d.hours]));
      if (fixes(plan({ ...input, hoursOn: (d) => by.get(d) ?? input.hoursOn(d) }))) {
        out.push({ kind: "hours", extra, days });
        break;
      }
    }
  }

  // Let something of equal or lower importance finish later instead.
  const options: { title: string; id: string; to: Wall; cost: number }[] = [];
  for (const j of input.jobs) {
    if (j.id === jobId || j.occ != null || j.deadline == null || before.has(j.id) || j.priority > job.priority) continue;
    if (j.release >= job.deadline || j.remaining <= 0) continue;
    const p = plan(swap(j.id, { deadline: null }));
    const finish = p.jobs.get(j.id)!.finish;
    if (!fixes(p) || finish == null || finish <= j.deadline) continue;
    const to = roomy(finish);
    if (fixes(plan(swap(j.id, { deadline: to })))) options.push({ title: j.title, id: j.taskId, to, cost: to - j.deadline });
  }
  options.sort((a, b) => a.cost - b.cost);
  for (const o of options.slice(0, 2)) out.push({ kind: "yield", taskId: o.id, title: o.title, to: o.to });

  // Do less of it.
  if (job.remaining > 30) {
    let lo = 0;
    let hi = ceilTo(job.remaining, GRID) / GRID;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (fixes(plan(swap(jobId, { remaining: mid * GRID })))) lo = mid;
      else hi = mid;
    }
    const to = floorTo(lo * GRID, 15);
    if (to >= 15) out.push({ kind: "trim", taskId: job.taskId, to, from: job.remaining });
  }

  // Ask for more time.
  const finish = current.jobs.get(jobId)!.finish;
  if (finish != null) {
    const to = roomy(finish);
    if (fixes(plan(swap(jobId, { deadline: to })))) out.push({ kind: "move", taskId: job.taskId, to });
  }
  return out;
}

/** The end of the day something finishes: a deadline a person would actually ask for. */
const roomy = (finish: Wall): Wall => startOf(dayOf(finish - 1) + 1);
