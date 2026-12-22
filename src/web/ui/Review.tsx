import { useState } from "react";
import { learnPace } from "../../core/pace.ts";
import { dayOf, fmtDay, fmtDur, startOf, wd3, ymd } from "../../core/time.ts";
import { workedOn } from "../../core/model.ts";
import { Dot } from "./bits.tsx";
import { useApp } from "./context.ts";

const SPAN = 14;

/** A look back: where the time went, and how good the guesses were. */
export function Review() {
  const { world, now, hue } = useApp();
  const today = dayOf(now);
  const tagOf = new Map(world.tasks.map((t) => [t.id, t.tag]));
  const done = world.sessions.filter((s) => s.state === "done" && s.end > s.start);
  const between = (a: number, b: number) => done.filter((s) => dayOf(s.start) > a && dayOf(s.start) <= b).reduce((n, s) => n + s.end - s.start, 0);
  const week = between(today - 7, today);
  const before = between(today - 14, today - 7);
  const recent = world.sessions.filter((s) => s.end <= now && dayOf(s.start) > today - 28 && (s.state === "done" || s.state === "skipped"));
  const kept = recent.length ? Math.round((100 * recent.filter((s) => s.state === "done").length) / recent.length) : null;
  const finished = world.tasks.filter((t) => t.done && !t.recur && (t.doneAt ?? 0) > startOf(today - 6)).length;

  const totals = new Map<string, number>();
  const days = Array.from({ length: SPAN }, (_, i) => {
    const day = today - SPAN + 1 + i;
    const by = new Map<string, number>();
    for (const s of done) {
      if (dayOf(s.start) !== day) continue;
      const k = tagOf.get(s.taskId) ?? "";
      by.set(k, (by.get(k) ?? 0) + s.end - s.start);
      totals.set(k, (totals.get(k) ?? 0) + s.end - s.start);
    }
    return { day, by, total: [...by.values()].reduce((a, b) => a + b, 0) };
  });
  // Colour belongs to the tag. Small and untagged ones share the neutral.
  const named = [...totals.keys()].filter(Boolean).sort((a, b) => hue(a)! - hue(b)!);
  const order = [...named, ...(totals.has("") ? [""] : [])];
  const top = Math.max(60, ...days.map((d) => d.total));
  const step = top <= 120 ? 30 : top <= 300 ? 60 : 120;
  const max = Math.ceil(top / step) * step;
  const pace = [...learnPace(world)].filter(([, e]) => e.samples >= 1).sort((a, b) => b[1].factor - a[1].factor);
  const reach = Math.max(1.5, ...pace.map(([, e]) => Math.max(e.factor, 1 / e.factor)));
  const [hover, setHover] = useState<number | null>(null);
  const log = world.tasks.filter((t) => t.done && !t.recur).map((t) => ({ t, took: workedOn(world, t.id, null) })).filter((x) => x.took > 0).sort((a, b) => (b.t.doneAt ?? 0) - (a.t.doneAt ?? 0)).slice(0, 12);

  if (!done.length)
    return (
      <section className="review" aria-label="Review">
        <div className="empty"><h2>Nothing to look back on yet</h2><p>Start a block, or confirm one after it has passed. Your hours will show up here, along with how your guesses compare with reality.</p></div>
      </section>
    );
  const lead = pace.find(([, e]) => e.samples >= 3 && Math.abs(e.factor - 1) >= 0.1);
  return (
    <section className="review" aria-label="Review">
      <h2>{fmtDur(week)} of real work in the last 7 days</h2>
      <p className="lede">
        {before ? `${week >= before ? "Up" : "Down"} from ${fmtDur(before)} the week before. ` : ""}
        {finished ? `You finished ${finished} ${finished === 1 ? "thing" : "things"}` : "Nothing was finished"}
        {kept != null && recent.length > 4 ? `, and kept ${kept}% of the blocks you planned.` : "."}
      </p>
      <figure>
        <figcaption>
          <h3>Hours worked each day</h3>
          <ul className="legend">{order.map((k) => <li key={k}><Dot hue={hue(k || null)} />{k || "no tag"}</li>)}</ul>
        </figcaption>
        <div className="chart" onPointerLeave={() => setHover(null)}>
          {Array.from({ length: max / step + 1 }, (_, i) => <span key={i} className="rule" style={{ bottom: `${((i * step) / max) * 100}%` }}><small>{i ? fmtDur(i * step) : "0"}</small></span>)}
          <div className="bars">
            {days.map((d, i) => (
              <div key={d.day} className="bar" tabIndex={0} role="img" aria-label={`${fmtDay(d.day, today)}: ${d.total ? fmtDur(d.total) : "nothing"}`}
                onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
                <div className="stack">
                  {[...order].reverse().map((k) => d.by.has(k) && <i key={k} style={{ height: `${(d.by.get(k)! / max) * 100}%`, ...(k ? { background: `var(--h${hue(k)})` } : {}) }} />)}
                </div>
                {hover === i && d.total > 0 && (
                  <div className={i > SPAN / 2 ? "tip left" : "tip"}>
                    <b>{fmtDay(d.day, today)}, {fmtDur(d.total)}</b>
                    {order.filter((k) => d.by.has(k)).map((k) => <span key={k}><Dot hue={hue(k || null)} />{k || "no tag"}<em>{fmtDur(d.by.get(k)!)}</em></span>)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="ticks" aria-hidden="true">{days.map((d) => <span key={d.day}>{wd3(d.day).slice(0, 2)}<small>{ymd(d.day).d}</small></span>)}</div>
      </figure>
      {pace.length > 0 && (
        <section className="pace">
          <h3>{lead ? `${lead[0] ? `#${lead[0]}` : "Untagged"} work takes ${Math.round(Math.abs(lead[1].factor - 1) * 100)}% ${lead[1].factor > 1 ? "longer" : "less time"} than you guess` : "Your guesses are close to how long things take"}</h3>
          <p className="hint">Real time compared with your estimate. {world.settings.learnPace ? "Once a tag has three finished tasks, new estimates are adjusted by this much." : "Learning is off in settings, so plans use your estimates as they are."}</p>
          <ul>
            {pace.map(([k, e]) => {
              const x = (Math.log(e.factor) / Math.log(reach)) * 50;
              return (
                <li key={k}>
                  <span><Dot hue={hue(k || null)} />{k || "no tag"}</span>
                  <div className="scale"><i style={x >= 0 ? { left: "50%", width: `${x}%` } : { left: `${50 + x}%`, width: `${-x}%` }} className={x >= 0 ? "over" : "under"} /></div>
                  <b>{e.factor.toFixed(2)}×</b>
                  <small>{e.samples} {e.samples === 1 ? "task" : "tasks"}{e.samples < 3 ? ", still learning" : ""}</small>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {log.length > 0 && (
        <section>
          <h3>Recently finished</h3>
          <table>
            <thead><tr><th>Task</th><th>Guess</th><th>Took</th></tr></thead>
            <tbody>{log.map(({ t, took }) => <tr key={t.id}><td><Dot hue={hue(t.tag)} />{t.title}</td><td>{fmtDur(t.estimate)}</td><td>{fmtDur(took)}</td></tr>)}</tbody>
          </table>
        </section>
      )}
    </section>
  );
}
