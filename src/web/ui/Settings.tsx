import { useEffect, useRef, useState, type FormEvent } from "react";
import { newId } from "../../core/doc.ts";
import { WEEKDAYS, wallNow } from "../../core/time.ts";
import type { Calendar, Hours, Settings as Prefs } from "../../core/types.ts";
import { saveSettings } from "../state/actions.ts";
import { ApiError, ServerSync, api, type Account, type Offer, type Term } from "../state/remote.ts";
import { Choice, Dialog, DurationField, Icon, IconButton, Switch, fromTime, toTime } from "./bits.tsx";
import { useApp } from "./context.ts";
import { backup, readBackup, saveFile } from "./files.ts";
import { ago } from "./words.ts";

export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export const deviceIs24h = () => {
  const c = Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle;
  return c === "h23" || c === "h24";
};
const ORDER = [1, 2, 3, 4, 5, 6, 0];

function Span({ label, value, onChange }: { label: string; value: Hours; onChange: (h: Hours) => void }) {
  const set = (k: keyof Hours) => (s: string) => {
    const m = fromTime(s);
    if (m == null) return;
    const next = { ...value, [k]: k === "end" && m === 0 ? 1440 : m };
    if (next.start < next.end) onChange(next);
  };
  return (
    <span className="span">
      <input type="time" aria-label={`${label}, from`} value={toTime(value.start)} onChange={(e) => set("start")(e.target.value)} />
      <span>to</span>
      <input type="time" aria-label={`${label}, until`} value={toTime(value.end % 1440)} onChange={(e) => set("end")(e.target.value)} />
    </span>
  );
}

function Week({ hours, onChange }: { hours: Prefs["hours"]; onChange: (h: Prefs["hours"]) => void }) {
  const set = (d: number, h: Hours | null) => onChange(hours.map((x, i) => (i === d ? h : x)));
  const usual = hours.find(Boolean) ?? { start: 540, end: 1080 };
  return (
    <ul className="week">
      {ORDER.map((d) => (
        <li key={d}>
          <label><input type="checkbox" checked={!!hours[d]} onChange={(e) => set(d, e.target.checked ? usual : null)} />{WEEKDAYS[d]}</label>
          {hours[d] ? <Span label={WEEKDAYS[d]!} value={hours[d]!} onChange={(h) => set(d, h)} /> : <span className="off">Off</span>}
        </li>
      ))}
    </ul>
  );
}

/** The one question worth asking before starting. */
export function Begin({ onClose }: { onClose: () => void }) {
  const app = useApp();
  const [hours, setHours] = useState<Prefs["hours"]>([null, ...Array.from({ length: 5 }, () => ({ start: 540, end: 1080 })), null]);
  const [cap, setCap] = useState(360);
  return (
    <Dialog title="When can you work?" className="begin" onClose={onClose}>
      <p className="lede">Leeway only plans inside these hours, around your events. You can change this at any time.</p>
      <Week hours={hours} onChange={setHours} />
      <DurationField label="Plan at most this much work a day" value={cap} onSave={setCap} />
      <footer>
        <button
          type="button" className="primary"
          onClick={() => {
            app.ws.start();
            app.ws.edit([{ kind: "settings", id: "settings", set: { hours: hours as never, cap, tz: deviceZone(), h24: deviceIs24h() } }]);
            onClose();
            setTimeout(() => document.getElementById("composer")?.focus(), 50);
          }}
        >
          Start with an empty week
        </button>
      </footer>
    </Dialog>
  );
}

export type Theme = "auto" | "light" | "dark";
export function SettingsDialog({ part, onClose, theme, onTheme, notify, onNotify }: {
  part?: "account" | undefined; onClose: () => void; theme: Theme; onTheme: (t: Theme) => void; notify: boolean; onNotify: (on: boolean) => void;
}) {
  const app = useApp();
  const { ws, world, sync } = app;
  const s = world.settings;
  const set = (x: Partial<Prefs>) => saveSettings(ws, x);
  const server = sync instanceof ServerSync ? sync : null;
  const own = ws.mode === "own";
  const account = useRef<HTMLElement>(null);
  useEffect(() => {
    if (part) account.current?.scrollIntoView({ block: "start" });
  }, [part]);
  return (
    <Dialog title="Settings" className="settings" onClose={onClose}>
      <section>
        <h3>Working hours</h3>
        <Week hours={s.hours} onChange={(hours) => set({ hours })} />
      </section>
      <section>
        <h3>How to plan</h3>
        <DurationField label="Most work in a day" value={s.cap} onSave={(cap) => set({ cap: Math.max(15, cap) })} />
        <p className="hint">Goes over only when a deadline cannot be met otherwise, and tells you when it does.</p>
        <Choice label="Longest stretch" value={s.maxChunk} options={[[50, "50m"], [90, "90m"], [120, "2h"], [180, "3h"]]} onChange={(maxChunk) => set({ maxChunk })} />
        <Choice label="Shortest stretch" value={s.minChunk} options={[[15, "15m"], [30, "30m"], [45, "45m"], [60, "1h"]]} onChange={(minChunk) => set({ minChunk })} />
        <Choice label="Break between" value={s.gap} options={[[0, "None"], [5, "5m"], [10, "10m"], [15, "15m"], [30, "30m"]]} onChange={(gap) => set({ gap })} />
        <Switch label="I have best hours for deep work" checked={s.peak != null} onChange={(on) => set({ peak: on ? { start: 540, end: 720 } : null })} />
        {s.peak && <div className="field"><label>Best hours</label><Span label="Best hours" value={s.peak} onChange={(peak) => set({ peak })} /></div>}
        <Switch label="Learn how long things really take me" hint="Uses the time you track, for each tag, to set aside a realistic amount." checked={s.learnPace} onChange={(learnPace) => set({ learnPace })} />
      </section>
      <section>
        <h3>Calendars</h3>
        <Calendars server={server?.account ? server : null} own={own} />
      </section>
      {server?.available && (
        <section ref={account}>
          <h3>Account</h3>
          <AccountPanel sync={server} />
        </section>
      )}
      <section>
        <h3>This app</h3>
        <Choice label="Clock" value={s.h24 ? 24 : 12} options={[[12, "12-hour"], [24, "24-hour"]]} onChange={(v) => set({ h24: v === 24 })} />
        {!window.claude && <Choice label="Theme" value={theme} options={[["auto", "Match system"], ["light", "Light"], ["dark", "Dark"]]} onChange={onTheme} />}
        {!window.claude && "Notification" in window && <Switch label="Tell me when a block starts" hint="While Leeway is open in a tab." checked={notify} onChange={onNotify} />}
      </section>
      <section>
        <h3>Your data</h3>
        <DataPanel own={own} server={server?.account ? server : null} onClose={onClose} />
      </section>
    </Dialog>
  );
}

function Calendars({ server, own }: { server: ServerSync | null; own: boolean }) {
  const { ws, world, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    setError("");
    try {
      toast(await f());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fromFile = (file: File, into?: Calendar) =>
    run(async () => {
      if (file.size > 10 * 1024 * 1024) throw new Error("That file is too large.");
      const { importIcs, importRange } = await import("../../core/ics.ts");
      const got = importIcs(await file.text(), { tz: deviceZone(), ...importRange(wallNow()) });
      if (!got.events.length) throw new Error("That calendar has nothing in the coming year.");
      const name = into?.name ?? got.name ?? file.name.replace(/\.ics$/i, "");
      ws.edit([{ kind: "calendar", id: into?.id ?? `cal:${newId()}`, set: { name, url: null, events: got.events, busy: into?.busy ?? true, fetchedAt: Date.now(), error: null } }], `import "${name}"`);
      return `Imported ${got.events.length} ${got.events.length === 1 ? "event" : "events"} from ${name}${got.truncated ? ", the most it can hold" : ""}.`;
    });
  const fromUrl = (address: string, into?: Calendar) =>
    run(async () => {
      const r = await api<{ count: number }>("/calendar", { id: into?.id ?? `cal:${newId()}`, url: address, tz: deviceZone() });
      await server?.sync();
      setUrl("");
      return `Imported ${r.count} ${r.count === 1 ? "event" : "events"}.`;
    });
  return (
    <>
      <p className="hint">Bring in your timetable or work calendar and Leeway plans around it. Google, Outlook, Apple and most university systems can export an .ics file.</p>
      <ul className="calendars">
        {world.calendars.map((c) => (
          <li key={c.id}>
            <div>
              <b>{c.name}</b>
              <small className={c.error ? "bad" : ""}>{c.error ?? `${c.events.length} ${c.events.length === 1 ? "event" : "events"}${c.fetchedAt ? `, updated ${ago(c.fetchedAt, Date.now())}` : ""}`}</small>
            </div>
            <label className="mini"><input type="checkbox" checked={c.busy} onChange={(e) => ws.edit([{ kind: "calendar", id: c.id, set: { busy: e.target.checked } }], `change "${c.name}"`)} />Blocks time</label>
            {c.url && server && <button type="button" disabled={busy} onClick={() => void fromUrl(c.url!, c)}>Refresh</button>}
            <IconButton icon="trash" label={`Remove ${c.name}`} onClick={() => (ws.edit([{ kind: "calendar", id: c.id, set: { gone: true, events: [] } }], `remove "${c.name}"`), toast(`Removed ${c.name}.`, true))} />
          </li>
        ))}
      </ul>
      {!own && <p className="hint">Start your own week first. The sample does not keep calendars.</p>}
      {own && (
        <div className="row">
          <label className="button">
            <Icon name="calendar" size={18} />Import an .ics file
            <input type="file" accept=".ics,text/calendar" className="sr" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void fromFile(f); }} />
          </label>
        </div>
      )}
      {server && own && (
        <form className="row" onSubmit={(e) => (e.preventDefault(), void fromUrl(url))}>
          <input type="url" id="cal-url" aria-label="Calendar address" placeholder="https://… .ics, kept up to date" value={url} onChange={(e) => setUrl(e.target.value)} required />
          <button type="submit" disabled={busy || !url}>{busy ? "Reading…" : "Subscribe"}</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}

const money = (amount: number, currency: string) => {
  const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  const value = amount / 10 ** digits;
  return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: Number.isInteger(value) ? 0 : digits }).format(value);
};
export const priceList = (o: Offer) => o.prices.map((p) => `${money(p.amount, p.currency)} a ${p.term}`).join(" or ");
export const longDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "long" });

/** What the account costs, and the way to pay, change or stop. Only shown where the server charges. */
function PlanPanel({ sync, plan }: { sync: ServerSync; plan: NonNullable<Account["plan"]> }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const go = (term: Term | null) => {
    setBusy(true);
    setError("");
    sync.pay(term).catch((e: Error) => (setError(e.message), setBusy(false)));
  };
  const offer = sync.offer;
  const paid = plan.state === "paid" || plan.state === "failing";
  return (
    <div className="plan">
      {plan.state === "paid" && <p>You are subscribed. Thank you.</p>}
      {plan.state === "failing" && <p className="bad">Your last payment did not go through. Update your card to keep syncing.</p>}
      {plan.state === "trial" && <p>Your free trial runs until <b>{longDay(plan.trialEnds)}</b>. Subscribe now and you still pay nothing until then.</p>}
      {plan.state === "ended" && <p>Your free trial has ended. Everything you made is still here and still works on this device. Subscribe to sync, follow calendars and share your feed again.</p>}
      <div className="row">
        {paid ? <button type="button" disabled={busy} onClick={() => go(null)}>{plan.state === "failing" ? "Update card" : "Manage or cancel"}</button>
          : offer?.prices.map((p) => <button key={p.term} type="button" className={p.term === "month" ? "primary" : ""} disabled={busy} onClick={() => go(p.term)}>{money(p.amount, p.currency)} a {p.term}</button>)}
      </div>
      {!paid && offer && !offer.prices.length && <p className="hint">Prices could not be loaded just now. Try again soon.</p>}
      {!paid && <p className="hint">Payment is handled by Stripe. Cancel at any time from here.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}

function AccountPanel({ sync }: { sync: ServerSync }) {
  const { toast } = useApp();
  const [mode, setMode] = useState<"login" | "signup">(sync.signups ? "signup" : "login");
  const [name, setName] = useState(sync.state.at === "problem" ? (sync.state.who ?? "") : "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = async (f: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await f();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  if (sync.account) {
    const feed = sync.account.feed && new URL(sync.account.feed, location.href).href;
    return (
      <>
        <p>Signed in as <b>{sync.account.name}</b>. {sync.paused ? "" : "Changes reach your other devices as they happen."}</p>
        {sync.account.plan && <PlanPanel sync={sync} plan={sync.account.plan} />}
        <Switch
          label="Share my plan as a calendar feed" hint="Subscribe to it from Google, Apple or Outlook. Anyone with the address can read it."
          checked={!!feed} onChange={(on) => void attempt(async () => sync.setAccount(await api<{ feed: string | null }>("/feed", { on })))}
        />
        {feed && (
          <div className="row">
            <input type="text" readOnly aria-label="Feed address" value={feed} onFocus={(e) => e.target.select()} />
            <button type="button" onClick={() => void navigator.clipboard.writeText(feed).then(() => toast("Copied the feed address."), () => setError("Select the address and copy it by hand."))}>Copy</button>
          </div>
        )}
        <Password />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void attempt(async () => { toast((await sync.leave()) ? "Signed out. This device no longer holds your data." : "Signed out. Your plan has changes that were never synced, so it stays on this device."); })}>Sign out</button>
        </div>
      </>
    );
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      await sync.enter(mode, name, password);
      setPassword("");
      toast(mode === "signup" ? (sync.paused ? "Account made." : "Account made. This device is syncing.") : "Signed in.");
    });
  };
  return (
    <form className="account" onSubmit={submit}>
      <p className="hint">An account keeps this plan on this server and on every device you sign in from.{sync.offer && mode === "signup" ? ` Free for ${sync.offer.trialDays} days, no card needed${sync.offer.prices.length ? `, then ${priceList(sync.offer)}` : ""}. Using Leeway on this device alone is always free.` : ""}</p>
      <div className="field"><label htmlFor="acc-name">Name</label><input id="acc-name" type="text" autoComplete="username" autoCapitalize="none" required minLength={2} maxLength={64} value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><label htmlFor="acc-pass">Password</label><input id="acc-pass" type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"} required minLength={mode === "signup" ? 8 : 1} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} /></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>{mode === "signup" ? "Make an account" : "Sign in"}</button>
        {(sync.signups || mode === "signup") && <button type="button" className="text" onClick={() => (setMode(mode === "signup" ? "login" : "signup"), setError(""))}>{mode === "signup" ? "I have one" : "I need one"}</button>}
      </div>
    </form>
  );
}

function Password() {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [old, setOld] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  if (!open) return <button type="button" className="text start" onClick={() => setOpen(true)}>Change password</button>;
  return (
    <form className="account" onSubmit={(e) => {
      e.preventDefault();
      api("/password", { old, password: next }).then(() => (toast("Password changed. Other devices were signed out."), setOpen(false), setOld(""), setNext(""), setError("")), (x: Error) => setError(x.message));
    }}>
      <div className="field"><label htmlFor="pw-old">Current password</label><input id="pw-old" type="password" autoComplete="current-password" required value={old} onChange={(e) => setOld(e.target.value)} /></div>
      <div className="field"><label htmlFor="pw-new">New password</label><input id="pw-new" type="password" autoComplete="new-password" required minLength={8} maxLength={200} value={next} onChange={(e) => setNext(e.target.value)} /></div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><button type="submit" className="primary">Change it</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  );
}

function DataPanel({ own, server, onClose }: { own: boolean; server: ServerSync | null; onClose: () => void }) {
  const { ws, toast } = useApp();
  const [sure, setSure] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const restore = async (f: File) => {
    setError("");
    try {
      const docs = readBackup(await f.text());
      if (ws.mode !== "own") ws.start();
      ws.edit(docs.map((d) => ({ kind: d.kind, id: d.id, set: { gone: false, ...d.f } })), "restore a backup");
      toast(`Restored ${docs.length} records.`, true);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const erase = async () => {
    setError("");
    try {
      if (server) {
        await api("/delete-account", { password });
        server.drop();
      }
      await ws.erase();
      toast("Everything was deleted.");
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      {!ws.durable && <p className="error">This browser is not letting Leeway save, so changes will be lost when you close the page.</p>}
      <div className="row">
        {own && <button type="button" onClick={() => void saveFile(`leeway-${new Date().toLocaleDateString("sv")}.json`, backup(ws.all())).then((ok) => !ok && setError("The file could not be saved here."))}>Download a backup</button>}
        <label className="button">Restore a backup<input type="file" accept=".json,application/json" className="sr" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void restore(f); }} /></label>
        {own && !sure && !window.claude && <button type="button" className="danger" onClick={() => setSure(true)}>{server ? "Delete account" : "Erase everything"}</button>}
      </div>
      {sure && (
        <div className="confirm">
          <p>{server ? "This deletes your account and everything in it, here and on the server. It cannot be undone." : "This erases your plan from this device. It cannot be undone."}</p>
          {server && <div className="field"><label htmlFor="del-pass">Password, to confirm</label><input id="del-pass" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>}
          <div className="row"><button type="button" className="danger solid" onClick={() => void erase()}>Delete it all</button><button type="button" onClick={() => setSure(false)}>Keep it</button></div>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
