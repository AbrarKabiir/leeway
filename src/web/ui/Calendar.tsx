import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { newId } from "../../core/doc.ts";
import { isAllDay } from "../../core/ics.ts";
import type { Block } from "../../core/plan.ts";
import { expandEvent, type Occurrence } from "../../core/recur.ts";
import { DAY, MONTHS, clamp, dayOf, fmtDur, fmtRange, fmtTime, minuteOf, startOf, wd3, ymd, WEEKDAYS, weekday, type Day, type Wall } from "../../core/time.ts";
import type { Task } from "../../core/types.ts";
import { moveEvent, moveSeries, pinBlock } from "../state/actions.ts";
import { Icon, IconButton } from "./bits.tsx";
import { useApp, type App } from "./context.ts";
import { partLabel, why } from "./words.ts";

/** Pixels an hour: one a minute. */
const HOUR = 60;
const GUTTER = 52;
export const DRAFT = "draft";

interface Item {
  key: string;
  start: Wall;
  end: Wall;
  title: string;
  hue: number | null;
  look: "block" | "pin" | "event" | "imported" | "past" | "missed" | "current" | "draft";
  hint: string;
  open: () => void;
  move?: (start: Wall, end: Wall) => void;
}
/** The part of an item that falls on one day, with its column among overlapping items. */
interface Piece {
  item: Item;
  key: string;
  day: Day;
  top: number;
  bottom: number;
  lane: number;
  lanes: number;
}

export function Calendar({ from, onNavigate, onDays }: { from: Day; onNavigate: (d: Day) => void; onDays: (n: number) => void }) {
  const app = useApp();
  const { world, shown, now, input } = app;
  const h24 = world.settings.h24;
  const today = dayOf(now);
  const scroller = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [days, setDays] = useState(() => (innerWidth < 700 ? 1 : innerWidth < 1100 ? 3 : 7));

  const start = input.hoursOn(from)?.start ?? 540;
  const minute = minuteOf(now);
  const opening = useRef(from !== today ? start - 40 : minute < start ? Math.max(minute - 60, start - 120) : Math.min(minute - 60, Math.max(start, minute - 180)));

  useLayoutEffect(() => {
    const el = scroller.current!;
    let placed = false;
    const ro = new ResizeObserver(() => {
      if (!el.clientHeight) return;
      const n = clamp(Math.floor((el.clientWidth - GUTTER) / 118), 1, 7);
      const nice = n >= 7 ? 7 : n >= 5 ? 5 : n >= 3 ? 3 : n;
      setDays(nice);
      onDays(nice);
      // Open on the part of the day that matters. On a phone this waits until the calendar is first shown.
      if (!placed) el.scrollTop = Math.floor(clamp(opening.current, 0, DAY) / 60) * HOUR - 14;
      placed = true;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [onDays]);

  const items = useMemo(() => collect(app, from, from + days), [app, from, days]);
  const drag = useDrag(app, grid, from, days, h24);
  const pieces = useMemo(() => {
    const live = drag.moving ? items.map((i) => (i.key === drag.moving!.key ? { ...i, start: drag.moving!.start, end: drag.moving!.end } : i)) : items;
    return layout(live, from, from + days);
  }, [items, drag.moving, from, days]);
  const columns = Array.from({ length: days }, (_, i) => from + i);
  const load = new Map(shown.days.map((d) => [d.day, d]));
  const tags = useMemo(() => dayTags(app, from, from + days), [app, from, days]);
  const restart = shown.leeway && shown.leeway.minutes >= 5 ? shown.leeway.until : null;
  const width = 100 / days;
  const [a, b] = [ymd(from), ymd(from + days - 1)];

  return (
    <section className="calendar" aria-label="Calendar">
      <header className="bar">
        <h2>{days === 1 ? `${WEEKDAYS[weekday(from)]} ${a.d} ${MONTHS[a.m - 1]}` : a.m === b.m ? `${MONTHS[a.m - 1]} ${a.y}` : `${MONTHS[a.m - 1]!.slice(0, 3)} – ${MONTHS[b.m - 1]!.slice(0, 3)} ${b.y}`}</h2>
        <button type="button" onClick={() => onNavigate(today)} disabled={from === today}>Today</button>
        <IconButton icon="left" label="Earlier" keys="[" onClick={() => onNavigate(from - days)} />
        <IconButton icon="right" label="Later" keys="]" onClick={() => onNavigate(from + days)} />
      </header>
      <div className="scroller" ref={scroller} tabIndex={0} role="group" aria-label="Hours of the day">
        <div className="heads" style={{ gridTemplateColumns: `${GUTTER}px repeat(${days}, minmax(0, 1fr))` }}>
          <span />
          {columns.map((d) => {
            const l = load.get(d);
            const t = tags.get(d) ?? [];
            const off = d >= today && !input.hoursOn(d);
            return (
              <div key={d} className={d === today ? "head today" : "head"}>
                <p><b>{ymd(d).d}</b> {days <= 3 && days > 1 ? WEEKDAYS[weekday(d)] : wd3(d)}</p>
                {l && !off ? (
                  <div className={l.planned > l.cap ? "load over" : "load"} title={`${fmtDur(l.planned)} planned, ${fmtDur(l.cap)} a day at most`}>
                    <i style={{ width: `${Math.min(100, (l.planned / Math.max(1, l.cap)) * 100)}%` }} />
                    <span>{l.planned ? fmtDur(l.planned) : "free"}</span>
                  </div>
                ) : <div className="load none"><span>{off ? "day off" : ""}</span></div>}
                {t.slice(0, 2).map((x, i) => (
                  <button key={i} type="button" className={`flag ${x.due ? "due" : ""} ${x.late ? "late" : ""}`} title={x.due ? `${x.title} is due` : x.title} onClick={x.open} disabled={!x.open}>
                    {x.due && <Icon name="flag" size={13} />}<span>{x.title}</span>
                  </button>
                ))}
                {t.length > 2 && <span className="more" title={t.slice(2).map((x) => x.title).join("\n")}>{t.length - 2} more</span>}
              </div>
            );
          })}
        </div>
        <div className="grid" ref={grid} style={{ height: 24 * HOUR, "--hour": `${HOUR}px` } as CSSProperties}>
          <div className="hours" aria-hidden="true">
            {Array.from({ length: 23 }, (_, i) => <span key={i} style={{ top: (i + 1) * HOUR }}>{fmtTime((i + 1) * 60, h24)}</span>)}
          </div>
          <div className="canvas" onPointerDown={drag.create}>
            {columns.map((d, i) => {
              const h = input.hoursOn(d);
              return (
                <div key={d} className="col" style={{ left: `${i * width}%`, width: `${width}%` }}>
                  {h && <i className="work" style={{ top: (h.start / 60) * HOUR, height: ((h.end - h.start) / 60) * HOUR }} />}
                </div>
              );
            })}
            {restart != null && dayOf(restart) >= from && dayOf(restart) < from + days && (
              <div className="restart" style={{ left: `${(dayOf(restart) - from) * width}%`, width: `${width}%`, top: (minuteOf(restart) / 60) * HOUR }}>
                <span>Latest restart</span>
              </div>
            )}
            {pieces.map((p) => <Tile key={p.key} p={p} col={p.day - from} width={width} h24={h24} drag={drag} />)}
            {drag.making && (
              <div className="tile draft" style={place(drag.making.day - from, width, minuteOf(drag.making.start), minuteOf(drag.making.start) + drag.making.end - drag.making.start, 0, 1)}>
                <span className="time">{fmtRange(drag.making.start, drag.making.end, h24)}</span>
              </div>
            )}
            {today >= from && today < from + days && <div className="nowline" style={{ left: `${(today - from) * width}%`, width: `${width}%`, top: (minuteOf(now) / 60) * HOUR }} />}
          </div>
        </div>
      </div>
    </section>
  );
}

const place = (col: number, width: number, top: number, bottom: number, lane: number, lanes: number): CSSProperties => ({
  left: `calc(${(col + lane / lanes) * width}% + 2px)`, width: `calc(${width / lanes}% - 5px)`,
  top: (top / 60) * HOUR + 1, height: Math.max(14, ((bottom - top) / 60) * HOUR - 1.5),
});

function Tile({ p, col, width, h24, drag }: { p: Piece; col: number; width: number; h24: boolean; drag: ReturnType<typeof useDrag> }) {
  const { item } = p;
  const px = ((p.bottom - p.top) / 60) * HOUR;
  // Whole lines only. The grid already shows the time, so the name gets the room first.
  const lines = Math.max(1, Math.floor((px - 7) / 17));
  const fit = lines === 1 ? (px < 19 ? "short tiny" : "short") : lines === 2 ? "brief" : "";
  const moving = drag.moving?.key === item.key;
  const style = { ...place(col, width, p.top, p.bottom, p.lane, p.lanes), ...(item.hue == null ? {} : { "--hue": `var(--h${item.hue})` }), "--lines": lines > 2 ? lines - 1 : lines } as CSSProperties;
  return (
    <button
      type="button" style={style} title={item.hint} data-key={item.key}
      className={`tile ${item.look} ${fit} ${moving ? "moving" : ""} ${item.move ? "movable" : ""}`}
      aria-label={`${item.title}, ${fmtRange(item.start, item.end, h24)}`}
      onPointerDown={(e) => item.move && drag.begin(e, item, "move")}
      onClick={(e) => !(e.detail && drag.endedDrag()) && item.open()}
      onKeyDown={(e) => drag.key(e, item)}
    >
      <span className="name">
        {item.look === "pin" && <Icon name="pin" size={13} />}
        {item.look === "past" && <Icon name="check" size={13} />}
        {item.title}
      </span>{" "}
      <span className="time">{fmtRange(item.start, item.end, h24)}</span>
      {item.move && px >= 24 && <span className="grip" onPointerDown={(e) => drag.begin(e, item, "resize")} />}
    </button>
  );
}

// ---------------------------------------------------------------- what is on the grid

function collect(app: App, from: Day, to: Day): Item[] {
  const { world, shown, now, draft, ws, open, hue } = app;
  const tasks = new Map(world.tasks.map((t) => [t.id, t]));
  const [lo, hi] = [startOf(from), startOf(to)];
  const out: Item[] = [];

  for (const b of shown.blocks) {
    if (b.end <= lo || b.start >= hi) continue;
    const t = tasks.get(b.taskId);
    const isDraft = b.taskId === DRAFT;
    if (!t && !isDraft) continue;
    out.push(isDraft ? draftItem(b, draft?.title ?? "") : blockItem(app, b, t!));
  }
  for (const s of world.sessions) {
    const t = tasks.get(s.taskId);
    if (!t || s.state === "skipped" || s.state === "active" || s.end > now + (s.state === "done" ? 1 : 0) || s.end <= lo || s.start >= hi) continue;
    out.push({
      key: s.id, start: s.start, end: s.end, title: t.title, hue: hue(t.tag), look: s.state === "done" ? "past" : "missed",
      hint: s.state === "done" ? "Done" : "Planned, but not confirmed", open: () => open({ at: "task", id: t.id, occ: s.occ }),
    });
  }
  const event = (o: Occurrence, isDraft = false): Item => ({
    key: isDraft ? `${DRAFT}/${o.day}` : o.event.recur ? `${o.event.id}/${o.day}` : o.event.id,
    start: o.start, end: o.end, title: o.event.title, hue: hue(o.event.tag), look: isDraft ? "draft" : "event", hint: o.event.title,
    open: () => !isDraft && open({ at: "event", id: o.event.id, occ: o }),
    ...(isDraft ? {} : {
      move: (start: Wall, end: Wall) => {
        moveEvent(ws, o, start, end - start);
        if (o.event.recur)
          app.toast("Moved this one only.", true, {
            label: "Move them all",
            run: () => {
              ws.undo();
              moveSeries(ws, o.event, o.start, start, end - start);
            },
          });
      },
    }),
  });
  for (const e of world.events) if (!wholeDay(e.start, e.duration)) for (const o of expandEvent(e, from, to)) out.push(event(o));
  if (draft?.kind === "event" && draft.start != null) {
    const e = { id: DRAFT, title: draft.title || "New event", notes: "", start: draft.start, duration: draft.estimate, recur: draft.recur, except: [], tag: draft.tag, busy: true };
    for (const o of expandEvent(e, from, to)) out.push(event(o, true));
  }
  for (const c of world.calendars)
    for (const e of c.events)
      if (e.end > lo && e.start < hi && !isAllDay(e))
        out.push({
          key: `${c.id}/${e.uid}`, start: e.start, end: e.end, title: e.title, hue: null, look: "imported", hint: `${e.title} (${c.name})`,
          open: () => open({ at: "imported", title: e.title, calendar: c.name, start: e.start, end: e.end }),
        });
  return out;
}

const wholeDay = (start: Wall, duration: number) => minuteOf(start) === 0 && duration % DAY === 0;

const draftItem = (b: Block, title: string): Item => ({
  key: b.id, start: b.start, end: b.end, title: title || "New task", hue: null, look: "draft", hint: "Where this would go", open: () => {},
});

function blockItem(app: App, b: Block, t: Task): Item {
  const part = partLabel(b);
  return {
    key: b.id, start: b.start, end: b.end, title: t.title, hue: app.hue(t.tag),
    look: b.kind === "session" ? "current" : b.kind === "pin" ? "pin" : "block",
    hint: `${t.title}${part ? ` (${part})` : ""}\n${why(b.why)}`,
    open: () => app.open({ at: "task", id: t.id, occ: b.occ }),
    ...(b.kind === "session" ? {} : {
      move: (start: Wall, end: Wall) => {
        const at = Math.max(start, Math.ceil(app.now / 5) * 5);
        pinBlock(app.ws, b, at, at + end - start, t.title);
        app.toast("Pinned here. Everything else has moved around it.", true);
      },
    }),
  };
}

interface Tag {
  title: string;
  due: boolean;
  late?: boolean;
  open?: () => void;
}
/** Things that belong to a day rather than a time: deadlines and all-day events. */
function dayTags(app: App, from: Day, to: Day) {
  const out = new Map<Day, Tag[]>();
  const add = (d: Day, x: Tag) => d >= from && d < to && out.set(d, [...(out.get(d) ?? []), x]);
  for (const t of app.world.tasks) if (!t.done && !t.recur && t.deadline != null) add(dayOf(t.deadline - 1), { title: t.title, due: true, late: app.shown.jobs.get(t.id)?.lateBy != null, open: () => app.open({ at: "task", id: t.id, occ: null }) });
  for (const e of app.world.events)
    if (wholeDay(e.start, e.duration)) for (const o of expandEvent(e, from, to)) for (let d = o.day; startOf(d) < o.end; d++) add(d, { title: e.title, due: false, open: () => app.open({ at: "event", id: e.id, occ: o }) });
  for (const c of app.world.calendars) for (const e of c.events) if (isAllDay(e)) for (let d = Math.max(from, dayOf(e.start)); d < to && startOf(d) < e.end; d++) add(d, { title: e.title, due: false });
  return out;
}

function layout(items: Item[], from: Day, to: Day): Piece[] {
  const out: Piece[] = [];
  for (let day = from; day < to; day++) {
    const s = startOf(day);
    const pieces = items
      .filter((i) => i.start < s + DAY && i.end > s)
      .map((item): Piece => ({
        item, day, key: dayOf(item.start) === day ? item.key : `${item.key}+${day}`,
        top: Math.max(0, item.start - s), bottom: Math.min(DAY, item.end - s), lane: 0, lanes: 1,
      }))
      .sort((a, b) => a.top - b.top || b.bottom - a.bottom);
    let group: Piece[] = [];
    let ends: number[] = [];
    let reach = -1;
    const close = () => {
      for (const p of group) p.lanes = ends.length;
      out.push(...group);
      group = [];
      ends = [];
    };
    for (const p of pieces) {
      if (p.top >= reach) close();
      let lane = ends.findIndex((e) => e <= p.top);
      if (lane < 0) lane = ends.length;
      ends[lane] = p.bottom;
      p.lane = lane;
      group.push(p);
      reach = Math.max(group.length > 1 ? reach : -1, p.bottom);
    }
    close();
  }
  // A fixed order keeps each tile's element in place, so it can glide when the plan changes.
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

// ---------------------------------------------------------------- dragging

interface Moving {
  key: string;
  start: Wall;
  end: Wall;
}

function useDrag(app: App, grid: { current: HTMLDivElement | null }, from: Day, days: number, h24: boolean) {
  const [moving, setMoving] = useState<Moving | null>(null);
  const [making, setMaking] = useState<{ day: Day; start: Wall; end: Wall } | null>(null);
  /** A drag ends in a click, which is not meant as one. It always comes before the next press. */
  const ended = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  const latest = useRef(app);
  latest.current = app;
  useEffect(() => {
    const press = () => void (ended.current = false);
    addEventListener("pointerdown", press, true);
    return () => {
      removeEventListener("pointerdown", press, true);
      stop.current?.();
    };
  }, []);

  /** The wall minute under the pointer. */
  const locate = (x: number, y: number): Wall => {
    const r = grid.current!.querySelector(".canvas")!.getBoundingClientRect();
    const col = clamp(Math.floor(((x - r.left) / r.width) * days), 0, days - 1);
    return startOf(from + col) + clamp(((y - r.top) / HOUR) * 60, 0, DAY);
  };
  const snap = (w: number, fine: boolean) => Math.round(w / (fine ? 5 : 15)) * (fine ? 5 : 15);

  function track(e: RPointerEvent, onMove: (at: Wall, fine: boolean) => void, onEnd: (dropped: boolean) => void) {
    const origin = { x: e.clientX, y: e.clientY };
    let live = false;
    let frame = 0;
    let at = { ...origin, fine: false };
    const scroller = grid.current!.closest(".scroller")!;
    /** Held near the top or bottom edge, the day scrolls along. */
    const roll = () => {
      const r = scroller.getBoundingClientRect();
      const head = scroller.querySelector(".heads")!.getBoundingClientRect().height;
      const speed = clamp(at.y - (r.bottom - 36), 0, 36) - clamp(r.top + head + 36 - at.y, 0, 36);
      if (speed) {
        scroller.scrollBy(0, speed / 3);
        onMove(locate(at.x, at.y), at.fine);
      }
      frame = requestAnimationFrame(roll);
    };
    const move = (m: PointerEvent) => {
      if (!live && Math.hypot(m.clientX - origin.x, m.clientY - origin.y) < 5) return;
      if (!live) frame = requestAnimationFrame(roll);
      live = true;
      m.preventDefault();
      at = { x: m.clientX, y: m.clientY, fine: m.altKey };
      onMove(locate(at.x, at.y), at.fine);
    };
    const finish = (dropped: boolean) => {
      cancelAnimationFrame(frame);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", esc, true);
      stop.current = null;
      if (live) ended.current = true;
      onEnd(dropped && live);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const esc = (k: globalThis.KeyboardEvent) => k.key === "Escape" && (k.stopPropagation(), finish(false));
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", esc, true);
    stop.current = cancel;
  }

  return {
    moving, making,
    endedDrag: () => ended.current,
    begin(e: RPointerEvent, item: Item, how: "move" | "resize") {
      // Touch scrolls the calendar; times can be changed in the editor instead.
      if (e.button !== 0 || e.pointerType === "touch" || !item.move) return;
      e.stopPropagation();
      const grab = locate(e.clientX, e.clientY) - item.start;
      const length = item.end - item.start;
      let to: Moving = { key: item.key, start: item.start, end: item.end };
      track(
        e,
        (at, fine) => {
          if (how === "move") {
            // The day comes from the pointer, so a tile grabbed near its foot does not slip to the day before.
            const day = startOf(dayOf(at));
            const start = clamp(snap(at - grab, fine), day, day + DAY - 15);
            to = { key: item.key, start, end: start + length };
          } else to = { ...to, end: Math.max(item.start + (fine ? 5 : 15), snap(Math.min(at, startOf(dayOf(item.start) + 1)), fine)) };
          setMoving(to);
        },
        (dropped) => {
          setMoving(null);
          if (dropped && (to.start !== item.start || to.end !== item.end)) item.move!(to.start, to.end);
        },
      );
    },
    /** Drag across empty space to make an event there. */
    create(e: RPointerEvent) {
      if (e.button !== 0 || e.pointerType === "touch" || (e.target as HTMLElement).closest(".tile")) return;
      const at = locate(e.clientX, e.clientY);
      const anchor = Math.floor(at / 15) * 15;
      const day = dayOf(at);
      let made = { day, start: anchor, end: anchor + 15 };
      track(
        e,
        (p, fine) => {
          const q = clamp(snap(p - startOf(dayOf(p)), fine), 0, DAY) + startOf(day);
          made = q <= anchor ? { day, start: q, end: anchor + 15 } : { day, start: anchor, end: q };
          setMaking(made);
        },
        (dropped) => {
          setMaking(null);
          if (!dropped) return;
          const { ws, open } = latest.current;
          const id = newId();
          ws.edit([{ kind: "event", id, set: { title: "New event", notes: "", start: made.start, duration: made.end - made.start, recur: null, except: [], tag: null, busy: true } }], "add an event");
          open({ at: "event", id, occ: null, fresh: true });
        },
      );
    },
    /** Alt with the arrows moves a focused tile, for anyone not using a pointer. */
    key(e: KeyboardEvent, item: Item) {
      const by = { ArrowUp: -15, ArrowDown: 15, ArrowLeft: -DAY, ArrowRight: DAY }[e.key];
      if (!e.altKey || !by || !item.move) return;
      e.preventDefault();
      item.move(item.start + by, item.end + by);
    },
    h24,
  };
}
