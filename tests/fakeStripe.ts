/** Just enough of Stripe to sell a subscription to: the calls Leeway makes, and a page to pay on. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Stripe from "stripe";

export const SECRET = "whsec_test";
interface Sub { id: string; customer: string; status: string }
interface Session { id: string; customer: string; status: string; success: string; cancel: string; trialEnd: string | null }

export class FakeStripe {
  subs: Sub[] = [];
  sessions: Session[] = [];
  customers = new Set<string>();
  down = false;
  /** Where to send events. */
  hook = "";
  private n = 0;
  private server: Server;
  base = "";

  constructor() {
    this.server = createServer(async (req, res) => {
      let body = "";
      for await (const b of req) body += b;
      const url = new URL(req.url!, "http://stripe");
      const f = new URLSearchParams(body);
      const json = (x: unknown, status = 200) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(x)));
      const page = (html: string) => (res.writeHead(200, { "content-type": "text/html" }), res.end(`<!doctype html><title>Pretend Stripe</title>${html}`));
      const at = `${req.method} ${url.pathname}`;
      let m: RegExpExecArray | null;
      if (url.pathname.startsWith("/v1/") && this.down) return json({ error: { type: "api_error", message: "down" } }, 400);
      if ((m = /^GET \/v1\/prices\/price_(month|year)$/.exec(at))) return json({ id: `price_${m[1]}`, object: "price", unit_amount: m[1] === "month" ? 500 : 4800, currency: "usd" });
      if (at === "POST /v1/customers") {
        const id = `cus_${++this.n}`;
        this.customers.add(id);
        return json({ id, object: "customer" });
      }
      if ((m = /^DELETE \/v1\/customers\/(\w+)$/.exec(at))) {
        this.customers.delete(m[1]!);
        for (const s of this.subs) if (s.customer === m[1]) s.status = "canceled";
        return json({ id: m[1], object: "customer", deleted: true });
      }
      if (at === "GET /v1/subscriptions") return json({ object: "list", has_more: false, url: "/v1/subscriptions", data: this.subs.filter((s) => s.customer === url.searchParams.get("customer")).map((s) => ({ ...s, object: "subscription" })) });
      if (at === "GET /v1/checkout/sessions")
        return json({ object: "list", has_more: false, url: "/v1/checkout/sessions", data: this.sessions.filter((s) => s.customer === url.searchParams.get("customer") && s.status === url.searchParams.get("status")).map((s) => ({ id: s.id, object: "checkout.session" })) });
      if (at === "POST /v1/checkout/sessions") {
        const s: Session = { id: `cs_${++this.n}`, customer: f.get("customer")!, status: "open", success: f.get("success_url")!, cancel: f.get("cancel_url")!, trialEnd: f.get("subscription_data[trial_end]") };
        this.sessions.push(s);
        return json({ id: s.id, object: "checkout.session", url: `${this.base}/pay/${s.id}` });
      }
      if ((m = /^POST \/v1\/checkout\/sessions\/(\w+)\/expire$/.exec(at))) {
        this.sessions.find((s) => s.id === m![1])!.status = "expired";
        return json({ id: m[1], object: "checkout.session" });
      }
      if (at === "POST /v1/billing_portal/sessions") return json({ id: "bps_1", object: "billing_portal.session", url: `${this.base}/portal/${f.get("customer")}?back=${encodeURIComponent(f.get("return_url")!)}` });

      // What a person sees.
      if ((m = /^GET \/pay\/(\w+)$/.exec(at))) {
        const s = this.sessions.find((x) => x.id === m![1])!;
        return page(s.status === "open" ? `<a href="/paid/${s.id}">Pay</a> <a href="${s.cancel}">Back</a>` : "This page has expired");
      }
      if ((m = /^GET \/paid\/(\w+)$/.exec(at))) {
        const s = this.sessions.find((x) => x.id === m![1])!;
        await this.pay(s.id);
        return void (res.writeHead(303, { location: s.success }), res.end());
      }
      if ((m = /^GET \/portal\/(\w+)$/.exec(at))) return page(`<a href="/cancel/${m[1]}?back=${encodeURIComponent(url.searchParams.get("back")!)}">Cancel plan</a>`);
      if ((m = /^GET \/cancel\/(\w+)$/.exec(at))) {
        await this.set(m[1]!, "canceled");
        return void (res.writeHead(303, { location: url.searchParams.get("back")! }), res.end());
      }
      json({ error: { type: "invalid_request_error", message: `The stand-in does not know ${at}` } }, 404);
    });
  }

  async start(port = 0) {
    await new Promise<void>((ok) => this.server.listen(port, "127.0.0.1", ok));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  stop = () => new Promise((ok) => (this.server.close(ok), this.server.closeAllConnections()));

  async pay(session: string) {
    const s = this.sessions.find((x) => x.id === session)!;
    if (s.status !== "open") throw new Error("expired");
    s.status = "complete";
    this.subs.push({ id: `sub_${++this.n}`, customer: s.customer, status: s.trialEnd ? "trialing" : "active" });
    await this.tell("checkout.session.completed", { id: s.id, object: "checkout.session", customer: s.customer });
  }
  async set(customer: string, status: string) {
    for (const s of this.subs) if (s.customer === customer) s.status = status;
    await this.tell("customer.subscription.updated", { id: "sub", object: "subscription", customer, status });
  }
  /** An event, signed as Stripe signs them. */
  signed(type: string, object: unknown, secret = SECRET) {
    const payload = JSON.stringify({ id: `evt_${++this.n}`, object: "event", type, data: { object } });
    return { payload, signature: new Stripe("sk_test_x").webhooks.generateTestHeaderString({ payload, secret }) };
  }
  private async tell(type: string, object: unknown) {
    if (!this.hook) return;
    const e = this.signed(type, object);
    await fetch(this.hook, { method: "POST", body: e.payload, headers: { "stripe-signature": e.signature } }).catch(() => {});
  }
}
