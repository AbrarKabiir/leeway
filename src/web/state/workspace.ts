/**
 * The workspace: every document on this device, in memory.
 *
 * All edits go through `edit`, which stamps clocks, records how to undo, saves to
 * disk, tells other tabs and queues the change for sync. The interface never waits
 * for any of that.
 */
import { Clock, isDoc, merge, missingFrom, newId, type Doc, type Json, type Kind } from "../../core/doc.ts";
import { readWorld } from "../../core/model.ts";
import type { World } from "../../core/types.ts";
import { openDisk, type Disk } from "./idb.ts";

export interface Edit {
  kind: Kind;
  id: string;
  set: Record<string, Json>;
}
interface Step {
  label: string;
  edits: Edit[];
}
export type Mode = "loading" | "sample" | "own";

const UNDO_DEPTH = 100;

export class Workspace {
  mode: Mode = "loading";
  /** Bumped on every change; the interface subscribes to it. */
  version = 0;
  readonly device: string;
  /** Documents with changes the remote may not have. */
  readonly dirty = new Set<string>();
  onDirty: () => void = () => {};

  private docs = new Map<string, Doc>();
  private clock: Clock;
  private meta = new Map<string, unknown>();
  private unsaved = new Set<string>();
  private saving: Promise<void> | null = null;
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private listeners = new Set<() => void>();
  private cache: { version: number; world: World } | null = null;
  private channel: BroadcastChannel | null = null;

  private constructor(private readonly disk: Disk) {
    this.device = newId(8);
    this.clock = new Clock(this.device);
  }

  static async open(): Promise<Workspace> {
    const disk = await openDisk();
    const w = new Workspace(disk);
    const saved = await disk.load().catch(() => ({ docs: [], meta: new Map<string, unknown>() }));
    w.meta = saved.meta;
    for (const d of saved.docs) if (isDoc(d)) w.absorb(d);
    for (const id of (w.meta.get("dirty") as string[] | undefined) ?? []) if (w.docs.has(id)) w.dirty.add(id);
    w.mode = w.meta.get("started") === true ? "own" : "sample";
    try {
      w.channel = new BroadcastChannel("leeway");
      w.channel.onmessage = (e: MessageEvent) => w.fromTab(e.data);
    } catch {
      // Sandboxed frames may refuse it; other tabs then catch up through sync.
    }
    addEventListener("pagehide", () => void w.flush());
    return w;
  }

  get durable() {
    return this.disk.durable;
  }

  // ------------------------------------------------------------ reading

  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  getVersion = () => this.version;
  get world(): World {
    if (this.cache?.version !== this.version) this.cache = { version: this.version, world: readWorld(this.docs.values()) };
    return this.cache.world;
  }
  get = (id: string) => this.docs.get(id);
  all = () => [...this.docs.values()];
  getMeta = <T>(key: string) => this.meta.get(key) as T | undefined;
  setMeta(key: string, value: unknown) {
    this.meta.set(key, value);
    if (this.mode === "own") void this.disk.save("meta", [[key, value]]).catch(() => {});
  }

  // ------------------------------------------------------------ writing

  /** Apply edits as one undoable step. Pass no label for bookkeeping that undo should not touch. */
  edit(edits: Edit[], label?: string) {
    const back = this.apply(edits);
    if (!back.length || !label) return;
    this.undoStack.push({ label, edits: back });
    if (this.undoStack.length > UNDO_DEPTH) this.undoStack.shift();
    this.redoStack = [];
    this.changed();
  }

  get canUndo() {
    return this.undoStack.at(-1)?.label ?? null;
  }
  get canRedo() {
    return this.redoStack.at(-1)?.label ?? null;
  }
  /** Identifies the step that undo would take back, so an old "Undo" button can tell it has expired. */
  get lastStep(): object | null {
    return this.undoStack.at(-1) ?? null;
  }
  undo = () => this.step(this.undoStack, this.redoStack);
  redo = () => this.step(this.redoStack, this.undoStack);
  /** Undoing is itself an edit, with a fresh clock, so it syncs like any other. */
  private step(from: Step[], to: Step[]): string | null {
    const s = from.pop();
    if (!s) return null;
    to.push({ label: s.label, edits: this.apply(s.edits) });
    this.changed();
    return s.label;
  }

  private apply(edits: Edit[]): Edit[] {
    const back: Edit[] = [];
    const touched: Doc[] = [];
    for (const e of edits) {
      const old = this.docs.get(e.id);
      const f: Record<string, Json> = {};
      const c: Record<string, string> = {};
      const inverse: Record<string, Json> = {};
      for (const [k, v] of Object.entries(e.set)) {
        const was = old?.f[k];
        if (was !== undefined && JSON.stringify(was) === JSON.stringify(v)) continue;
        f[k] = v;
        c[k] = this.clock.next();
        if (was !== undefined) inverse[k] = was;
      }
      if (!Object.keys(f).length) continue;
      // Undoing a creation deletes; undoing that delete must bring it back.
      if (!old) inverse.gone = true;
      else if (f.gone === true && inverse.gone === undefined) inverse.gone = false;
      const next = merge(old, { id: e.id, kind: e.kind, f, c });
      this.docs.set(e.id, next);
      touched.push(next);
      back.unshift({ kind: e.kind, id: e.id, set: inverse });
    }
    if (touched.length) this.commit(touched, true);
    return back;
  }

  private commit(touched: Doc[], local: boolean) {
    for (const d of touched) {
      this.unsaved.add(d.id);
      if (local && this.mode === "own") this.dirty.add(d.id);
    }
    if (this.mode === "own") {
      void this.flush();
      if (local) {
        this.channel?.postMessage({ docs: touched });
        this.onDirty();
      }
    }
    this.changed();
  }

  /** Take in documents from the remote. Returns those where this device knew more. */
  receive(docs: Doc[]): string[] {
    const touched: Doc[] = [];
    const ahead: string[] = [];
    for (const d of docs) {
      const old = this.docs.get(d.id);
      if (old && old.kind !== d.kind) continue;
      if (this.absorb(d)) touched.push(this.docs.get(d.id)!);
      if (old && missingFrom(old, d)) ahead.push(d.id);
    }
    if (touched.length) this.commit(touched, false);
    return ahead;
  }

  private absorb(d: Doc): boolean {
    for (const c of Object.values(d.c)) this.clock.see(c);
    const old = this.docs.get(d.id);
    const next = merge(old, d);
    if (next === old) return false;
    this.docs.set(d.id, next);
    return true;
  }

  private fromTab(m: { docs?: Doc[]; reset?: boolean }) {
    if (m.reset) return location.reload();
    if (this.mode !== "own" || !m.docs) return;
    const touched = m.docs.filter((d) => this.absorb(d)).map((d) => this.docs.get(d.id)!);
    if (touched.length) this.changed();
  }

  /** Mark documents as delivered, unless they changed again in the meantime. */
  delivered(sent: Map<string, Doc>) {
    for (const [id, d] of sent) if (this.docs.get(id) === d || !missingFrom(this.docs.get(id)!, d)) this.dirty.delete(id);
    this.setMeta("dirty", [...this.dirty]);
  }
  markAllDirty() {
    for (const id of this.docs.keys()) this.dirty.add(id);
    this.setMeta("dirty", [...this.dirty]);
  }

  /** Writes are coalesced: whatever changed while one save runs goes into the next. */
  private flush(): Promise<void> {
    if (this.mode !== "own") return Promise.resolve();
    return (this.saving ??= (async () => {
      await Promise.resolve();
      while (this.unsaved.size) {
        const ids = [...this.unsaved];
        this.unsaved.clear();
        try {
          await this.disk.save("docs", ids.map((id) => [id, this.docs.get(id)]));
          await this.disk.save("meta", [["dirty", [...this.dirty]]]);
        } catch (e) {
          console.warn("Leeway could not save to this device.", e);
          break;
        }
      }
      this.saving = null;
    })());
  }
  settled = async () => {
    while (this.saving) await this.saving;
  };

  // ------------------------------------------------------------ whole-workspace changes

  /** Show the sample. It lives only in memory: nothing is saved or synced. */
  showSample(docs: Doc[]) {
    this.replace(docs, "sample");
  }

  /** Leave the sample behind and start keeping data. */
  start(docs: Doc[] = []) {
    this.replace(docs, "own");
    this.meta.set("started", true);
    void this.disk.save("meta", [["started", true]]).catch(() => {});
    for (const d of docs) {
      this.unsaved.add(d.id);
      this.dirty.add(d.id);
    }
    void this.flush();
    this.onDirty();
  }

  /** Forget everything on this device. */
  async erase() {
    await this.settled();
    await this.disk.wipe().catch(() => {});
    this.meta.clear();
    this.channel?.postMessage({ reset: true });
    this.replace([], "sample");
  }

  private replace(docs: Doc[], mode: Mode) {
    this.docs = new Map(docs.map((d) => [d.id, d]));
    this.dirty.clear();
    this.unsaved.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.mode = mode;
    this.changed();
  }

  newClock = () => new Clock(this.device);

  private changed() {
    this.version++;
    for (const f of this.listeners) f();
  }
}
