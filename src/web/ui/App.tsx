import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { planInput } from "../../core/model.ts";
import { parse, type Parsed } from "../../core/parse.ts";
import { plan as makePlan, type Plan } from "../../core/plan.ts";
import { dayOf, fmtDur, fmtRange, fmtWhen, wallNow } from "../../core/time.ts";
import type { CalEvent, Task, World } from "../../core/types.ts";
import { add, beginBlocks, promises, startWork, stopWork, type Promise as Promised } from "../state/actions.ts";
import { ServerSync, type CloudSync } from "../state/remote.ts";
import type { Workspace } from "../state/workspace.ts";
import { Calendar, DRAFT } from "./Calendar.tsx";
import { Composer, type ComposerHandle } from "./Composer.tsx";
import { AppContext, type App as Ctx, type Open } from "./context.ts";
import { Dialog, Icon, IconButton, Kbd } from "./bits.tsx";
import { EventEditor, TaskEditor } from "./Editor.tsx";
import { CheckIns, Focus, NowCard } from "./Now.tsx";
import { Palette, type Command } from "./Palette.tsx";
import { Rescue } from "./Rescue.tsx";
import { Review } from "./Review.tsx";
import { Begin, SettingsDialog, deviceZone, longDay, type Theme } from "./Settings.tsx";
import { Sign, TimeOffDialog } from "./Sign.tsx";
import { Tasks } from "./Tasks.tsx";
import { impact } from "./words.ts";

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? "⌘" : "Ctrl ";
const dayFirst = (() => {
  const parts = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "numeric" }).formatToParts();
  return parts.findIndex((p) => p.type === "day") < parts.findIndex((p) => p.type === "month");
})();
const remember = {
  get: (k: string) => { try { return localStorage.getItem(`leeway.${k}`); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(`leeway.${k}`, v); } catch { /* a convenience only */ } },
};

/** The wall clock, to the minute. Checked often, because timers stall while a laptop sleeps. */
function useNow() {
  const [now, set] = useState(() => wallNow());
  useEffect(() => {
    const check = () => set(wallNow());
    const id = setInterval(check, 2000);
    document.addEventListener("visibilitychange", check);
    return () => (clearInterval(id), document.removeEventListener("visibilitychange", check));
  }, []);
  return now;
}

/** The world as it would be with the item being typed. */
function withDraft(w: World, p: Parsed, now: number): World {
  const base = { id: DRAFT, title: p.title, notes: "", tag: p.tag, recur: p.recur };
  if (p.kind === "event") {
    const e: CalEvent = { ...base, start: p.start!, duration: p.estimate, except: [], busy: true };
    return { ...w, events: [...w.events, e] };
  }
  const t: Task = {
    ...base, estimate: p.estimate, deadline: p.deadline, notBefore: p.notBefore, priority: p.priority, energy: p.energy,
    window: p.window, done: false, doneAt: null, createdAt: now * 60_000 + 6e7,
  };
  return { ...w, tasks: [...w.tasks, t] };
}

type View = "plan" | "calendar" | "review";
interface Toast {
  id: number;
  text: string;
  /** The step its Undo button takes back. */
  undo: object | null;
  extra?: { label: string; run: () => void };
}

export function App({ ws, sync, watch }: { ws: Workspace; sync: ServerSync | CloudSync | null; watch: (f: () => void) => () => void }) {
  const version = useSyncExternalStore(ws.subscribe, ws.getVersion);
  const [, poke] = useState(0);
  useEffect(() => watch(() => poke((n) => n + 1)), [watch]);
  const now = useNow();
  const today = dayOf(now);
  const world = ws.world;

  // ------------------------------------------------------------ the plan

  const input = useMemo(() => planInput(world, now), [version, now]);
  const plan = useMemo(() => makePlan(input), [input]);

  // Before showing a new minute, turn blocks whose time has come into sessions.
  const promised = useRef<Promised[] | null>(null);
  useLayoutEffect(() => {
    beginBlocks(ws, promised.current ?? ws.getMeta<Promised[]>("promised") ?? [], now);
  }, [ws, now]);
  useEffect(() => {
    promised.current = promises(plan);
    ws.setMeta("promised", promised.current);
  }, [ws, plan]);

  const hot = window.claude?.hot;
  const [text, setText] = useState(() => (hot?.data as { text?: string } | undefined)?.text ?? "");
  const [ignore, setIgnore] = useState<string[]>([]);
  const typed = useRef(text);
  typed.current = text;
  useEffect(() => hot?.snapshot?.(() => ({ text: typed.current })), [hot]);
  const read = useCallback((s: string, skip: string[]) => (s.trim() ? parse(s, { now, h24: world.settings.h24, dayFirst, ignore: skip }) : null), [now, world.settings.h24]);
  const parsed = useMemo(() => read(text, ignore), [read, text, ignore]);
  // Typing stays instant; the preview may lag a frame behind on a very full plan.
  const draft = useDeferredValue(parsed);
  const preview = useMemo<Plan | null>(() => (draft ? makePlan(planInput(withDraft(world, draft, now), now)) : null), [draft, world, now]);
  const effect = useMemo(() => {
    if (!draft || !preview) return null;
    return impact(withDraft(world, draft, now), plan, preview, DRAFT, draft.kind, world.settings.h24);
  }, [draft, preview]);
  const shown = preview ?? plan;

  // ------------------------------------------------------------ interface state

  const [view, setView] = useState<View>("plan");
  const [open, setOpen] = useState<Open | null>(null);
  const [from, setFrom] = useState(today);
  const [days, setDays] = useState(7);
  const [toast, setToast] = useState<Toast | null>(null);
  const [theme, setTheme] = useState<Theme>(() => (remember.get("theme") as Theme | null) ?? "auto");
  const [notify, setNotify] = useState(() => remember.get("notify") === "on");
  const composer = useRef<ComposerHandle>(null);

  // A calendar left open overnight moves on with the day.
  const lastToday = useRef(today);
  useEffect(() => {
    if (lastToday.current !== today && from === lastToday.current) setFrom(today);
    lastToday.current = today;
  }, [today, from]);

  useEffect(() => {
    if (window.claude) return;
    if (theme === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    remember.set("theme", theme);
  }, [theme]);

  useEffect(() => {
    if (ws.mode === "own" && world.settings.tz !== deviceZone()) ws.edit([{ kind: "settings", id: "settings", set: { tz: deviceZone() } }]);
  }, [ws, ws.mode, world.settings.tz]);

  const current = plan.blocks.find((b) => b.kind === "session");
  const currentTitle = current && world.tasks.find((t) => t.id === current.taskId)?.title;
  useEffect(() => {
    document.title = currentTitle ? `${currentTitle} · Leeway` : "Leeway";
  }, [currentTitle]);
  const told = useRef(current?.id);
  useEffect(() => {
    if (current && told.current !== current.id && currentTitle && notify && document.hidden && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification(currentTitle, { body: `Now, for ${fmtDur(current.end - now)}`, tag: "leeway", icon: "icon.svg" });
      } catch { /* Android allows these only from a service worker */ }
    }
    told.current = current?.id;
  }, [current?.id, currentTitle, notify]);

  const say = useCallback((t: string, undo = false, extra?: Toast["extra"]) => setToast({ id: Date.now(), text: t, undo: undo ? ws.lastStep : null, ...(extra ? { extra } : {}) }), [ws]);
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), toast.undo ? 7000 : 4500);
    return () => clearTimeout(id);
  }, [toast]);
  // Coming back from Stripe.
  const returning = useRef(new URLSearchParams(location.search).get("billing"));
  const account = sync instanceof ServerSync ? sync.account : null;
  useEffect(() => {
    if (!returning.current || !account || !(sync instanceof ServerSync)) return;
    const done = returning.current === "done";
    returning.current = null;
    history.replaceState(null, "", location.pathname);
    if (done) sync.settle().then((p) => p?.state === "paid" && say("You are subscribed. Everything is syncing."), () => say("Could not check your subscription. Reload in a moment."));
  }, [account, sync, say]);
  const trial = account?.plan;
  const daysLeft = trial ? Math.ceil((trial.trialEnds - Date.now()) / 86_400_000) : 0;
  const nudge = trial?.state === "ended" ? "Your free trial has ended, so sync is paused. Your plan still works on this device."
    : trial?.state === "failing" ? "Your last payment did not go through."
    : trial?.state === "trial" && daysLeft <= 3 ? `Your free trial ends on ${longDay(trial.trialEnds)}.` : null;
  const goTo = useCallback((d: number) => (setFrom(d), setView((v) => (v === "review" ? "plan" : v))), []);
  const hues = useMemo(() => new Map(world.tags.map((t) => [t.name, t.hue])), [world]);

  const app: Ctx = useMemo(
    () => ({ ws, sync, world, now, input, plan, shown, draft, hue: (t) => (t == null ? null : (hues.get(t) ?? null)), open: setOpen, toast: say, goTo }),
    [ws, sync, world, now, input, plan, shown, draft, hues, say, goTo],
  );

  const submit = () => {
    // Read again rather than trust a preview that may be a frame old.
    const p = read(text, ignore);
    if (!p) return;
    const after = makePlan(planInput(withDraft(world, p, now), now));
    const result = impact(withDraft(world, p, now), plan, after, DRAFT, p.kind, world.settings.h24);
    add(ws, p);
    setText("");
    setIgnore([]);
    say(`${p.title || "Untitled"}: ${result.text}`, true);
    if (p.kind === "event" && p.start != null && (dayOf(p.start) < from || dayOf(p.start) >= from + days)) setFrom(dayOf(p.start));
  };
  const undo = useCallback(() => {
    const l = ws.undo();
    say(l ? `Undid: ${l}.` : "Nothing to undo.");
  }, [ws, say]);
  const redo = useCallback(() => {
    const l = ws.redo();
    say(l ? `Did again: ${l}.` : "Nothing to redo.");
  }, [ws, say]);
  const startOrStop = useCallback(() => {
    const active = world.sessions.find((s) => s.state === "active");
    const title = (id: string) => world.tasks.find((t) => t.id === id);
    if (active) return stopWork(ws, active, now, title(active.taskId)?.title ?? ""), say("Stopped. The time is logged.", true);
    const b = plan.blocks.find((x) => x.end > now);
    const t = b && title(b.taskId);
    if (b && t) startWork(ws, t, b.occ, now, b.end - Math.max(b.start, now)), say(`Started “${t.title}”.`, true);
  }, [ws, world, plan, now, say]);

  const commands = useMemo<Command[]>(() => [
    { label: "Add a task or event", icon: "plus", keys: "N", run: () => composer.current?.focus() },
    { label: world.sessions.some((s) => s.state === "active") ? "Stop working" : "Start the next thing", icon: "play", keys: "S", run: startOrStop },
    { label: "Take time off", icon: "sun", keys: "O", run: () => setOpen({ at: "off" }) },
    { label: "Go to today", icon: "calendar", keys: "T", run: () => goTo(today) },
    { label: view === "review" ? "Back to the plan" : "Review the past two weeks", icon: "chart", keys: "R", run: () => setView(view === "review" ? "plan" : "review") },
    { label: "Undo", icon: "undo", keys: `${MOD}Z`, run: undo },
    { label: "Redo", icon: "redo", keys: MAC ? "⇧⌘Z" : "Ctrl Y", run: redo },
    { label: "Settings, calendars and account", icon: "gear", keys: ",", run: () => setOpen({ at: "settings" }) },
    { label: "Keyboard shortcuts", icon: "help", keys: "?", run: () => setOpen({ at: "keys" }) },
  ], [world, view, today, startOrStop, goTo, undo, redo]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === "k") return e.preventDefault(), setOpen(open?.at === "palette" ? null : { at: "palette" });
    const el = e.target as HTMLElement;
    const typing = el.matches?.("input:not([type=checkbox]):not([type=radio]), textarea, select");
    if (open || typing) return;
    if (mod && k === "z") return e.preventDefault(), e.shiftKey ? redo() : undo();
    if (mod && k === "y") return e.preventDefault(), redo();
    if (mod || e.altKey) return;
    const hit = commands.find((c) => c.keys?.toLowerCase() === k);
    if (hit) return e.preventDefault(), hit.run();
    if (k === "/") return e.preventDefault(), setOpen({ at: "palette" });
    if (k === "[") goTo(from - days);
    if (k === "]") goTo(from + days);
  };
  useLayoutEffect(() => {
    const f = (e: KeyboardEvent) => keys.current(e);
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);

  const close = useCallback(() => setOpen(null), []);
  const askNotify = async (on: boolean) => {
    const ok = on && (await Notification.requestPermission()) === "granted";
    setNotify(ok);
    remember.set("notify", ok ? "on" : "off");
    if (on && !ok) say("Your browser is blocking notifications for this page.");
  };

  return (
    <AppContext.Provider value={app}>
      <div className={`app view-${view}`}>
        <header className="top">
          <a className="logo" href="#composer" onClick={(e) => (e.preventDefault(), goTo(today))} aria-label="Leeway, go to today"><Logo /><span>Leeway</span></a>
          <Composer ref={composer} text={text} parsed={parsed} impact={effect} onText={(s) => (setText(s), !s && setIgnore([]))} onIgnore={(x) => setIgnore([...ignore, x])} onSubmit={submit} />
          <nav className="tools" aria-label="Tools">
            <IconButton icon="undo" label={ws.canUndo ? `Undo: ${ws.canUndo}` : "Undo"} keys={`${MOD}Z`} onClick={undo} disabled={!ws.canUndo} />
            <IconButton icon="search" label="Find or do anything" keys={`${MOD}K`} onClick={() => setOpen({ at: "palette" })} />
            <IconButton icon="chart" className={view === "review" ? "on wide" : "wide"} label={view === "review" ? "Back to the plan" : "Review"} keys="R" onClick={() => setView(view === "review" ? "plan" : "review")} />
            <button type="button" className="ghost square" aria-label={`Settings. ${status(sync)}`} title={`Settings (,)\n${status(sync)}`} onClick={() => setOpen({ at: "settings" })}>
              <Icon name="gear" /><i className={`sync ${sync?.state.at ?? "local"}`} />
            </button>
          </nav>
        </header>
        {ws.mode === "sample" && (
          <div className="sample" role="note">
            <p><b>This is a sample week.</b> Try anything: nothing here is saved.</p>
            <button type="button" onClick={() => setOpen({ at: "begin" })}>Start my own</button>
          </div>
        )}
        {nudge && ws.mode === "own" && (
          <div className="sample" role="note">
            <p>{nudge}</p>
            <button type="button" onClick={() => setOpen({ at: "settings", part: "account" })}>{trial?.state === "failing" ? "Update card" : "See plans"}</button>
          </div>
        )}
        <main>
          <aside>
            <Sign />
            <CheckIns />
            <NowCard />
            {plan.stretch && (plan.leeway?.minutes ?? 0) >= 0 && (
              <p className="notice"><Icon name="alert" size={18} />To meet every deadline, some days go up to {fmtDur(plan.stretch.cap)}, more than the {fmtDur(world.settings.cap)} you asked for.</p>
            )}
            <Tasks />
          </aside>
          {view === "review" ? <Review /> : <Calendar from={from} onNavigate={goTo} onDays={setDays} />}
        </main>
        <nav className="tabs" aria-label="Views">
          {([["plan", "list", "Plan"], ["calendar", "calendar", "Calendar"], ["review", "chart", "Review"]] as const).map(([v, icon, label]) => (
            <button key={v} type="button" aria-current={view === v ? "page" : undefined} onClick={() => setView(v)}><Icon name={icon} />{label}</button>
          ))}
        </nav>
        <div className="toasts" role="status" aria-live="polite">
          {toast && (
            <div className="toast" key={toast.id}>
              <span>{toast.text}</span>
              {toast.extra && <button type="button" onClick={() => (toast.extra!.run(), setToast(null))}>{toast.extra.label}</button>}
              {toast.undo && toast.undo === ws.lastStep && <button type="button" onClick={undo}>Undo</button>}
            </div>
          )}
        </div>
      </div>

      {open?.at === "task" && <TaskEditor key={open.id} id={open.id} occ={open.occ} onClose={close} />}
      {open?.at === "event" && <EventEditor key={open.id} id={open.id} occ={open.occ} fresh={open.fresh} onClose={close} />}
      {open?.at === "imported" && (
        <Dialog title={open.title} onClose={close}>
          <p className="lede">{fmtWhen(open.start, today, world.settings.h24)}, {fmtRange(open.start, open.end, world.settings.h24)}. From your calendar “{open.calendar}”, so it can only be changed there.</p>
        </Dialog>
      )}
      {open?.at === "rescue" && <Rescue jobId={open.jobId} onClose={close} />}
      {open?.at === "off" && <TimeOffDialog onClose={close} />}
      {open?.at === "begin" && <Begin onClose={close} />}
      {open?.at === "settings" && <SettingsDialog part={open.part} onClose={close} theme={theme} onTheme={setTheme} notify={notify} onNotify={(on) => void askNotify(on)} />}
      {open?.at === "palette" && <Palette commands={commands} onClose={close} />}
      {open?.at === "focus" && <Focus onClose={close} />}
      {open?.at === "keys" && (
        <Dialog title="Keyboard shortcuts" onClose={close}>
          <ul className="keys">
            {[...commands.filter((c) => c.keys).map((c) => [c.label, c.keys!] as const), ["Find or do anything", `${MOD}K`], ["Earlier and later", "[  ]"], ["Move the selected block", MAC ? "⌥ arrows" : "Alt arrows"], ["Drag in 5-minute steps", MAC ? "hold ⌥" : "hold Alt"]].map(([l, k]) => <li key={l}><span>{l}</span><Kbd>{k}</Kbd></li>)}
          </ul>
        </Dialog>
      )}
    </AppContext.Provider>
  );
}

function status(sync: ServerSync | CloudSync | null): string {
  switch (sync?.state.at) {
    case "synced": return "Everything is saved and synced.";
    case "syncing": return "Syncing.";
    case "offline": return "Offline. Changes are kept here and will sync later.";
    case "problem": return sync.state.message;
    default: return "Saved on this device.";
  }
}

const Logo = () => (
  <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
    <rect width="32" height="32" rx="7" fill="var(--sign)" />
    <rect x="2.5" y="2.5" width="27" height="27" rx="5" fill="none" stroke="#fff" strokeWidth="1.5" />
    <path d="M9 8v16M23 8v16" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
    <path d="M13 16h6M13 16l2.2-2.4M13 16l2.2 2.4M19 16l-2.2-2.4M19 16l-2.2 2.4" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
