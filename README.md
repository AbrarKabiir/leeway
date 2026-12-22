# Leeway

**A planner that tells you how much time you can afford to lose.**

To-do apps tell you what there is to do. Calendars tell you what is fixed. Neither answers the question you actually have at 4 pm on a Tuesday: *can I stop now, or will something be late?*

Leeway does. Type your work in plain words. It places everything around your events, keeps it placed as the day goes wrong, and shows one number, like the clearance sign over a road: the working time you can lose before a deadline slips. The number is computed exactly, not estimated from a score.

![Leeway showing a week, with a sign that reads 11h 10m](docs/screenshot.png)

## What it does

- **Reads what you type.** `OS lab 4h by fri 5pm #cs !high`, `Lunch with Sam tomorrow 12:30`, `Run 30m every morning`. Each part it understood is highlighted, and you see where the work would go, and what it would push out, before you press Enter.
- **Replans by itself.** Drag a block, miss one, add a meeting: the rest moves around it. Every block can say why it is where it is.
- **Gets you out of trouble.** When something cannot be done in time the sign turns red and offers ways out. Each one has already been tried on your real plan and shown to work.
- **Lets you rest.** "Take time off" tries this afternoon, or all of tomorrow, and tells you what it would cost.
- **Learns your pace.** If your #cs work takes 25% longer than you guess, it sets aside 25% more.
- **Works offline, on every device.** Your data lives in the browser. An account on a server adds live sync, a calendar feed, and calendar subscriptions.

Also: habits, a focus timer, .ics import, undo for everything, keyboard control (`?` lists the keys), light and dark, phone layout, backup and restore.

## Run it

Node 22.13 or later. There is nothing else to install: the database is SQLite, built into Node.

```bash
npm install
```

```bash
npm start
```

Then open <http://127.0.0.1:4321>. For development with live reload, run `npm run dev` and open the address Vite prints.

### On a server

```bash
docker build -t leeway . && docker run -d -p 4321:4321 -v leeway:/data leeway
```

Put it behind a proxy that provides HTTPS (Caddy, nginx) and set `LEEWAY_PROXY=on`, so that sign-in cookies are marked secure. Offline use needs HTTPS too, because browsers require it anywhere but localhost.

| Variable | Default | |
|---|---|---|
| `PORT`, `HOST` | `4321`, `127.0.0.1` | Where to listen |
| `LEEWAY_DB` | `data/leeway.db` | The database file. Back up this one file |
| `LEEWAY_SIGNUPS` | on | `off` once everyone who should have an account does |
| `LEEWAY_PROXY` | off | `on` behind an HTTPS proxy you control |

Someone forgot their password? This prints a new one:

```bash
node dist/server/index.js reset-password <name>
```

### Charging for it

Leeway can sell subscriptions through [Stripe](https://stripe.com). Until you set this up, every account is free and nothing about money appears anywhere.

- **Free for good:** the whole planner, on one device.
- **Paid, after a trial with no card:** what the server does. Sync, calendar subscriptions, the feed.
- When a trial or subscription ends, sync pauses. The planner keeps working on the device, and what the server holds can still be read.

In Stripe, starting in test mode:

1. Make one product with a monthly price, a yearly price, or both.
2. Turn on the customer portal, and allow cancelling in it.
3. Add a webhook to `https://your-address/stripe` for `checkout.session.completed` and `customer.subscription.created`, `.updated`, `.deleted`, `.paused` and `.resumed`.

Then start the server with:

| Variable | |
|---|---|
| `LEEWAY_URL` | Where people reach the server, such as `https://leeway.example` |
| `STRIPE_SECRET_KEY` | From Stripe's API keys page |
| `STRIPE_WEBHOOK_SECRET` | Shown when you add the webhook |
| `STRIPE_PRICE_MONTH`, `STRIPE_PRICE_YEAR` | The ids of the prices, `price_...` |
| `LEEWAY_TRIAL_DAYS` | 14 unless you say otherwise |

Prices are read from Stripe, so the amount shown is the amount charged. To change one, make a new price and set its id. Turning this on gives accounts that already exist a full trial from that moment.

Buy a subscription with a [test card](https://docs.stripe.com/testing) before switching to live keys. Before you take real money you also need terms, a privacy policy, and an answer on sales tax: Leeway does not handle any of those.

### As one file

`npm run build:single` writes `dist-single/index.html`: the whole app in a single page, with no server.

## Check it

```bash
npm run check
```

That type-checks, runs the unit and property tests, then drives a real browser against the real server. Outside CI you may need `npx playwright install chromium` once.

How it works, and why, is in [docs/architecture.md](docs/architecture.md).

## Limits worth knowing

- One person per account. There are no shared plans.
- The planner looks four weeks ahead, or further if a deadline is further.
- All times are the local time of the device you are on. Travel, and 9 am stays 9 am.
- The server can read what it stores. Run it yourself, or trust whoever does.
- There is no password reset by email. The server sends no email at all, so whoever runs it resets passwords.
- Accounts need no email address, so nothing stops someone starting a second trial under another name.
