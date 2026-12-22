import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { secureHeaders } from "hono/secure-headers";
import { Clock, LIMITS, isDoc, type Patch } from "../core/doc.ts";
import { exportIcs, importIcs, importRange } from "../core/ics.ts";
import { planWorld, readWorld } from "../core/model.ts";
import { isZone, utcToWall } from "../core/time.ts";
import { Limiter, checkPassword, digest, hashPassword, newToken } from "./auth.ts";
import type { Billing } from "./billing.ts";
import { QuotaError, type Store, type User } from "./db.ts";
import { FetchError, fetchCalendar, type FetchOptions } from "./fetchCalendar.ts";

export interface Config {
  store: Store;
  signups: boolean;
  /** Trust X-Forwarded-* from a reverse proxy. */
  proxied: boolean;
  fetchOptions?: FetchOptions;
  /** Left out, every account is free. */
  billing?: Billing | null;
}

type Env = { Variables: { user: User; token: string }; Bindings: { incoming?: { socket: { remoteAddress?: string } } } };
const COOKIE = "leeway";
const MONTH = 30 * 86_400_000;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N}._@+-]{1,63}$/u;

export function createApp(cfg: Config) {
  const { store, billing } = cfg;
  const app = new Hono<Env>();
  const perName = new Limiter(10, 15 * 60_000);
  const perIp = new Limiter(60, 15 * 60_000);
  const feeds = new Limiter(60, 10 * 60_000);
  const imports = new Limiter(30, 10 * 60_000);
  const money = new Limiter(20, 10 * 60_000);
  /** What the server does for someone costs money to run; what their own device does stays free. */
  const lapsed = (u: User) => billing?.standing(u).state === "ended";
  const PAY = "Your free trial has ended. Subscribe to use this again.";
  /** Open live-update streams, by user. */
  const live = new Map<number, Set<(seq: number, from: string) => void>>();
  const clock = new Clock("srv" + newToken().toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8));

  const https = (c: Context) => new URL(c.req.url).protocol === "https:" || (cfg.proxied && c.req.header("x-forwarded-proto") === "https");
  const ip = (c: Context<Env>) =>
    (cfg.proxied && c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim()) || c.env?.incoming?.socket.remoteAddress || "local";
  const bad = (c: Context, message: string, status: 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 502 | 507 = 400) => c.json({ error: message }, status);

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"], fontSrc: ["'self'", "data:"],
        objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"],
      },
      xFrameOptions: "DENY", referrerPolicy: "no-referrer", strictTransportSecurity: false,
    }),
  );
  app.onError((e, c) => {
    if (e instanceof SyntaxError) return bad(c, "That request was not valid.");
    console.error(e);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  app.get("/healthz", (c) => c.text("ok"));

  /** The plan as a calendar feed. The secret in the address is the only key, and it can be replaced. */
  app.get("/feed/:file", (c) => {
    const key = /^([\w-]{43})\.ics$/.exec(c.req.param("file"))?.[1];
    const user = key && store.byFeed(key);
    if (!user) return c.text("Not found", 404);
    if (lapsed(user)) return c.text("This feed is paused until its owner subscribes.", 402);
    if (feeds.take(String(user.id))) return c.text("Slow down", 429);
    const w = readWorld(store.all(user.id));
    const text = exportIcs(w, planWorld(w, utcToWall(Date.now(), w.settings.tz)), { stamp: Date.now(), events: true });
    return c.body(text, 200, { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, max-age=300" });
  });

  /** Stripe signs what it sends, so this needs no cookie and trusts no one else. */
  app.post("/stripe", bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
    if (!billing) return c.text("Not found", 404);
    return (await billing.receive(await c.req.text(), c.req.header("stripe-signature") ?? "")) ? c.text("ok") : c.text("Bad signature", 400);
  });

  const api = new Hono<Env>();

  api.use(async (c, next) => {
    c.header("cache-control", "no-store");
    // Browsers cannot add this header across origins without asking first, which is never granted.
    if (c.req.method !== "GET" && c.req.header("x-leeway") !== "1") return bad(c, "Missing request header.", 403);
    await next();
  });
  api.use(bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => bad(c, "That is too much at once.", 413) }));

  const enter = (c: Context<Env>, user: User) => {
    const token = newToken();
    store.login(digest(token), user.id, Date.now() + MONTH);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: https(c), path: "/", maxAge: MONTH / 1000 });
    return c.json(account(user));
  };
  const account = (u: User) => ({ name: u.name, feed: u.feed ? `/feed/${u.feed}.ics` : null, plan: billing?.standing(u) ?? null });
  const credentials = async (c: Context<Env>) => {
    const b = (await c.req.json()) as { name?: unknown; password?: unknown };
    return typeof b?.name === "string" && typeof b.password === "string" && b.password.length <= 200
      ? { name: b.name.trim(), password: b.password } : null;
  };

  api.get("/server", async (c) => {
    const token = getCookie(c, COOKIE);
    const user = token ? store.byLogin(digest(token)) : null;
    return c.json({ app: "leeway", signups: cfg.signups, account: user && account(user), offer: (await billing?.offer()) ?? null });
  });

  api.post("/signup", async (c) => {
    if (!cfg.signups) return bad(c, "This server is not taking new accounts.", 403);
    if (perIp.take(ip(c))) return bad(c, "Too many tries. Wait a few minutes.", 429);
    const b = await credentials(c);
    if (!b || !NAME.test(b.name)) return bad(c, "Use 2 to 64 letters, numbers or . _ - @ + for the name.");
    if (b.password.length < 8) return bad(c, "Use at least 8 characters for the password.");
    const user = store.addUser(b.name, await hashPassword(b.password), billing?.trialEnd() ?? null);
    return user ? enter(c, user) : bad(c, "That name is taken.", 409);
  });

  api.post("/login", async (c) => {
    const b = await credentials(c);
    if (!b) return bad(c, "Enter a name and password.");
    const key = b.name.toLowerCase();
    if (perIp.take(ip(c)) || perName.take(key)) return bad(c, "Too many tries. Wait a few minutes.", 429);
    const user = store.byName(b.name);
    if (!(await checkPassword(b.password, user?.pass ?? null)) || !user) return bad(c, "That name and password do not match.", 401);
    perName.clear(key);
    return enter(c, user);
  });

  api.use(async (c, next) => {
    const token = getCookie(c, COOKIE);
    const user = token ? store.byLogin(digest(token)) : null;
    if (!user) return bad(c, "Sign in first.", 401);
    c.set("user", user);
    c.set("token", digest(token!));
    await next();
  });

  api.post("/logout", (c) => {
    store.logout(c.get("token"));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({});
  });

  api.post("/password", async (c) => {
    const b = (await c.req.json()) as { old?: unknown; password?: unknown };
    const user = c.get("user");
    if (perName.take(user.name.toLowerCase())) return bad(c, "Too many tries. Wait a few minutes.", 429);
    if (typeof b.old !== "string" || typeof b.password !== "string" || b.password.length > 200) return bad(c, "Enter both passwords.");
    if (b.password.length < 8) return bad(c, "Use at least 8 characters for the password.");
    if (!(await checkPassword(b.old, user.pass))) return bad(c, "The current password is not right.", 403);
    store.setPass(user.id, await hashPassword(b.password));
    store.logoutOthers(user.id, c.get("token"));
    return c.json({});
  });

  api.post("/delete-account", async (c) => {
    const b = (await c.req.json()) as { password?: unknown };
    const user = c.get("user");
    if (perName.take(user.name.toLowerCase())) return bad(c, "Too many tries. Wait a few minutes.", 429);
    if (typeof b.password !== "string" || b.password.length > 200 || !(await checkPassword(b.password, user.pass)))
      return bad(c, "That password is not right.", 403);
    if (billing && user.customer) {
      try {
        await billing.forget(user.customer);
      } catch (e) {
        // Deleting the account but going on charging for it would be the worst outcome of all.
        console.error(e);
        return bad(c, "Your subscription could not be cancelled just now, so nothing was deleted. Try again soon.", 502);
      }
    }
    store.dropUser(user.id);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({});
  });

  api.post("/feed", async (c) => {
    const on = ((await c.req.json()) as { on?: unknown }).on === true;
    if (on && lapsed(c.get("user"))) return bad(c, PAY, 402);
    const feed = on ? newToken() : null;
    store.setFeed(c.get("user").id, feed);
    return c.json({ feed: feed && `/feed/${feed}.ics` });
  });

  api.post("/sync", async (c) => {
    const b = (await c.req.json()) as { since?: unknown; docs?: unknown; device?: unknown };
    const since = Number.isSafeInteger(b.since) && (b.since as number) >= 0 ? (b.since as number) : 0;
    const docs = Array.isArray(b.docs) ? b.docs : [];
    if (docs.length > LIMITS.batch || !docs.every(isDoc)) return bad(c, "Those changes were not valid.");
    if (docs.some((d) => JSON.stringify(d).length > LIMITS.bytes)) return bad(c, "One of those records is too large.", 413);
    // Reading stays open for good: nobody has to pay to get their own data back.
    if (docs.length && lapsed(c.get("user"))) return bad(c, PAY, 402);
    const user = c.get("user").id;
    try {
      const seq = store.push(user, docs as Patch[]);
      if (seq != null) announce(user, seq, typeof b.device === "string" ? b.device : "");
    } catch (e) {
      if (e instanceof QuotaError) return bad(c, "This account is full.", 507);
      throw e;
    }
    return c.json(store.since(user, since));
  });

  api.get("/live", (c) => {
    const user = c.get("user").id;
    const token = c.get("token");
    store.extend(token, Date.now() + MONTH);
    c.header("x-accel-buffering", "no");
    return streamSSE(c, async (s) => {
      const send = (seq: number, from: string) => void s.writeSSE({ event: "change", data: JSON.stringify({ seq, from }) }).catch(() => {});
      const mine = live.get(user) ?? new Set();
      live.set(user, mine.add(send));
      s.onAbort(() => {
        mine.delete(send);
        if (!mine.size && live.get(user) === mine) live.delete(user);
      });
      await s.writeSSE({ event: "change", data: JSON.stringify({ seq: store.seq(user), from: "" }) });
      while (!s.aborted) {
        await s.sleep(25_000);
        // A signed-out or deleted account must not keep listening.
        if (!store.byLogin(token)) break;
        await s.writeSSE({ event: "ping", data: "" });
      }
    });
  });

  function announce(user: number, seq: number, from: string) {
    for (const send of live.get(user) ?? []) send(seq, from);
  }

  /** Read a calendar by address, and store the result as a document like any other. */
  api.post("/calendar", async (c) => {
    const b = (await c.req.json()) as { id?: unknown; url?: unknown; tz?: unknown; name?: unknown };
    const user = c.get("user").id;
    if (lapsed(c.get("user"))) return bad(c, PAY, 402);
    const wait = imports.take(String(user));
    if (wait) return bad(c, "Too many imports. Try again in a few minutes.", 429);
    if (typeof b.id !== "string" || !/^cal:[a-z0-9]{4,40}$/.test(b.id) || typeof b.url !== "string" || b.url.length > 2000)
      return bad(c, "Enter the address of a calendar.");
    const tz = typeof b.tz === "string" && isZone(b.tz) ? b.tz : "UTC";
    const save = (f: Patch["f"]) => {
      const stamp: Record<string, string> = {};
      for (const k of Object.keys(f)) stamp[k] = clock.next();
      const seq = store.push(user, [{ id: b.id as string, kind: "calendar", f, c: stamp }]);
      if (seq != null) announce(user, seq, "");
    };
    const known = store.all(user).some((d) => d.id === b.id && d.f.gone !== true);
    try {
      const text = await fetchCalendar(b.url, cfg.fetchOptions);
      const got = importIcs(text, { tz, ...importRange(utcToWall(Date.now(), tz)) });
      const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 80) : (got.name ?? new URL(b.url.replace(/^webcals?:/i, "https:")).hostname);
      save({ ...(known ? {} : { name, busy: true }), url: b.url, events: got.events, fetchedAt: Date.now(), error: null });
      return c.json({ count: got.events.length, truncated: got.truncated });
    } catch (e) {
      const message = e instanceof FetchError || e instanceof Error ? e.message : "Could not read that calendar.";
      if (known) save({ error: message, fetchedAt: Date.now() });
      return bad(c, message, 502);
    }
  });

  const pay = (act: (u: User, c: Context<Env>, b: Billing) => Promise<Response>) => async (c: Context<Env>) => {
    if (!billing) return bad(c, "Nothing is for sale here.", 404);
    if (money.take(String(c.get("user").id))) return bad(c, "Too many tries. Wait a few minutes.", 429);
    try {
      return await act(c.get("user"), c, billing);
    } catch (e) {
      console.error(e);
      return bad(c, "The payment service did not answer. Nothing was charged. Try again soon.", 502);
    }
  };
  api.post("/billing/checkout", pay(async (u, c, b) => {
    const term = ((await c.req.json()) as { term?: unknown }).term;
    const url = term === "month" || term === "year" ? await b.checkout(u, term) : null;
    return url ? c.json({ url }) : bad(c, "Choose a plan.");
  }));
  api.post("/billing/manage", pay(async (u, c, b) => (u.customer ? c.json({ url: await b.portal(u.customer) }) : bad(c, "There is no subscription yet."))));
  /** Called on the way back from Stripe, so nobody who has just paid waits for a webhook. */
  api.post("/billing/refresh", pay(async (u, c, b) => {
    if (u.customer) await b.refresh(u.customer);
    return c.json(account(store.byName(u.name) ?? u));
  }));

  api.all("*", (c) => bad(c, "Not found.", 404));
  // Mounted last: Hono copies the routes that exist at this point.
  app.route("/api", api);
  return app;
}
