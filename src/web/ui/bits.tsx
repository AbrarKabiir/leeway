import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { fmtDur, isoDay, minuteOf, dayOf, parseIsoDay, startOf, type Wall } from "../../core/time.ts";
import { readDuration } from "../../core/parse.ts";

const PATHS = {
  plus: "M12 5v14M5 12h14", check: "M5 12.5l4.5 4.5L19 7.5", x: "M6 6l12 12M18 6L6 18",
  play: "M8 5.5v13l11-6.5z", stop: "M7 7h10v10H7z", pin: "M9 4h6l-1 6 3 3H7l3-3-1-6zM12 13v7",
  gear: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5", search: "M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4.5 4.5",
  undo: "M9 6L4 11l5 5M4 11h10a5 5 0 010 10h-3", redo: "M15 6l5 5-5 5M20 11H10a5 5 0 000 10h3",
  left: "M14.5 5.5L8 12l6.5 6.5", right: "M9.5 5.5L16 12l-6.5 6.5", flag: "M6 21V4h11l-2.5 4L17 12H6",
  repeat: "M5 11V9a3 3 0 013-3h10M15 3l3 3-3 3M19 13v2a3 3 0 01-3 3H6M9 21l-3-3 3-3",
  calendar: "M5 6.5h14v13H5zM5 10.5h14M9 4v4M15 4v4", list: "M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01",
  chart: "M5 20V11M12 20V5M19 20v-6", trash: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13", sun: "M12 16.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  help: "M9 9a3 3 0 114.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 17.5h.01", alert: "M12 8v5M12 16.5h.01M12 3.5L2.5 20h19z",
} as const;
export type IconName = keyof typeof PATHS;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} fill={name === "play" || name === "stop" ? "currentColor" : "none"} />
    </svg>
  );
}

export function IconButton(p: { icon: IconName; label: string; onClick: () => void; disabled?: boolean; keys?: string; className?: string }) {
  return (
    <button type="button" className={`ghost square ${p.className ?? ""}`} aria-label={p.label} title={p.keys ? `${p.label} (${p.keys})` : p.label} onClick={p.onClick} disabled={p.disabled}>
      <Icon name={p.icon} />
    </button>
  );
}

/**
 * A modal on the platform's own <dialog>: focus trap, Escape and inertness for free.
 * The parent mounts it to open and unmounts it to close.
 */
export function Dialog(p: { title: string; onClose: () => void; children: ReactNode; className?: string; bare?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const close = useRef(p.onClose);
  close.current = p.onClose;
  useLayoutEffect(() => {
    const d = ref.current!;
    const back = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    return () => {
      d.close();
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref} aria-labelledby={id} className={`dialog ${p.className ?? ""}`}
      onCancel={(e) => {
        if (e.target !== ref.current) return;
        e.preventDefault();
        close.current();
      }}
      onPointerDown={(e) => {
        // A press on the backdrop lands on the dialog element itself, outside its box.
        if (e.target !== ref.current) return;
        const r = ref.current.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close.current();
      }}
    >
      {p.bare ? <h2 id={id} className="sr">{p.title}</h2> : (
        <header>
          <h2 id={id}>{p.title}</h2>
          <IconButton icon="x" label="Close" onClick={p.onClose} />
        </header>
      )}
      {p.children}
    </dialog>
  );
}

export function Choice<T extends string | number | null>(p: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="choice">
      <legend>{p.label}</legend>
      <div>
        {p.options.map(([v, text]) => (
          <label key={String(v)}>
            <input type="radio" name={name} checked={v === p.value} onChange={() => p.onChange(v)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function Switch(p: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <span>
        {p.label}
        {p.hint && <small>{p.hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={p.checked} onChange={(e) => p.onChange(e.target.checked)} />
    </label>
  );
}

/** A text field that saves when you leave it or press Enter, and follows outside changes meanwhile. */
export function Field(p: {
  label: string; value: string; onSave: (v: string) => boolean | void; placeholder?: string; list?: string; multiline?: boolean;
  className?: string; autoFocus?: boolean; maxLength?: number;
}) {
  const [text, setText] = useState(p.value);
  const [bad, setBad] = useState(false);
  const editing = useRef(false);
  const id = useId();
  useEffect(() => {
    if (!editing.current) setText(p.value);
  }, [p.value]);
  const latest = useRef({ text, p });
  latest.current = { text, p };
  const save = () => {
    const { text, p } = latest.current;
    editing.current = false;
    if (text === p.value) return setBad(false);
    const ok = p.onSave(text) !== false;
    setBad(!ok);
  };
  // Closing the editor must not lose what was typed.
  useEffect(() => () => void (editing.current && save()), []);
  const common = {
    id, value: text, placeholder: p.placeholder, "aria-invalid": bad || undefined, autoFocus: p.autoFocus, maxLength: p.maxLength,
    onBlur: save,
  };
  return (
    <div className={`field ${p.className ?? ""}`}>
      <label htmlFor={id}>{p.label}</label>
      {p.multiline ? (
        <textarea {...common} rows={3} onChange={(e) => ((editing.current = true), setText(e.target.value))} />
      ) : (
        <input
          {...common} type="text" list={p.list} autoComplete="off"
          onChange={(e) => ((editing.current = true), setText(e.target.value))}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && save()}
        />
      )}
    </div>
  );
}

export const DurationField = (p: { label: string; value: number; onSave: (m: number) => void }) => (
  <Field
    label={p.label} value={fmtDur(p.value)} placeholder="1h 30m"
    onSave={(s) => {
      const m = readDuration(s);
      if (m == null) return false;
      p.onSave(m);
      return true;
    }}
  />
);

export const toTime = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const fromTime = (s: string): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(s);
  return m ? +m[1]! * 60 + +m[2]! : null;
};

/**
 * A date with an optional time. For a deadline, no time means the end of that day,
 * which is stored as the midnight that follows.
 */
export function WhenField(p: { label: string; value: Wall | null; endOfDay?: boolean; onSave: (w: Wall | null) => void }) {
  const id = useId();
  const whole = p.value != null && minuteOf(p.value) === 0;
  const day = p.value == null ? null : whole && p.endOfDay ? dayOf(p.value) - 1 : dayOf(p.value);
  const time = p.value == null || whole ? null : minuteOf(p.value);
  const save = (d: number | null, t: number | null) =>
    p.onSave(d == null ? null : t ? startOf(d) + t : startOf(p.endOfDay ? d + 1 : d));
  return (
    <div className="field when">
      <label htmlFor={id}>{p.label}</label>
      <div>
        <input id={id} type="date" value={day == null ? "" : isoDay(day)} onChange={(e) => (e.target.value === "" || parseIsoDay(e.target.value) != null) && save(parseIsoDay(e.target.value), time)} />
        <input type="time" aria-label={`${p.label}, time`} disabled={day == null} value={time == null ? "" : toTime(time)} onChange={(e) => save(day, fromTime(e.target.value))} />
        {day != null && <IconButton icon="x" label={`Clear ${p.label.toLowerCase()}`} onClick={() => p.onSave(null)} />}
      </div>
    </div>
  );
}

export const Dot = ({ hue }: { hue: number | null }) => <i className="dot" style={hue == null ? undefined : { background: `var(--h${hue})` }} />;
export const Kbd = ({ children }: { children: ReactNode }) => <kbd>{children}</kbd>;
