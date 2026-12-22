import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Clock, type Doc, type Json } from "../src/core/doc.ts";
import { sampleDocs } from "../src/core/sample.ts";
import { wallNow } from "../src/core/time.ts";
import { createApp } from "../src/server/app.ts";
import { Store } from "../src/server/db.ts";
import { FetchError, fetchCalendar, isPublicAddress } from "../src/server/fetchCalendar.ts";

let store: Store;
let app: ReturnType<typeof createApp>;
const setup = (o = {}) => {
  store = new Store(":memory:");
  app = createApp({ store, signups: true, proxied: false, fetchOptions: { allowPrivate: true }, ...o });
};
beforeEach(() => setup());

const post = (path: string, body: unknown, cookie = "", headers: Record<string, string> = {}) =>
  app.request(`/api${path}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-leeway": "1", cookie, ...headers },
  });
const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;
const signup = async (name = "sam") => cookieOf(await post("/signup", { name, password: "correct horse" }));
const clock = new Clock("test");
const doc = (id: string, f: Record<string, Json>): Doc => ({
  id, kind: "task", f, c: Object.fromEntries(Object.keys(f).map((k) => [k, clock.next()])),
});

describe("accounts", () => {
  it("signs up, stays signed in, signs out", async () => {
    const r = await post("/signup", { name: "sam", password: "correct horse" });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/HttpOnly.*SameSite=Lax/i);
    const cookie = cookieOf(r);
    const me = await (await app.request("/api/server", { headers: { cookie } })).json();
    expect(me).toMatchObject({ account: { name: "sam", feed: null } });
    await post("/logout", {}, cookie);
    expect((await post("/sync", { since: 0, docs: [] }, cookie)).status).toBe(401);
  });
  it("refuses weak, taken and wrong credentials", async () => {
    await signup();
    expect((await post("/signup", { name: "SAM", password: "another one" })).status).toBe(409);
    expect((await post("/signup", { name: "kim", password: "short" })).status).toBe(400);
    expect((await post("/signup", { name: "<b>", password: "long enough" })).status).toBe(400);
    expect((await post("/login", { name: "sam", password: "wrong" })).status).toBe(401);
    expect((await post("/login", { name: "nobody", password: "wrong" })).status).toBe(401);
    expect((await post("/login", { name: "Sam", password: "correct horse" })).status).toBe(200);
  });
  it("slows down password guessing", async () => {
    await signup();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await post("/login", { name: "sam", password: `guess${i}` })).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
  it("rejects requests a foreign site could forge", async () => {
    const cookie = await signup();
    const r = await app.request("/api/sync", { method: "POST", body: "{}", headers: { cookie, "content-type": "text/plain" } });
    expect(r.status).toBe(403);
  });
  it("can turn sign-ups off", async () => {
    setup({ signups: false });
    expect((await post("/signup", { name: "sam", password: "correct horse" })).status).toBe(403);
  });
  it("signs other devices out when the password changes", async () => {
    const one = await signup();
    const two = cookieOf(await post("/login", { name: "sam", password: "correct horse" }));
    expect((await post("/password", { old: "nope", password: "new password" }, one)).status).toBe(403);
    expect((await post("/password", { old: "correct horse", password: "new password" }, one)).status).toBe(200);
    expect((await post("/sync", { since: 0, docs: [] }, one)).status).toBe(200);
    expect((await post("/sync", { since: 0, docs: [] }, two)).status).toBe(401);
  });
  it("deletes everything with the account", async () => {
    const cookie = await signup();
    await post("/sync", { since: 0, docs: [doc("a", { title: "x" })] }, cookie);
    expect((await post("/delete-account", { password: "correct horse" }, cookie)).status).toBe(200);
    const again = await signup();
    expect((await (await post("/sync", { since: 0, docs: [] }, again)).json()).docs).toEqual([]);
  });
});

describe("sync", () => {
  it("merges edits from two devices and hands each what it missed", async () => {
    const c = await signup();
    const first = doc("t", { title: "Essay", tag: "a" });
    const r1 = await (await post("/sync", { since: 0, docs: [first] }, c)).json();
    expect(r1.seq).toBe(1);
    await post("/sync", { since: r1.seq, docs: [doc("t", { title: "Essay v2" })] }, c);
    await post("/sync", { since: r1.seq, docs: [doc("t", { tag: "b" })] }, c);
    const r = await (await post("/sync", { since: 1, docs: [] }, c)).json();
    expect(r.docs).toHaveLength(1);
    expect(r.docs[0].f).toEqual({ title: "Essay v2", tag: "b" });
  });
  it("treats a repeated push as a no-op", async () => {
    const c = await signup();
    const d = doc("t", { title: "x" });
    await post("/sync", { since: 0, docs: [d] }, c);
    expect((await (await post("/sync", { since: 0, docs: [d] }, c)).json()).seq).toBe(1);
  });
  it("keeps accounts apart", async () => {
    const [a, b] = [await signup("aa"), await signup("bb")];
    await post("/sync", { since: 0, docs: [doc("secret", { title: "mine" })] }, a);
    expect((await (await post("/sync", { since: 0, docs: [] }, b)).json()).docs).toEqual([]);
  });
  it("pages through large histories", async () => {
    const c = await signup();
    for (let k = 0; k < 3; k++) await post("/sync", { since: 0, docs: Array.from({ length: 500 }, (_, i) => doc(`d${k}-${i}`, { title: "x" })) }, c);
    const one = await (await post("/sync", { since: 0, docs: [] }, c)).json();
    expect([one.docs.length, one.more]).toEqual([1000, true]);
    const two = await (await post("/sync", { since: one.seq, docs: [] }, c)).json();
    expect([two.docs.length, two.more]).toEqual([500, false]);
  });
  it("refuses malformed changes without storing any of the batch", async () => {
    const c = await signup();
    expect((await post("/sync", { since: 0, docs: [doc("ok", { title: "x" }), { id: "bad" }] }, c)).status).toBe(400);
    expect((await post("/sync", { since: 0, docs: [doc("big", { notes: "x".repeat(300_000) })] }, c)).status).toBe(413);
    expect((await app.request("/api/sync", { method: "POST", body: "{", headers: { cookie: c, "x-leeway": "1" } })).status).toBe(400);
    expect((await (await post("/sync", { since: 0, docs: [] }, c)).json()).docs).toEqual([]);
  });
  it("tells other devices the moment something changes", async () => {
    const c = await signup();
    const stream = await app.request("/api/live", { headers: { cookie: c } });
    const reader = stream.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await next()).toContain('"seq":0');
    await post("/sync", { since: 0, docs: [doc("t", { title: "x" })], device: "phone" }, c);
    expect(await next()).toContain('{"seq":1,"from":"phone"}');
    await reader.cancel();
  });
});

describe("feed", () => {
  it("serves the plan computed on the server, only at its secret address", async () => {
    const c = await signup();
    await post("/sync", { since: 0, docs: sampleDocs(wallNow(), "UTC", clock, { h24: false }) }, c);
    const { feed } = await (await post("/feed", { on: true }, c)).json();
    const r = await app.request(feed);
    expect(r.headers.get("content-type")).toContain("text/calendar");
    const text = await r.text();
    expect(text).toContain("SUMMARY:OS lab 3");
    expect((await app.request(feed.replace(/.{4}\.ics/, "AAAA.ics"))).status).toBe(404);
    const next = (await (await post("/feed", { on: true }, c)).json()).feed;
    expect((await app.request(feed)).status).toBe(404);
    expect((await app.request(next)).status).toBe(200);
    await post("/feed", { on: false }, c);
    expect((await app.request(next)).status).toBe(404);
  });
});

describe("calendar import", () => {
  let web: Server;
  let base = "";
  const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Timetable\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTART:${day}T100000Z\r\nDTEND:${day}T110000Z\r\nSUMMARY:Lecture\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  beforeAll(async () => {
    web = createServer((q, s) => {
      if (q.url === "/moved") return void s.writeHead(302, { location: "/cal.ics" }).end();
      if (q.url === "/loop") return void s.writeHead(302, { location: "/loop" }).end();
      if (q.url === "/huge") return void s.end(Buffer.alloc(6 * 1024 * 1024));
      if (q.url === "/html") return void s.end("<html>");
      if (q.url === "/file") return void s.writeHead(302, { location: "file:///etc/passwd" }).end();
      if (q.url === "/cal.ics") return void s.end(ics);
      s.writeHead(404).end();
    });
    await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  });
  afterAll(() => void web.close());

  it("imports, renames safely, and records failures", async () => {
    const c = await signup();
    const r = await post("/calendar", { id: "cal:abcd1", url: `${base}/moved`, tz: "UTC" }, c);
    expect(await r.json()).toMatchObject({ count: 1 });
    const got = (await (await post("/sync", { since: 0, docs: [] }, c)).json()).docs[0];
    expect(got.f).toMatchObject({ name: "Timetable", error: null });
    expect(got.f.events[0][1]).toBe("Lecture");
    for (const [path, say] of [["/nope", /private or gone/], ["/huge", /too large/], ["/html", /calendar/], ["/loop", /redirects/], ["/file", /http/]] as const) {
      const bad = await post("/calendar", { id: "cal:abcd1", url: base + path, tz: "UTC" }, c);
      expect(bad.status).toBe(502);
      expect((await bad.json()).error).toMatch(say);
    }
    const after = (await (await post("/sync", { since: 0, docs: [] }, c)).json()).docs[0];
    expect(after.f.error).toMatch(/http/);
    expect(after.f.events).toHaveLength(1);
  });

  it("will not reach private networks", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.20.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "::ffff:10.0.0.1", "fd00::1", "fe80::1", "2002:7f00:1::", "::"])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
    for (const url of [base, "http://[::1]/", "http://localhost/", "http://2130706433/", "http://0x7f.1/", "ftp://example.com", "not a url"])
      await expect(fetchCalendar(url), url).rejects.toBeInstanceOf(FetchError);
  });
});
