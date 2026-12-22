/** How long a full replan takes, by size of week. Run with `npm run bench`. */
import { plan, type Job } from "../src/core/plan.ts";
import { startOf } from "../src/core/time.ts";
import { MON, at, input, job } from "../tests/helpers.ts";

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

function week(tasks: number, habits: number) {
  const jobs: Job[] = [];
  for (let i = 0; i < tasks; i++)
    jobs.push(job(`t${i}`, 30 + Math.floor(random() * 48) * 5, {
      deadline: random() < 0.6 ? at(1 + Math.floor(random() * 25), 17) : null,
      priority: (1 + Math.floor(random() * 3)) as 1 | 2 | 3, energy: random() < 0.3 ? "deep" : null,
    }));
  for (let h = 0; h < habits; h++)
    for (let d = 0; d < 14; d++) jobs.push(job(`h${h}@${d}`, 30, { occ: MON + d, release: startOf(MON + d), deadline: startOf(MON + d + 1) }));
  const busy = Array.from({ length: 84 }, (_, i) => {
    const start = at(Math.floor(i / 3), 9 + Math.floor(random() * 8));
    return { start, end: start + 60 };
  });
  return input(jobs, { busy, cap: 360 });
}

for (const [tasks, habits] of [[15, 2], [40, 3], [100, 5], [200, 6]] as const) {
  const w = week(tasks, habits);
  for (let k = 0; k < 10; k++) plan(w);
  const t = performance.now();
  for (let k = 0; k < 20; k++) plan(w);
  console.log(`${String(tasks).padStart(4)} tasks, ${habits} habits: ${((performance.now() - t) / 20).toFixed(1)} ms`);
}
