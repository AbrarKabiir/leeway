import { useId } from "react";
import { learnPace } from "../../core/pace.ts";
import { describeRecur, type Occurrence } from "../../core/recur.ts";
import { WEEKDAYS, dayOf, fmtDay, fmtDur, fmtRange, isoDay, minuteOf, parseIsoDay, startOf, weekday, type Day, type Wall } from "../../core/time.ts";
import type { CalEvent, Recur, Task } from "../../core/types.ts";
import { complete, remove, skipDate, startWork, unpin, update } from "../state/actions.ts";
import { Choice, Dialog, DurationField, Field, Icon, Switch, WhenField, fromTime, toTime } from "./bits.tsx";
import { useApp } from "./context.ts";
import { why } from "./words.ts";

const cleanTag = (s: string) => s.trim().replace(/^#/, "").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 30) || null;

function TagField({ value, onSave }: { value: string | null; onSave: (t: string | null) => void }) {
  const { world } = useApp();
  return (
    <>
      <Field label="Tag" value={value ?? ""} list="tags" placeholder="None" maxLength={30} onSave={(s) => onSave(cleanTag(s))} />
      <datalist id="tags">{world.tags.map((t) => <option key={t.id} value={t.name} />)}</datalist>
    </>
  );
}

function RepeatField({ value, from, onSave }: { value: Recur | null; from: Day; onSave: (r: Recur | null) => void }) {
  const id = useId();
  const base: Recur = value ?? { freq: "week", interval: 1, days: [weekday(from)], from, until: null };
  const key = !value ? "none" : value.freq === "month" ? "month" : value.freq === "day" ? (value.interval === 1 ? "day" : "keep")
    : value.interval === 1 ? "week" : value.interval === 2 ? "fortnight" : "keep";
  const pick = (k: string) => {
    if (k === "none") onSave(null);
    if (k === "day") onSave({ ...base, freq: "day", interval: 1, days: [] });
    if (k === "week" || k === "fortnight") onSave({ ...base, freq: "week", interval: k === "week" ? 1 : 2, days: base.days.length ? base.days : [weekday(from)] });
    if (k === "month") onSave({ ...base, freq: "month", interval: 1, days: [] });
  };
  return (
    <div className="field repeat">
      <label htmlFor={id}>Repeats</label>
      <select id={id} value={key} onChange={(e) => pick(e.target.value)}>
        <option value="none">Never</option>
        <option value="day">Every day</option>
        <option value="week">Every week</option>
        <option value="fortnight">Every other week</option>
        <option value="month">Every month</option>
        {key === "keep" && <option value="keep">{describeRecur(value!)}</option>}
      </select>
      {value?.freq === "week" && (
        <div className="days" role="group" aria-label="On these days">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => {
            const on = value.days.includes(d);
            return (
              <button key={d} type="button" aria-pressed={on} aria-label={`${WEEKDAYS[d]!.slice(0, 2)}, ${WEEKDAYS[d]}`} disabled={on && value.days.length === 1}
                onClick={() => onSave({ ...value, days: on ? value.days.filter((x) => x !== d) : [...value.days, d] })}>
                {WEEKDAYS[d]!.slice(0, 2)}
              </button>
            );
          })}
        </div>
      )}
      {value && (
        <label className="until">
          Until
          <input type="date" value={value.until == null ? "" : isoDay(value.until)} onChange={(e) => onSave({ ...value, until: parseIsoDay(e.target.value) })} />
        </label>
      )}
    </div>
  );
}

export function TaskEditor({ id, occ, onClose }: { id: string; occ: Day | null; onClose: () => void }) {
  const app = useApp();
  const { ws, world, plan, now } = app;
  const t = world.tasks.find((x) => x.id === id);
  if (!t) return <Dialog title="Gone" onClose={onClose}><p className="lede">This task was deleted.</p></Dialog>;
  const today = dayOf(now);
  const h24 = world.settings.h24;
  const set = (s: Partial<Task>) => update(ws, "task", id, s, t.title);
  const blocks = plan.blocks.filter((b) => b.taskId === id && (occ == null || b.occ === occ)).slice(0, 8);
  const pace = world.settings.learnPace && !t.recur ? learnPace(world).get(t.tag ?? "") : undefined;
  const padded = pace && pace.samples >= 3 ? Math.round((t.estimate * pace.factor) / 5) * 5 : t.estimate;
  const active = world.sessions.some((s) => s.state === "active" && s.taskId === id);
  const act = (f: () => void) => () => (f(), onClose());
  return (
    <Dialog title="Edit task" className="editor" onClose={onClose}>
      <Field label="Title" className="wide title" value={t.title} maxLength={300} onSave={(s) => (s.trim() ? set({ title: s.trim() }) : false)} />
      <DurationField label="Takes" value={t.estimate} onSave={(estimate) => set({ estimate })} />
      <TagField value={t.tag} onSave={(tag) => set({ tag })} />
      {!t.recur && (
        <>
          <WhenField label="Due" value={t.deadline} endOfDay onSave={(deadline) => set({ deadline })} />
          <WhenField label="Not before" value={t.notBefore} onSave={(notBefore) => set({ notBefore })} />
        </>
      )}
      <Choice label="Priority" value={t.priority} options={[[1, "Low"], [2, "Normal"], [3, "High"]]} onChange={(priority) => set({ priority })} />
      {t.recur ? (
        <Choice label="Part of the day" value={t.window} options={[[null, "Any"], ["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"]]} onChange={(window) => set({ window })} />
      ) : (
        <Choice label="Kind of work" value={t.energy} options={[["deep", "Deep"], [null, "Either"], ["light", "Light"]]} onChange={(energy) => set({ energy })} />
      )}
      <RepeatField value={t.recur} from={today} onSave={(recur) => set({ recur, ...(recur ? { deadline: null, notBefore: null } : { window: null }) })} />
      <Field label="Notes" className="wide" value={t.notes} multiline maxLength={20_000} onSave={(notes) => set({ notes })} />

      {!t.done && blocks.length > 0 && (
        <section className="wide planned">
          <h3>In the plan</h3>
          {padded !== t.estimate && <p>Your #{t.tag ?? "untagged"} work usually takes {pace!.factor.toFixed(2)}× what you guess, so {fmtDur(padded)} is set aside.</p>}
          <ul>
            {blocks.map((b) => (
              <li key={b.id}>
                <b>{fmtDay(dayOf(b.start), today)}, {fmtRange(b.start, b.end, h24)}</b>
                <span>{why(b.why)}</span>
                {b.kind === "pin" && <button type="button" className="text" onClick={() => unpin(ws, b.ref!, t.title)}>Let Leeway place it</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <footer>
        <button type="button" className="primary" onClick={act(() => (complete(ws, t, t.recur ? (occ ?? today) : null, now, !t.done), app.toast(t.done ? "Reopened." : `Finished “${t.title}”.`, true)))}>
          <Icon name="check" size={18} />{t.done ? "Reopen" : t.recur ? (occ != null && occ !== today ? `Done for ${WEEKDAYS[weekday(occ)]}` : "Done for today") : "Finished"}
        </button>
        {!t.done && !active && <button type="button" onClick={act(() => startWork(ws, t, t.recur ? (occ ?? today) : null, now, Math.min(blocks[0] ? blocks[0].end - blocks[0].start : t.estimate, world.settings.maxChunk)))}><Icon name="play" size={18} />Start</button>}
        <button type="button" className="danger" onClick={act(() => (remove(ws, "task", id, t.title), app.toast(`Deleted “${t.title}”.`, true)))}><Icon name="trash" size={18} />Delete{t.recur ? " habit" : ""}</button>
      </footer>
    </Dialog>
  );
}

export function EventEditor({ id, occ, fresh, onClose }: { id: string; occ: Occurrence | null; fresh?: boolean; onClose: () => void }) {
  const app = useApp();
  const { ws, world } = app;
  const e = world.events.find((x) => x.id === id);
  if (!e) return <Dialog title="Gone" onClose={onClose}><p className="lede">This event was deleted.</p></Dialog>;
  const set = (s: Partial<CalEvent>) => update(ws, "event", id, s, e.title);
  const act = (f: () => void) => () => (f(), onClose());
  const reDay = (day: Day): Partial<CalEvent> => ({ start: startOf(day) + minuteOf(e.start), ...(e.recur ? { recur: { ...e.recur, from: day } } : {}) });
  const end: Wall = e.start + e.duration;
  return (
    <Dialog title={fresh ? "New event" : "Edit event"} className="editor" onClose={onClose}>
      <Field label="Title" className="wide title" value={fresh && e.title === "New event" ? "" : e.title} placeholder="New event" autoFocus={fresh} maxLength={300} onSave={(s) => (s.trim() ? set({ title: s.trim() }) : false)} />
      <div className="field">
        <label htmlFor="ev-day">{e.recur ? "First on" : "Date"}</label>
        <input id="ev-day" type="date" value={isoDay(dayOf(e.start))} onChange={(x) => { const d = parseIsoDay(x.target.value); if (d != null) set(reDay(d)); }} />
      </div>
      <div className="field times">
        <label htmlFor="ev-from">Time</label>
        <div>
          <input id="ev-from" type="time" value={toTime(minuteOf(e.start))} onChange={(x) => { const m = fromTime(x.target.value); if (m != null) set({ start: startOf(dayOf(e.start)) + m }); }} />
          <span>to</span>
          <input type="time" aria-label="Ends" value={toTime(minuteOf(end))} onChange={(x) => {
            const m = fromTime(x.target.value);
            // An end before the start means the next day.
            if (m != null) set({ duration: ((m - minuteOf(e.start) + 1440 - 1) % 1440) + 1 });
          }} />
        </div>
      </div>
      <TagField value={e.tag} onSave={(tag) => set({ tag })} />
      <RepeatField value={e.recur} from={dayOf(e.start)} onSave={(recur) => set({ recur })} />
      <Field label="Notes" className="wide" value={e.notes} multiline maxLength={20_000} onSave={(notes) => set({ notes })} />
      <div className="wide"><Switch label="Keep this time free of work" checked={e.busy} onChange={(busy) => set({ busy })} /></div>
      <footer>
        <button type="button" className="primary" onClick={onClose}>Done</button>
        {e.recur && occ && <button type="button" onClick={act(() => (skipDate(ws, occ), app.toast("Removed that one date.", true)))}>Remove only {fmtDay(occ.day, dayOf(app.now))}</button>}
        <button type="button" className="danger" onClick={act(() => (remove(ws, "event", id, e.title), app.toast(`Deleted “${e.title}”.`, true)))}><Icon name="trash" size={18} />Delete{e.recur ? " all" : ""}</button>
      </footer>
    </Dialog>
  );
}
