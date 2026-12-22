# How Leeway works

```
src/core     pure functions: time, language, planning, merging. No I/O, no clock, no DOM
src/web      React client. Owns the data (IndexedDB); syncs when it can
src/server   Hono on node:sqlite. Accounts, merging, calendar fetching, live updates
```

`core` is shared: the server uses the same planner for calendar feeds and the same merge for sync as the client does.

## The plan is derived, never stored

The stored facts are tasks, events, settings, and *sessions* (time that was planned or worked). The plan is a pure function of those facts and the current minute:

```
plan(jobs, free time, now) -> blocks, lateness, leeway
```

Nothing has to keep a plan up to date, so nothing can leave it stale. Two devices holding the same facts show the same plan. Previewing a task while you type is just calling the function with one more job, and so is testing a way out of trouble.

## The planner

Work can be split across blocks, so with one person and known free time, **earliest deadline first** is optimal: if any schedule meets every deadline, that one does. This gives an exact yes-or-no test that is cheap to run. Everything else leans on it.

1. **Is it possible?** Simulate earliest-deadline-first. If the daily cap makes it fail, raise the cap by the least that works, and say so. If it still fails, drop the least important job that causes the failure, repeat, then put back whatever fits after all.
2. **Make it pleasant.** Walk forward in time, choosing each block by priority, deep-work hours, and not switching too often. Before committing to a choice, run the test on what remains. A choice that would make something late is never taken. So preference shapes the plan, but cannot cost you a deadline.
3. **Leeway.** The latest moment work could start again with the test still passing, found by binary search, then counted in working minutes. When over-committed, the largest amount by which work due by some deadline exceeds the time before it.

The property tests compare this with an independent max-flow solver on thousands of random weeks: no overlaps, no work outside hours, all work placed when it can be, a deadline missed only when no schedule could meet it, and leeway exact to the grid (losing that much is safe, one step more is not).

`npm run bench` measures a full replan. On the machine it was written on: about 4 ms for 40 tasks, 25 ms for 100 and 80 ms for 200.

## Time

All times are integers: minutes since 1970 *as read off a wall clock*, with no zone. "9 am" means 9 am wherever you are, which is what people mean by it. Zones exist only at the edges: reading the clock, importing and exporting calendars. It also means the hour that daylight saving skips or repeats never reaches the planner.

A deadline of "Friday" is stored as the midnight that ends Friday.

## Sync

Each record is a map of fields, and each field carries a hybrid logical clock. Merging takes, per field, the value with the later clock. That is commutative, associative and idempotent (property-tested), so devices can exchange records in any order, any number of times, and agree.

- Changing the title on one device and the estimate on another keeps both.
- Two people editing the *same field* offline: the later edit wins. For one person's planner that is the right trade against the weight of a full CRDT.
- Undo is a new edit that restores old values, so it syncs like any other.
- Deleting sets a `gone` field, so a deletion can be undone, and can lose to nothing but a later edit of that field.

The server numbers every change per user. A client sends what it changed and the last number it saw, and gets what is newer. Server-sent events only say "something changed"; the data always comes the same way, so a lost event costs nothing.

The page hosted on claude.ai swaps the server for the page's own per-person database behind the same interface (`CloudSync`).

## What counts as done

When a planned block's time comes it becomes a session. If it passes and nobody says how it went, Leeway *presumes it happened* and asks. The alternative, assuming nothing was done, plans the same work again every hour while you are busy doing it. The sign says so whenever it rests on such a guess, and after 36 hours without an answer the presumption lapses and the work comes back.

## Subscriptions

`src/server/billing.ts` is the only file that knows about Stripe, and without its settings it is never created.

- **Stripe holds the truth; the database holds its last answer.** An event is never believed for what it says. It only prompts the server to ask Stripe how that customer stands now, so events that come late, twice or out of order do no harm. Coming back from the payment page asks the same question, so nobody waits for a webhook.
- **Nobody can be charged twice.** The customer is created before payment and with an idempotency key. Opening a payment page closes any older one, and someone who already subscribes is sent to manage that instead.
- **What is refused is only new work for the server.** A lapsed account can still download everything. Its device goes on planning, keeps changes it could not send, and will not discard them on sign-out.
- **Deleting an account cancels the subscription first.** If Stripe cannot be reached, nothing is deleted.
- **If Stripe is down,** everyone carries on with the last known answer. Only buying stops.

The tests run against a small stand-in for Stripe (`tests/fakeStripe.ts`), not Stripe itself.

## Security

- Passwords: scrypt with a salt for each. Session tokens: random, stored only as hashes. Sign-in is rate limited, and takes the same time whether or not the name exists.
- Every request that changes something needs a custom header, which another site cannot send without permission, on top of `SameSite` cookies.
- Subscribed calendars are fetched by the server, which is a classic way to reach an internal network. Every address is resolved and checked before connecting, the connection is made to the checked address, and each redirect goes through the same checks.
- A strict content security policy: no inline scripts, nothing from other origins.
- Card details never touch this server. Events from Stripe are checked against its signature.
- Everything a client sends is checked for shape and size before it is merged.
