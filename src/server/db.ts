import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDoc, merge, missingFrom, type Doc, type Patch } from "../core/doc.ts";

/**
 * One table of merged documents, stamped with a per-user sequence number.
 * A device that remembers the last number it saw can ask for "everything since".
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0, feed TEXT UNIQUE, created INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS logins (
    token TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS docs (
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL, seq INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (user, id)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS docs_seq ON docs (user, seq);
  CREATE INDEX IF NOT EXISTS logins_user ON logins (user);
`;

export interface User {
  id: number;
  name: string;
  pass: string;
  feed: string | null;
  created: number;
  /** When the free trial ends. Null until this server starts charging. */
  trial: number | null;
  /** Stripe's id for this person, and its last word on their subscription. */
  customer: string | null;
  status: string | null;
}
const USER = ["id", "name", "pass", "feed", "created", "trial", "customer", "status"];
/** Later changes to the tables, in order. `user_version` counts how many a file has had. */
const MIGRATIONS = [
  "ALTER TABLE users ADD COLUMN trial INTEGER; ALTER TABLE users ADD COLUMN customer TEXT; ALTER TABLE users ADD COLUMN status TEXT; CREATE UNIQUE INDEX users_customer ON users (customer);",
];

export const MAX_DOCS = 20_000;
const PAGE = 1000;

export class Store {
  private readonly db: DatabaseSync;
  private readonly q;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const { user_version: at } = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    for (let v = at; v < MIGRATIONS.length; v++) this.db.exec(`BEGIN IMMEDIATE; ${MIGRATIONS[v]} PRAGMA user_version = ${v + 1}; COMMIT;`);
    const cols = USER.join(", ");
    const p = (sql: string) => this.db.prepare(sql);
    this.q = {
      addUser: p("INSERT INTO users (name, pass, created, trial) VALUES (?, ?, ?, ?)"),
      byName: p(`SELECT ${cols} FROM users WHERE name = ?`),
      byFeed: p(`SELECT ${cols} FROM users WHERE feed = ?`),
      byLogin: p(`SELECT ${USER.map((c) => `u.${c}`).join(", ")} FROM logins l JOIN users u ON u.id = l.user WHERE l.token = ? AND l.expires > ?`),
      byCustomer: p(`SELECT ${cols} FROM users WHERE customer = ?`),
      setCustomer: p("UPDATE users SET customer = ? WHERE id = ?"),
      setStatus: p("UPDATE users SET status = ? WHERE customer = ?"),
      startTrials: p("UPDATE users SET trial = ? WHERE trial IS NULL"),
      dropUser: p("DELETE FROM users WHERE id = ?"),
      setPass: p("UPDATE users SET pass = ? WHERE id = ?"),
      setFeed: p("UPDATE users SET feed = ? WHERE id = ?"),
      login: p("INSERT INTO logins (token, user, expires) VALUES (?, ?, ?)"),
      extend: p("UPDATE logins SET expires = ? WHERE token = ?"),
      logout: p("DELETE FROM logins WHERE token = ?"),
      logoutAll: p("DELETE FROM logins WHERE user = ? AND token <> ?"),
      expire: p("DELETE FROM logins WHERE expires <= ?"),
      seq: p("SELECT seq FROM users WHERE id = ?"),
      setSeq: p("UPDATE users SET seq = ? WHERE id = ?"),
      count: p("SELECT count(*) AS n FROM docs WHERE user = ?"),
      doc: p("SELECT body FROM docs WHERE user = ? AND id = ?"),
      put: p("INSERT INTO docs (user, id, seq, body) VALUES (?, ?, ?, ?) ON CONFLICT (user, id) DO UPDATE SET seq = excluded.seq, body = excluded.body"),
      since: p("SELECT seq, body FROM docs WHERE user = ? AND seq > ? ORDER BY seq LIMIT ?"),
      all: p("SELECT body FROM docs WHERE user = ?"),
    };
  }

  close() {
    this.db.close();
  }

  addUser(name: string, pass: string, trial: number | null = null): User | null {
    if (this.q.byName.get(name)) return null;
    this.q.addUser.run(name, pass, Date.now(), trial);
    return this.byName(name);
  }
  byName = (name: string) => (this.q.byName.get(name) as unknown as User) ?? null;
  byFeed = (feed: string) => (this.q.byFeed.get(feed) as unknown as User) ?? null;
  byLogin = (token: string) => (this.q.byLogin.get(token, Date.now()) as unknown as User) ?? null;
  byCustomer = (customer: string) => (this.q.byCustomer.get(customer) as unknown as User) ?? null;
  setCustomer = (id: number, customer: string) => void this.q.setCustomer.run(customer, id);
  setStatus = (customer: string, status: string | null) => void this.q.setStatus.run(status, customer);
  startTrials = (until: number) => void this.q.startTrials.run(until);
  dropUser = (id: number) => void this.q.dropUser.run(id);
  setPass = (id: number, pass: string) => void this.q.setPass.run(pass, id);
  setFeed = (id: number, feed: string | null) => void this.q.setFeed.run(feed, id);
  login(token: string, user: number, expires: number) {
    this.q.expire.run(Date.now());
    this.q.login.run(token, user, expires);
  }
  extend = (token: string, expires: number) => void this.q.extend.run(expires, token);
  logout = (token: string) => void this.q.logout.run(token);
  logoutOthers = (user: number, keep: string) => void this.q.logoutAll.run(user, keep);

  seq = (user: number): number => (this.q.seq.get(user) as { seq: number } | undefined)?.seq ?? 0;

  /** Merge a batch atomically. Returns the new sequence, or null if nothing changed. */
  push(user: number, patches: Patch[]): number | null {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const start = this.seq(user);
      let seq = start;
      let count = (this.q.count.get(user) as { n: number }).n;
      for (const p of patches) {
        const row = this.q.doc.get(user, p.id) as { body: string } | undefined;
        const old = row && (JSON.parse(row.body) as Doc);
        if (old && old.kind !== p.kind) continue;
        if (!old && ++count > MAX_DOCS) throw new QuotaError();
        if (old && !missingFrom(p, old)) continue;
        this.q.put.run(user, p.id, ++seq, JSON.stringify(merge(old, p)));
      }
      if (seq !== start) this.q.setSeq.run(seq, user);
      this.db.exec("COMMIT");
      return seq === start ? null : seq;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  since(user: number, seq: number): { docs: Doc[]; seq: number; more: boolean } {
    const rows = this.q.since.all(user, seq, PAGE) as { seq: number; body: string }[];
    return { docs: rows.map((r) => JSON.parse(r.body) as Doc), seq: rows.at(-1)?.seq ?? seq, more: rows.length === PAGE };
  }

  all = (user: number): Doc[] => (this.q.all.all(user) as { body: string }[]).map((r) => JSON.parse(r.body) as Doc).filter(isDoc);
}

export class QuotaError extends Error {}
