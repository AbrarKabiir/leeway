import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Clock } from "../src/core/doc.ts";
import { createApp } from "../src/server/app.ts";
import { Billing, billingConfig, type Standing } from "../src/server/billing.ts";
import { Store } from "../src/server/db.ts";
import { FakeStripe, SECRET } from "./fakeStripe.ts";

const DAY = 86_400_000;
let stripe: FakeStripe;
let store: Store;
let app: ReturnType<typeof createApp>;
const config = () => ({ key: "sk_test_x", webhookSecret: SECRET, prices: { month: "price_month", year: "price_year" }, url: "https://leeway.test", trialDays: 14, apiBase: stripe.base });

beforeAll(async () => void (stripe = await new FakeStripe().start()));
afterAll(() => stripe.stop());
beforeEach(() => {
  Object.assign(stripe, { subs: [], sessions: [], down: false });
  store = new Store(":memory:");
  app = createApp({ store, signups: true, proxied: false, billing: new Billing(store, config()) });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

const post = (path: string, body: unknown, cookie = "") =>
  app.request(`/api${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-leeway": "1", cookie } });
const signup = async (name = "sam") => (await post("/signup", { name, password: "correct horse" })).headers.get("set-cookie")!.split(";")[0]!;
const plan = async (cookie: string) => ((await (await app.request("/api/server", { headers: { cookie } })).json()) as { account: { plan: Standing } }).account.plan;
const event = (type: string, object: unknown, secret?: string) => {
  const e = stripe.signed(type, object, secret);
  return app.request("/stripe", { method: "POST", body: e.payload, headers: { "stripe-signature": e.signature } });
};
const doc = () => ({ id: "t1", kind: "task", f: { title: "x" }, c: { title: new Clock("test").next() } });
/** Let the trial run out. */
const expire = () => vi.spyOn(Date, "now").mockReturnValue(Date.now() + 15 * DAY);
const buy = async (cookie: string, term = "month") => {
  const { url } = (await (await post("/billing/checkout", { term }, cookie)).json()) as { url: string };
  await stripe.pay(url.split("/").at(-1)!);
};
const customer = () => store.byName("sam")!.customer!;

describe("billing", () => {
  it("shows Stripe's own prices", async () => {
    const r = (await (await app.request("/api/server")).json()) as { offer: unknown };
    expect(r.offer).toEqual({ trialDays: 14, prices: [{ term: "month", amount: 500, currency: "usd" }, { term: "year", amount: 4800, currency: "usd" }] });
  });

  it("gives everything during the trial, then pauses writing but never reading", async () => {
    const cookie = await signup();
    expect((await plan(cookie)).state).toBe("trial");
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(200);
    const { feed } = (await (await post("/feed", { on: true }, cookie)).json()) as { feed: string };
    expire();
    expect((await plan(cookie)).state).toBe("ended");
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(402);
    const read = await post("/sync", { since: 0, docs: [] }, cookie);
    expect(((await read.json()) as { docs: unknown[] }).docs).toHaveLength(1);
    expect((await post("/calendar", { id: "cal:abcd", url: "https://x.test/a.ics" }, cookie)).status).toBe(402);
    expect((await post("/feed", { on: true }, cookie)).status).toBe(402);
    expect((await app.request(feed)).status).toBe(402);
  });

  it("opens up when Stripe says it was paid, and closes when it ends", async () => {
    const cookie = await signup();
    await buy(cookie);
    expire();
    expect((await plan(cookie)).state).toBe("ended");
    expect((await event("checkout.session.completed", { customer: customer() })).status).toBe(200);
    expect((await plan(cookie)).state).toBe("paid");
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(200);
    await stripe.set(customer(), "past_due");
    await event("customer.subscription.updated", { customer: customer() });
    expect((await plan(cookie)).state).toBe("failing");
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(200);
    await stripe.set(customer(), "canceled");
    await event("customer.subscription.deleted", { customer: customer() });
    expect((await plan(cookie)).state).toBe("ended");
  });

  it("does not wait for the webhook when someone comes back from paying", async () => {
    const cookie = await signup();
    await buy(cookie);
    expect(((await (await post("/billing/refresh", {}, cookie)).json()) as { plan: Standing }).plan.state).toBe("paid");
  });

  it("asks Stripe rather than believing an event that arrives late", async () => {
    const cookie = await signup();
    await buy(cookie);
    await stripe.set(customer(), "canceled");
    await event("customer.subscription.updated", { customer: customer(), status: "active" });
    expect(store.byName("sam")!.status).toBe("canceled");
  });

  it("ignores events Stripe did not sign, and people it does not know", async () => {
    const cookie = await signup();
    await buy(cookie);
    expect((await event("checkout.session.completed", { customer: customer() }, "whsec_forged")).status).toBe(400);
    expect((await app.request("/stripe", { method: "POST", body: "{}" })).status).toBe(400);
    expect(store.byName("sam")!.status).toBeNull();
    expect((await event("customer.subscription.updated", { customer: "cus_stranger" })).status).toBe(200);
  });

  it("never sells the same person two subscriptions", async () => {
    const cookie = await signup();
    await post("/billing/checkout", { term: "month" }, cookie);
    await post("/billing/checkout", { term: "year" }, cookie);
    expect(stripe.sessions.map((s) => s.status)).toEqual(["expired", "open"]);
    await stripe.pay(stripe.sessions[1]!.id);
    const again = (await (await post("/billing/checkout", { term: "month" }, cookie)).json()) as { url: string };
    expect(again.url).toContain("/portal/");
    expect(stripe.sessions).toHaveLength(2);
  });

  it("keeps the rest of the trial for someone who pays early, and charges at once afterwards", async () => {
    const early = await signup();
    await post("/billing/checkout", { term: "month" }, early);
    expect(Number(stripe.sessions[0]!.trialEnd)).toBe(Math.floor(store.byName("sam")!.trial! / 1000));
    expire();
    await post("/billing/checkout", { term: "month" }, early);
    expect(stripe.sessions[1]!.trialEnd).toBeNull();
  });

  it("cancels the subscription with the account, and keeps the account if it cannot", async () => {
    const cookie = await signup();
    await buy(cookie);
    const id = customer();
    stripe.down = true;
    expect((await post("/delete-account", { password: "correct horse" }, cookie)).status).toBe(502);
    expect(store.byName("sam")).not.toBeNull();
    stripe.down = false;
    expect((await post("/delete-account", { password: "correct horse" }, cookie)).status).toBe(200);
    expect(stripe.customers.has(id)).toBe(false);
  });

  it("keeps working for everyone while Stripe is down", async () => {
    const cookie = await signup();
    stripe.down = true;
    expect((await plan(cookie)).state).toBe("trial");
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(200);
    expect((await post("/billing/checkout", { term: "month" }, cookie)).status).toBe(502);
  });

  it("tells Stripe to send an event again if it could not be handled", async () => {
    const cookie = await signup();
    await buy(cookie);
    stripe.down = true;
    expect((await event("checkout.session.completed", { customer: customer() })).status).toBe(500);
    stripe.down = false;
    await event("checkout.session.completed", { customer: customer() });
    expect((await plan(cookie)).state).toBe("paid");
  });

  it("is absent, and free, when not set up", async () => {
    store = new Store(":memory:");
    app = createApp({ store, signups: true, proxied: false });
    const cookie = await signup();
    expect(await plan(cookie)).toBeNull();
    expire();
    expect((await post("/sync", { since: 0, docs: [doc()] }, cookie)).status).toBe(200);
    expect((await post("/billing/checkout", { term: "month" }, cookie)).status).toBe(404);
    expect((await app.request("/stripe", { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("refuses to start with half its settings", () => {
    expect(billingConfig({})).toBeNull();
    expect(() => billingConfig({ STRIPE_SECRET_KEY: "sk" })).toThrow(/STRIPE_WEBHOOK_SECRET, LEEWAY_URL, STRIPE_PRICE_MONTH or/);
  });

  it("upgrades a database made before accounts cost anything, with a full trial for everyone in it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "leeway-")), "old.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pass TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, feed TEXT UNIQUE, created INTEGER NOT NULL) STRICT; INSERT INTO users (name, pass, created) VALUES ('old', 'p', 1);");
    old.close();
    const s = new Store(file);
    expect(s.byName("old")).toMatchObject({ trial: null, status: null });
    const b = new Billing(s, config());
    expect(b.standing(s.byName("old")!).state).toBe("trial");
    s.close();
    new Store(file).close();
  });
});
