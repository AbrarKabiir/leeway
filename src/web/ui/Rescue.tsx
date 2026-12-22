import { useMemo } from "react";
import { rescue, type Remedy } from "../../core/rescue.ts";
import { dayOf, fmtDay, fmtDeadline, fmtDur, fmtTime, fmtWhen, startOf } from "../../core/time.ts";
import { applyRemedy, trimmed } from "../state/actions.ts";
import { Dialog } from "./bits.tsx";
import { useApp } from "./context.ts";

/** Ways out, each already proven on the plan. */
export function Rescue({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const app = useApp();
  const { input, plan, world, now } = app;
  const today = dayOf(now);
  const h24 = world.settings.h24;
  const t = world.tasks.find((x) => x.id === jobId);
  const options = useMemo(() => rescue(input, plan, jobId), [input, plan, jobId]);
  const job = plan.jobs.get(jobId);
  if (!t || t.deadline == null || job?.lateBy == null)
    return (
      <Dialog title="Back on track" onClose={onClose}>
        <p className="lede">This is on time now.</p>
      </Dialog>
    );
  const say = (r: Remedy): [string, string] => {
    switch (r.kind) {
      case "hours": {
        const last = r.days.at(-1)!;
        const until = fmtTime(startOf(last.day) + last.hours.end, h24);
        return [`Work ${fmtDur(r.extra)} longer`, r.days.length > 1 ? `On each working day through ${fmtDay(last.day, today)}` : `Until ${until} ${fmtDay(last.day, today)}`];
      }
      case "yield": return [`Let “${r.title}” wait`, `Move its deadline to ${fmtDeadline(r.to, today, h24)}`];
      case "trim": return ["Do less of it", `Cut the estimate from ${fmtDur(t.estimate)} to ${fmtDur(trimmed(world, t, r))}`];
      case "move": return ["Ask for more time", `Move this deadline to ${fmtDeadline(r.to, today, h24)}`];
    }
  };
  return (
    <Dialog title={t.title} onClose={onClose}>
      <p className="lede">
        Due {fmtDeadline(t.deadline, today, h24)}.{" "}
        {job.finish != null ? `As it stands, it will be done ${fmtWhen(job.finish, today, h24)}, ${late(job.lateBy)} late.` : "As it stands, there is no room for it."}{" "}
        {options.length ? "Any one of these fixes it without making anything else late." : ""}
      </p>
      <ul className="options">
        {options.map((r, i) => {
          const [a, b] = say(r);
          return (
            <li key={i}>
              <button type="button" onClick={() => (applyRemedy(app.ws, r, t), app.toast(`Fixed. “${t.title}” is on time.`, true), onClose())}>
                <b>{a}</b>
                <span>{b}</span>
              </button>
            </li>
          );
        })}
        {!options.length && <li className="empty">No single change is enough. Try moving a deadline, or cutting something you do not need to do.</li>}
      </ul>
      <button type="button" className="text" onClick={() => app.open({ at: "task", id: t.id, occ: null })}>Edit the task instead</button>
    </Dialog>
  );
}
const late = (m: number) => (m < 1440 ? fmtDur(m) : `${Math.round(m / 1440)} ${Math.round(m / 1440) === 1 ? "day" : "days"}`);
