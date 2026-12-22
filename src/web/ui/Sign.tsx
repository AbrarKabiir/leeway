import { useMemo } from "react";
import { plan } from "../../core/plan.ts";
import { WEEKDAYS, dayOf, fmtDur, weekday } from "../../core/time.ts";
import { takeOff, timeOffOptions, type TimeOff } from "../state/actions.ts";
import { Dialog, Icon } from "./bits.tsx";
import { pendingCheckIns } from "../../core/model.ts";
import { useApp } from "./context.ts";
import { sign } from "./words.ts";

/** The clearance sign: how much time can be lost before something is late. */
export function Sign() {
  const app = useApp();
  const s = sign(app.shown, app.world, app.world.settings.h24, pendingCheckIns(app.world, app.now).length);
  return (
    <section className={`sign ${s.tone}`} aria-label="Your leeway" aria-live="polite">
      <p>{s.lead}</p>
      <strong data-testid="leeway">{s.big}</strong>
      <p>{s.rest}</p>
      <div className="actions">
        {s.tone === "over" && s.job && (
          <button type="button" onClick={() => app.open({ at: "rescue", jobId: s.job! })}>
            Show me what would fix it
          </button>
        )}
        {(s.tone === "good" || s.tone === "tight") && (
          <button type="button" onClick={() => app.open({ at: "off" })}>
            <Icon name="sun" size={18} /> Take time off
          </button>
        )}
      </div>
    </section>
  );
}

/** Each option is tried on the real plan before it is offered. */
export function TimeOffDialog({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const { input, now, world } = app;
  const options = useMemo(() => {
    const before = new Set([...plan(input).jobs].filter(([, j]) => j.lateBy != null).map(([id]) => id));
    return timeOffOptions(now, input.hoursOn).map((o) => {
      const p = plan({ ...input, busy: [...input.busy, { start: o.start, end: o.end }] });
      const late = [...p.jobs].filter(([id, j]) => j.lateBy != null && !before.has(id)).map(([id]) => input.jobs.find((j) => j.id === id)!.title);
      return { o, late, left: p.leeway?.minutes ?? null, over: p.stretch != null };
    });
    // Options are fixed while the dialog is open, so they do not shift under the pointer.
  }, []);
  const label = (o: TimeOff) => o.label || `All of ${WEEKDAYS[weekday(dayOf(o.start))]}`;
  return (
    <Dialog title="Take time off" onClose={onClose}>
      <p className="lede">Leeway tried each of these against your plan.</p>
      <ul className="options">
        {options.map(({ o, late, left, over }) => (
          <li key={o.key}>
            <button
              type="button"
              onClick={() => {
                takeOff(app.ws, o);
                app.toast(`${label(o)} is yours.`, true);
                onClose();
              }}
            >
              <b>{label(o)}</b>
              <span className={late.length ? "verdict bad" : over ? "verdict tight" : "verdict good"}>
                {late.length
                  ? `Makes “${late[0]}” late${late.length > 1 ? `, and ${late.length - 1} more` : ""}`
                  : `Safe.${left != null && left > 0 ? ` Leaves ${fmtDur(left)} of leeway` : ""}${over ? ", with some longer days" : ""}`}
              </span>
            </button>
          </li>
        ))}
        {!options.length && <li className="empty">There is no working time to take off in the next week.</li>}
      </ul>
      {world.settings.hours.every((h) => !h) && <p className="lede">You have no working hours set.</p>}
    </Dialog>
  );
}
