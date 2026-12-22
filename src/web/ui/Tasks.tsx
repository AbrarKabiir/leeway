import { useState } from "react";
import type { Block, JobPlan } from "../../core/plan.ts";
import { jobId, pendingCheckIns, workedOn } from "../../core/model.ts";
import { occursOn, describeRecur } from "../../core/recur.ts";
import { dayOf, fmtDeadline, fmtDur, fmtWhen } from "../../core/time.ts";
import type { Task } from "../../core/types.ts";
import { complete, inPlanOrder } from "../state/actions.ts";
import { Dot, Icon } from "./bits.tsx";
import { useApp } from "./context.ts";

interface Row {
  t: Task;
  occ: number | null;
  next: Block | null;
  job: JobPlan | undefined;
  /** A block of it has passed, with no word yet on how it went. */
  asked?: boolean;
}

export function Tasks() {
  const app = useApp();
  const { world, plan, now } = app;
  const [all, setAll] = useState(false);
  const today = dayOf(now);
  const asked = new Set(pendingCheckIns(world, now).map((x) => jobId(x.t.id, x.s.occ)));
  const groups: { name: string; rows: Row[] }[] = ["Late", "Today", "Tomorrow", "This week", "Later"].map((name) => ({ name, rows: [] }));
  const habits: Row[] = [];
  for (const { t, next } of inPlanOrder(world, plan)) {
    if (t.recur) {
      const ticked = world.ticks.find((x) => x.taskId === t.id && x.day === today && x.done);
      if (occursOn(t.recur, today) && !ticked) habits.push({ t, occ: today, next: plan.blocks.find((b) => b.taskId === t.id && b.occ === today) ?? null, job: plan.jobs.get(jobId(t.id, today)), asked: asked.has(jobId(t.id, today)) });
      continue;
    }
    const job = plan.jobs.get(t.id);
    const row = { t, occ: null, next, job, asked: asked.has(t.id) };
    const d = next ? dayOf(next.start) - today : row.asked ? 0 : 99;
    groups[job?.lateBy != null ? 0 : d <= 0 ? 1 : d === 1 ? 2 : d < 7 ? 3 : 4]!.rows.push(row);
  }
  groups.splice(2, 0, { name: "Habits today", rows: habits });
  const done = world.tasks.filter((t) => t.done).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const shown = groups.filter((g) => g.rows.length);

  return (
    <section className="tasks" aria-label="Tasks" id="tasks">
      {!shown.length && (
        <div className="empty">
          <h2>Nothing to do yet</h2>
          <p>Type what is on your mind above. Say how long it takes and when it is due, and it finds its own place in your week.</p>
        </div>
      )}
      {shown.map((g) => (
        <div key={g.name} className={g.name === "Late" ? "group late" : "group"}>
          <h2>{g.name}<span>{g.rows.length}</span></h2>
          <ul>{g.rows.map((r) => <Item key={r.t.id} {...r} />)}</ul>
        </div>
      ))}
      {done.length > 0 && (
        <div className="group done">
          <h2><button type="button" className="text" aria-expanded={all} onClick={() => setAll(!all)}>Finished<span>{done.length}</span></button></h2>
          {all && <ul>{done.slice(0, 60).map((t) => <Item key={t.id} t={t} occ={null} next={null} job={undefined} />)}</ul>}
        </div>
      )}
    </section>
  );
}

function Item({ t, occ, next, job, asked }: Row) {
  const app = useApp();
  const { world, now, ws } = app;
  const today = dayOf(now);
  const h24 = world.settings.h24;
  const worked = workedOn(world, t.id, occ);
  const bits: string[] = [];
  if (t.done) bits.push(worked ? `Took ${fmtDur(worked)}` : "Finished");
  else {
    bits.push(worked ? `${fmtDur(worked)} of ${fmtDur(t.estimate)}` : fmtDur(t.estimate));
    if (occ != null) bits.push(next ? fmtWhen(next.start, today, h24) : asked ? "check in above" : "no room today");
    else {
      if (t.deadline != null) bits.push(`due ${fmtDeadline(t.deadline, today, h24)}`);
      if (job?.lateBy == null && job?.finish != null) bits.push(`done ${fmtWhen(job.finish, today, h24)}`);
      if (asked && !next) bits.push("check in above");
      if (job?.unplaced) bits.push("no room yet");
    }
  }
  const finish = () => {
    complete(ws, t, occ, now, !t.done);
    app.toast(t.done ? `Reopened “${t.title}”.` : `Finished “${t.title}”.`, true);
  };
  return (
    <li className={t.done ? "item done" : "item"}>
      <button type="button" className="tick" role="checkbox" aria-checked={t.done} aria-label={`Finish ${t.title}`} onClick={finish}><Icon name="check" size={16} /></button>
      <button type="button" className="body" onClick={() => app.open({ at: "task", id: t.id, occ })}>
        <span className="name">{t.priority === 3 && !t.done && <i className="bang" title="High priority">!</i>}{t.title}{t.recur && <Icon name="repeat" size={14} />}</span>
        <span className="meta">{t.tag && <><Dot hue={app.hue(t.tag)} />{t.tag} · </>}{bits.join(" · ")}{t.recur && !occ ? describeRecur(t.recur) : ""}</span>
      </button>
      {job?.lateBy != null && <button type="button" className="fix" onClick={() => app.open({ at: "rescue", jobId: t.id })}>Fix</button>}
    </li>
  );
}
