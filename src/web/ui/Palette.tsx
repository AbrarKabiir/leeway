import { useEffect, useMemo, useRef, useState } from "react";
import { dayOf, fmtDeadline, fmtWhen } from "../../core/time.ts";
import { Dialog, Icon, Kbd, type IconName } from "./bits.tsx";
import { useApp } from "./context.ts";

export interface Command {
  label: string;
  icon: IconName;
  keys?: string;
  run: () => void;
  detail?: string;
}

/** Every word typed must start a word of the label, in any order. */
export function matches(label: string, query: string): boolean {
  const words = label.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((q) => words.some((w) => w.startsWith(q)));
}

export function Palette({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const app = useApp();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const { world, now } = app;
  const results = useMemo(() => {
    const today = dayOf(now);
    const h24 = world.settings.h24;
    const cmds = commands.filter((c) => matches(c.label, q));
    if (!q.trim()) return cmds;
    const tasks: Command[] = world.tasks
      .filter((t) => matches(`${t.title} ${t.tag ?? ""}`, q))
      .sort((a, b) => +a.done - +b.done || b.createdAt - a.createdAt)
      .slice(0, 12)
      .map((t) => ({ label: t.title, icon: t.done ? "check" : "list", detail: t.done ? "finished" : t.deadline != null ? `due ${fmtDeadline(t.deadline, today, h24)}` : "", run: () => app.open({ at: "task", id: t.id, occ: null }) }));
    const events: Command[] = world.events
      .filter((e) => matches(`${e.title} ${e.tag ?? ""}`, q)).slice(0, 8)
      .map((e) => ({ label: e.title, icon: "calendar", detail: e.recur ? "repeats" : fmtWhen(e.start, today, h24), run: () => app.open({ at: "event", id: e.id, occ: null }) }));
    const imported: Command[] = world.calendars
      .flatMap((c) => c.events.filter((e) => e.end > now && matches(e.title, q)).slice(0, 4))
      .slice(0, 6)
      .map((e) => ({ label: e.title, icon: "calendar", detail: fmtWhen(e.start, today, h24), run: () => (app.goTo(dayOf(e.start)), app.open(null)) }));
    return [...tasks, ...events, ...imported, ...cmds];
  }, [q, commands, world, now, app]);
  const active = Math.min(at, results.length - 1);
  useEffect(() => {
    // Braces matter: newer browsers return a promise here, which React would take for a cleanup function.
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <Dialog title="Find or do anything" className="palette" onClose={onClose} bare>
      <div className="line">
        <Icon name="search" />
        <input
          type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={results.length ? `cmd-${active}` : undefined}
          aria-label="Find a task, an event or a command" placeholder="Find a task, an event or a command" autoFocus autoComplete="off" spellCheck={false} value={q}
          onChange={(e) => (setQ(e.target.value), setAt(0))}
          onKeyDown={(e) => {
            const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
            if (step) (e.preventDefault(), setAt((active + step + results.length) % Math.max(1, results.length)));
            if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), run(results[active]));
          }}
        />
      </div>
      <ul id="palette-list" role="listbox" ref={list}>
        {results.map((c, i) => (
          <li key={i} id={`cmd-${i}`} role="option" aria-selected={i === active} onPointerMove={() => i !== active && setAt(i)} onClick={() => run(c)}>
            <Icon name={c.icon} size={18} /><span>{c.label}</span>{c.detail && <small>{c.detail}</small>}{c.keys && <Kbd>{c.keys}</Kbd>}
          </li>
        ))}
        {!results.length && <li className="empty">Nothing matches “{q}”.</li>}
      </ul>
    </Dialog>
  );
}
