/** A small key-value wrapper over IndexedDB that degrades to memory when storage is blocked. */
const NAME = "leeway";
type Area = "docs" | "meta";

export interface Disk {
  load(): Promise<{ docs: unknown[]; meta: Map<string, unknown> }>;
  save(area: Area, entries: [string, unknown][]): Promise<void>;
  wipe(): Promise<void>;
  readonly durable: boolean;
}

export async function openDisk(): Promise<Disk> {
  try {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("docs");
        r.result.createObjectStore("meta");
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
      r.onblocked = () => no(new Error("blocked"));
    });
    // Another tab may need to upgrade; do not stand in its way.
    db.onversionchange = () => db.close();
    const run = <T>(mode: IDBTransactionMode, work: (t: IDBTransaction) => () => T) =>
      new Promise<T>((ok, no) => {
        const t = db.transaction(["docs", "meta"], mode);
        const result = work(t);
        t.oncomplete = () => ok(result());
        t.onerror = t.onabort = () => no(t.error);
      });
    return {
      durable: true,
      load: () =>
        run("readonly", (t) => {
          const docs = t.objectStore("docs").getAll();
          const keys = t.objectStore("meta").getAllKeys();
          const vals = t.objectStore("meta").getAll();
          return () => ({ docs: docs.result, meta: new Map(keys.result.map((k, i) => [String(k), vals.result[i]])) });
        }),
      save: (area, entries) =>
        run("readwrite", (t) => {
          for (const [k, v] of entries) t.objectStore(area).put(v, k);
          return () => undefined;
        }),
      wipe: () =>
        run("readwrite", (t) => {
          t.objectStore("docs").clear();
          t.objectStore("meta").clear();
          return () => undefined;
        }),
    };
  } catch {
    return { durable: false, load: async () => ({ docs: [], meta: new Map() }), save: async () => {}, wipe: async () => {} };
  }
}
