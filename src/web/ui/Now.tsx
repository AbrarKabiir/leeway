import { useEffect, useState } from "react";
import type { Block } from "../../core/plan.ts";
import { dayOf, fmtDay, fmtDur, fmtRange, fmtTime, fmtWhen } from "../../core/time.ts";
import { expandEvent } from "../../core/recur.ts";
import type { CalEvent, Session, Task } from "../../core/types.ts";
import { pendingCheckIns } from "../../core/model.ts";
import { checkIn, complete, postpone, startWork, stopWork } from "../state/actions.ts";
import { Dialog, Dot, Icon } from "./bits.tsx";
import { useApp } from "./context.ts";

/** What to do right now, or what comes next. */
export function NowCard() {
  const app = useApp();
  const { world, plan, now, ws } = app;
  const h24 = world.settings.h24;
  const task = (b: { taskId: string }) => world.tasks.find((t) => t.id === b.taskId);
  const current = plan.blocks.find((b) => b.kind === "session");
  const session = current && world.sessions.find((s) => s.id === current.ref);
  const event = world.events.length + world.calendars.length ? currentEvent(app) : null;
  const next = plan.blocks.find((b) => b.kind !== "session" && b.end > now);

  if (current && session) {
    const t = task(current);
    if (!t) return null;
    const active = session.state === "active";
    return (
      <section className="now" aria-label="Now">
        <p className="when">{active ? "Working on" : `Now, until ${fmtTime(current.end, h24)}`}</p>
        <h2><Dot hue={app.hue(t.tag)} />{t.title}</h2>
        {active ? <Timer session={session} /> : null}
        <div className="actions">
          {active ? (
            <>
              <button type="button" className="primary" onClick={() => finish(app, t, current)}><Icon name="check" size={18} />Finished</button>
              <button type="button" onClick={() => stopWork(ws, session, now, t.title)}><Icon name="stop" size={18} />Stop for now</button>
              <button type="button" onClick={() => app.open({ at: "focus" })}>Full screen</button>
            </>
          ) : (
            <>
              <button type="button" className="primary" onClick={() => startWork(ws, t, current.occ, now, current.end - now)}><Icon name="play" size={18} />Start</button>
              <button type="button" onClick={() => finish(app, t, current)}><Icon name="check" size={18} />Finished</button>
              <button type="button" onClick={() => (postpone(ws, session, t, now), app.toast(current.occ == null ? "Put off for an hour." : "Skipped for today.", true))}>Not now</button>
            </>
          )}
        </div>
      </section>
    );
  }
  if (event)
    return (
      <section className="now" aria-label="Now">
        <p className="when">Now, until {fmtTime(event.end, h24)}</p>
        <h2>{event.title}</h2>
        {next && <p className="then">Then {task(next)?.title}, {fmtWhen(next.start, dayOf(now), h24)}</p>}
      </section>
    );
  const t = next && task(next);
  if (!next || !t) return null;
  return (
    <section className="now" aria-label="Next">
      <p className="when">Next, {fmtWhen(next.start, dayOf(now), h24)}</p>
      <h2><Dot hue={app.hue(t.tag)} />{t.title}</h2>
      <div className="actions">
        <button type="button" className="primary" onClick={() => startWork(ws, t, next.occ, now, next.end - next.start)}><Icon name="play" size={18} />Start now</button>
        <span className="then">{fmtDur(next.end - next.start)} planned</span>
      </div>
    </section>
  );
}

function finish(app: ReturnType<typeof useApp>, t: Task, b: Block) {
  complete(app.ws, t, b.occ, app.now, true);
  app.toast(`Finished “${t.title}”.`, true);
}

function currentEvent({ world, now }: ReturnType<typeof useApp>) {
  const today = dayOf(now);
  for (const o of occurrences(world.events, today)) if (o.event.busy && o.start <= now && o.end > now && o.end - o.start < 1440) return { title: o.event.title, end: o.end };
  for (const c of world.calendars) if (c.busy) for (const e of c.events) if (e.start <= now && e.end > now && e.end - e.start < 1440) return { title: e.title, end: e.end };
  return null;
}
const occurrences = (events: CalEvent[], day: number) => events.flatMap((e) => expandEvent(e, day, day + 1));

function useSeconds() {
  const [t, set] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => set(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  return t;
}
const clock = (s: number) => {
  const a = Math.abs(s);
  const [h, m, x] = [Math.floor(a / 3600), Math.floor((a % 3600) / 60), Math.floor(a % 60)];
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(x).padStart(2, "0")}`;
};

function useTimer(s: Session) {
  const t = useSeconds();
  const planned = (s.end - s.start) * 60;
  const spent = Math.max(0, (t - (s.startedAt ?? t)) / 1000);
  return { spent, left: planned - spent, share: Math.min(1, spent / Math.max(1, planned)) };
}

function Timer({ session }: { session: Session }) {
  const { left, share } = useTimer(session);
  return (
    <div className="timer">
      <b role="timer">{left >= 0 ? clock(left) : `+${clock(left)}`}</b>
      <span>{left >= 0 ? "left" : "over"}</span>
      <i style={{ transform: `scaleX(${share})` }} />
    </div>
  );
}

export function Focus({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const { world, plan, now, ws } = app;
  const session = world.sessions.find((s) => s.state === "active");
  const t = session && world.tasks.find((x) => x.id === session.taskId);
  useEffect(() => {
    if (!session || !t) onClose();
  }, [session, t, onClose]);
  if (!session || !t) return null;
  const next = plan.blocks.find((b) => b.kind !== "session" && b.start >= now);
  const after = next && world.tasks.find((x) => x.id === next.taskId);
  return (
    <Dialog title={`Working on ${t.title}`} className="focus" onClose={onClose} bare>
      <p className="when">Working on</p>
      <p className="title">{t.title}</p>
      <BigTimer session={session} />
      {t.notes && <p className="notes">{t.notes}</p>}
      <div className="actions">
        <button type="button" className="primary" onClick={() => (complete(ws, t, session.occ, now, true), app.toast(`Finished “${t.title}”.`, true))}><Icon name="check" size={18} />Finished</button>
        <button type="button" onClick={() => stopWork(ws, session, now, t.title)}><Icon name="stop" size={18} />Stop for now</button>
        <button type="button" onClick={onClose}>Back to the plan</button>
      </div>
      {after && next && <p className="then">Then {after.title}, {fmtWhen(next.start, dayOf(now), world.settings.h24)}</p>}
    </Dialog>
  );
}
function BigTimer({ session }: { session: Session }) {
  const { left, share } = useTimer(session);
  return (
    <div className="big">
      <strong role="timer">{left >= 0 ? clock(left) : `+${clock(left)}`}</strong>
      <span>{left >= 0 ? "left of the time planned" : "over the time planned. The plan is making room."}</span>
      <i><i style={{ transform: `scaleX(${share})` }} /></i>
    </div>
  );
}

/** Time that was planned and has passed. Only confirmed time counts as work. */
export function CheckIns() {
  const app = useApp();
  const { world, now, ws } = app;
  const list = pendingCheckIns(world, now);
  if (!list.length) return null;
  const h24 = world.settings.h24;
  return (
    <section className="checkins" aria-label="Check in">
      <h2>How did it go?</h2>
      <p className="hint">Until you say otherwise, Leeway counts {list.length === 1 ? "this" : "these"} as done as planned.</p>
      <ul>
        {list.slice(-4).map(({ s, t }) => (
          <li key={s.id}>
            <p><b>{t.title}</b><span>{dayOf(s.start) === dayOf(now) ? "" : `${fmtDay(dayOf(s.start), dayOf(now))}, `}{fmtRange(s.start, s.end, h24)}</span></p>
            <div className="actions">
              {s.occ == null ? (
                <>
                  <button type="button" onClick={() => checkIn(ws, [{ s, t }], "worked", now)}>Worked on it</button>
                  <button type="button" onClick={() => checkIn(ws, [{ s, t }], "finished", now)}>Finished</button>
                </>
              ) : <button type="button" onClick={() => checkIn(ws, [{ s, t }], "worked", now)}>Did it</button>}
              <button type="button" onClick={() => checkIn(ws, [{ s, t }], "missed", now)}>Missed</button>
            </div>
          </li>
        ))}
      </ul>
      {list.length > 1 && (
        <div className="actions all">
          {list.length > 4 && <span>{list.length - 4} earlier</span>}
          <button type="button" className="text" onClick={() => (checkIn(ws, list, "worked", now), app.toast(`Logged ${list.length} blocks as planned.`, true))}>All {list.length} as planned</button>
          <button type="button" className="text" onClick={() => (checkIn(ws, list, "missed", now), app.toast("Cleared. The plan has been redone.", true))}>None happened</button>
        </div>
      )}
    </section>
  );
}
