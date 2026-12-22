/** Two places a workspace can sync to, behind one shape. Both rely on the same merge. */
import { isDoc, type Doc } from "../../core/doc.ts";
import type { Workspace } from "./workspace.ts";

export type SyncState =
  | { at: "local" }
  | { at: "synced" | "syncing" | "offline"; who: string | null }
  | { at: "problem"; who: string | null; message: string };

export type Term = "month" | "year";
/** What this server charges, if it does. */
export interface Offer {
  trialDays: number;
  prices: { term: Term; amount: number; currency: string }[];
}
export interface Account {
  name: string;
  feed: string | null;
  /** Null where nothing is for sale. */
  plan: { state: "trial" | "paid" | "failing" | "ended"; trialEnds: number } | null;
}
const PAUSED = "Sync is paused until you subscribe. Your plan still works on this device.";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json", "x-leeway": "1" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError("Cannot reach the server. Check your connection.", 0);
  }
  const data = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok || !data) throw new ApiError(data?.error ?? "The server gave an unexpected answer.", r.status);
  return data;
}

const BATCH = 200;

/** Sync with a Leeway server: push what is dirty, pull what is new, listen for more. */
export class ServerSync {
  state: SyncState = { at: "local" };
  account: Account | null = null;
  available = false;
  signups = false;
  offer: Offer | null = null;
  private stream: EventSource | null = null;
  private running = false;
  private again = false;
  private timer = 0;
  private failures = 0;

  constructor(private readonly ws: Workspace, private readonly changed: () => void) {
    ws.onDirty = () => this.soon(300);
    addEventListener("online", () => this.soon(0));
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && this.soon(0));
  }

  async connect() {
    try {
      const s = await api<{ app: string; signups: boolean; account: Account | null; offer: Offer | null }>("/server");
      if (s.app !== "leeway") return;
      this.available = true;
      this.signups = s.signups;
      this.offer = s.offer;
      if (s.account) await this.adopt(s.account);
      else if (this.ws.getMeta("account")) this.set({ at: "problem", who: this.ws.getMeta<string>("account")!, message: "Signed out. Sign in to keep syncing." });
      this.changed();
    } catch (e) {
      // Offline start: carry on from this device, and keep trying if an account was in use.
      const who = this.ws.getMeta<string>("account");
      if (!who || (e instanceof ApiError && e.status > 0)) return;
      this.available = true;
      this.set({ at: "offline", who });
      this.timer = window.setTimeout(() => void this.connect(), 15_000);
    }
  }

  async enter(how: "login" | "signup", name: string, password: string) {
    const account = await api<Account>(`/${how}`, { name, password });
    await this.adopt(account);
  }

  private async adopt(account: Account) {
    const { ws } = this;
    const before = ws.getMeta<string>("account");
    if (ws.mode !== "own") ws.start();
    else if (before && before !== account.name) {
      // Someone else's data was left on this device. Never mix it into this account.
      await ws.erase();
      ws.start();
    }
    if (before !== account.name) {
      ws.setMeta("cursor", 0);
      ws.markAllDirty();
    }
    ws.setMeta("account", account.name);
    this.account = account;
    this.listen();
    await this.sync();
  }

  /** True once a trial has run out unpaid: this device may read from the server but not write to it. */
  get paused() {
    return this.account?.plan?.state === "ended";
  }

  /** Off to Stripe, to pay or to manage what is already paid. */
  async pay(term: Term | null) {
    const { url } = await api<{ url: string }>(term ? "/billing/checkout" : "/billing/manage", term ? { term } : {});
    location.assign(url);
  }
  /** Back from Stripe: ask how things stand now. */
  async settle(): Promise<Account["plan"]> {
    if (!this.account) return null;
    this.account = await api<Account>("/billing/refresh", {});
    this.changed();
    await this.sync();
    return this.account?.plan ?? null;
  }

  /** Returns true if this device was left empty. */
  async leave(): Promise<boolean> {
    await this.sync();
    if (this.paused && this.ws.dirty.size) {
      // These changes exist nowhere else, so signing out must not take them away.
      await api("/logout", {}).catch(() => {});
      this.drop();
      this.ws.setMeta("account", null);
      return false;
    }
    if (this.ws.dirty.size) throw new ApiError("Some changes have not reached the server yet. Connect and try again.", 0);
    await api("/logout", {}).catch(() => {});
    this.drop();
    await this.ws.erase();
    return true;
  }
  drop() {
    this.stream?.close();
    this.stream = null;
    this.account = null;
    clearTimeout(this.timer);
    this.set({ at: "local" });
  }

  setAccount(a: Partial<Account>) {
    if (this.account) this.account = { ...this.account, ...a };
    this.changed();
  }

  private listen() {
    this.stream?.close();
    const s = new EventSource("api/live");
    s.addEventListener("change", (e) => {
      const m = JSON.parse((e as MessageEvent<string>).data) as { seq: number; from: string };
      if (m.from !== this.ws.device && m.seq > (this.ws.getMeta<number>("cursor") ?? 0)) this.soon(0);
    });
    this.stream = s;
  }

  private soon(ms: number) {
    if (!this.account) return;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.sync(), ms);
  }

  async sync(): Promise<void> {
    if (!this.account) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    const who = this.account.name;
    if (this.state.at !== "synced") this.set({ at: "syncing", who });
    try {
      if (this.paused) {
        // They may have subscribed from another device since.
        const now = (await api<{ account: Account | null }>("/server")).account;
        if (now && this.account) this.account = now;
      }
      for (let more = true; more; ) {
        const sent = new Map<string, Doc>();
        for (const id of this.ws.dirty) {
          if (sent.size === BATCH || this.paused) break;
          const d = this.ws.get(id);
          if (d) sent.set(id, d);
        }
        const cursor = this.ws.getMeta<number>("cursor") ?? 0;
        const r = await api<{ docs: unknown[]; seq: number; more: boolean }>("/sync", {
          since: cursor, docs: [...sent.values()], device: this.ws.device,
        });
        if (!this.account) return;
        for (const id of this.ws.receive(r.docs.filter(isDoc))) this.ws.dirty.add(id);
        this.ws.delivered(sent);
        this.ws.setMeta("cursor", r.seq);
        more = r.more || (this.ws.dirty.size > 0 && !this.paused);
      }
      this.failures = 0;
      this.set(this.paused ? { at: "problem", who, message: PAUSED } : { at: "synced", who });
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 402 && this.account?.plan) {
        // The trial ran out while this page was open.
        this.account = { ...this.account, plan: { ...this.account.plan, state: "ended" } };
        this.again = true;
        return;
      }
      if (err.status === 401) {
        this.stream?.close();
        this.account = null;
        this.set({ at: "problem", who, message: "Signed out. Sign in to keep syncing." });
      } else {
        this.set(err.status ? { at: "problem", who, message: err.message } : { at: "offline", who });
        this.soon(Math.min(60_000, 2000 * 2 ** this.failures++));
      }
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.soon(0);
      }
    }
  }

  private set(s: SyncState) {
    this.state = s;
    this.changed();
  }
}

// ---------------------------------------------------------------- hosted on claude.ai

interface CloudSnap {
  docs: { id: string; data(): Record<string, unknown> | undefined }[];
  metadata: { fromCache: boolean };
}
interface CloudDb {
  collection(path: string): {
    doc(id: string): { set(d: Record<string, unknown>): Promise<void> };
    onSnapshot(next: (s: CloudSnap) => void, error: (e: { code: string }) => void): () => void;
  };
}
interface ClaudeHost {
  use(name: "db"): Promise<CloudDb | null>;
  use(name: "user"): Promise<{ id(): Promise<string | null> } | null>;
  use(name: "downloads"): Promise<{ save(f: { filename: string; data: string }): Promise<unknown> } | null>;
  hot?: { data?: unknown; snapshot?(f: () => unknown): void };
}
declare global {
  interface Window {
    claude?: ClaudeHost;
  }
}

/**
 * Sync through the private per-person store a published page gets. It only offers
 * whole-document writes, so both sides merge on read, and a device that finds the
 * stored copy missing something writes the merged one back.
 */
export class CloudSync {
  state: SyncState = { at: "local" };
  private ready = false;
  private writing = false;
  private failures = 0;
  private put: ((d: Doc) => Promise<void>) | null = null;

  constructor(private readonly ws: Workspace, private readonly changed: () => void) {
    ws.onDirty = () => void this.push();
  }

  async connect() {
    const host = window.claude;
    if (!host) return;
    const [db, user] = await Promise.all([host.use("db"), host.use("user")]);
    const id = await user?.id();
    if (!db || !id) return;
    const mine = db.collection(`data/users/${id}`);
    this.put = (d) => mine.doc(d.id).set({ kind: d.kind, f: d.f, c: d.c });
    mine.onSnapshot(
      (snap) => {
        const docs = snap.docs.map((s) => ({ ...s.data(), id: s.id })).filter(isDoc);
        // Someone who already keeps a plan here should never be shown the sample.
        if (docs.length && this.ws.mode === "sample") this.ws.start();
        if (this.ws.mode === "own") {
          const ahead = this.ws.receive(docs);
          for (const id of ahead) this.ws.dirty.add(id);
        }
        if (!snap.metadata.fromCache && !this.ready) {
          this.ready = true;
          if (this.ws.mode === "own") {
            const there = new Set(docs.map((d) => d.id));
            for (const d of this.ws.all()) if (!there.has(d.id)) this.ws.dirty.add(d.id);
          }
        }
        void this.push();
      },
      (e) => {
        this.put = null;
        this.set({ at: "problem", who: null, message: `Saving on this device only (${e.code}).` });
      },
    );
  }

  private connected = () => this.put !== null;

  private async push() {
    if (!this.put || !this.ready || this.writing || this.ws.mode !== "own") return;
    this.writing = true;
    try {
      while (this.ws.dirty.size && this.put) {
        this.set({ at: "syncing", who: null });
        const sent = new Map<string, Doc>();
        for (const id of [...this.ws.dirty].slice(0, 6)) {
          const d = this.ws.get(id);
          if (d) sent.set(id, d);
          else this.ws.dirty.delete(id);
        }
        await Promise.all([...sent.values()].map((d) => this.put!(d)));
        this.ws.delivered(sent);
      }
      this.failures = 0;
      if (this.connected()) this.set({ at: "synced", who: null });
    } catch (e) {
      const code = (e as { code?: string }).code ?? "unavailable";
      if (code === "unavailable" || code === "resource_exhausted") {
        this.set({ at: "offline", who: null });
        setTimeout(() => void this.push(), Math.min(60_000, 2000 * 2 ** this.failures++));
      } else {
        this.put = null;
        this.set({ at: "problem", who: null, message: "Saving on this device only." });
      }
    } finally {
      this.writing = false;
    }
  }

  private set(s: SyncState) {
    if (s.at === this.state.at && s.at !== "problem") return;
    this.state = s;
    this.changed();
  }
}
