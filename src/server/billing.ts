/**
 * Subscriptions through Stripe. Without its settings none of this exists and every
 * account is free, which is what someone hosting Leeway for themselves wants.
 */
import Stripe from "stripe";
import type { Store, User } from "./db.ts";

export type Term = "month" | "year";
export interface Offer {
  trialDays: number;
  prices: { term: Term; amount: number; currency: string }[];
}
/** What an account may do, as the client is told. Null where nothing is for sale. */
export interface Standing {
  state: "trial" | "paid" | "failing" | "ended";
  trialEnds: number;
}

export interface BillingConfig {
  key: string;
  webhookSecret: string;
  prices: Partial<Record<Term, string>>;
  /** Where people reach this server. Never taken from a request, which could lie about it. */
  url: string;
  trialDays: number;
  /** Another address for Stripe's API, for tests. */
  apiBase?: string;
}

const DAY = 86_400_000;
const RELEVANT = new Set(["checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed"]);
/** Best first. While Stripe retries a failed card, service goes on. */
const RANK = ["active", "trialing", "past_due"];

export class Billing {
  private readonly stripe: Stripe;
  private offered: { at: number; offer: Offer } | null = null;

  constructor(private readonly store: Store, private readonly cfg: BillingConfig) {
    const base = cfg.apiBase ? new URL(cfg.apiBase) : null;
    this.stripe = new Stripe(cfg.key, {
      timeout: 15_000, maxNetworkRetries: 2,
      ...(base ? { host: base.hostname, port: base.port, protocol: base.protocol === "http:" ? "http" : "https" } : {}),
    });
    // Accounts from before anything was for sale get a full trial too.
    store.startTrials(Date.now() + cfg.trialDays * DAY);
  }

  trialEnd = () => Date.now() + this.cfg.trialDays * DAY;

  standing(u: User): Standing {
    const trialEnds = u.trial ?? 0;
    if (u.status === "active" || u.status === "trialing") return { state: "paid", trialEnds };
    if (u.status === "past_due") return { state: "failing", trialEnds };
    return { state: trialEnds > Date.now() ? "trial" : "ended", trialEnds };
  }

  /** Amounts come from Stripe, so the price shown is always the price charged. */
  async offer(): Promise<Offer> {
    if (this.offered && Date.now() - this.offered.at < 10 * 60_000) return this.offered.offer;
    const prices: Offer["prices"] = [];
    try {
      for (const term of ["month", "year"] as const) {
        const id = this.cfg.prices[term];
        if (!id) continue;
        const p = await this.stripe.prices.retrieve(id);
        if (p.unit_amount != null) prices.push({ term, amount: p.unit_amount, currency: p.currency });
      }
    } catch (e) {
      console.error("Could not read prices from Stripe:", (e as Error).message);
      return this.offered?.offer ?? { trialDays: this.cfg.trialDays, prices: [] };
    }
    const offer = { trialDays: this.cfg.trialDays, prices };
    this.offered = { at: Date.now(), offer };
    return offer;
  }

  /** The address of a Stripe page where this person can pay, or manage what they already pay. */
  async checkout(u: User, term: Term): Promise<string | null> {
    const price = this.cfg.prices[term];
    if (!price) return null;
    // The account learns its customer before any money moves, so no payment can arrive unmatched.
    let customer = u.customer;
    if (!customer) {
      const c = await this.stripe.customers.create({ metadata: { leeway_user: String(u.id), name: u.name } }, { idempotencyKey: `leeway-customer-${u.id}-${u.created}` });
      customer = c.id;
      this.store.setCustomer(u.id, customer);
    }
    // A second tab, or a webhook still on its way: never sell the same person two subscriptions.
    if (RANK.includes((await this.refresh(customer)) ?? "")) return this.portal(customer);
    // Nor through two payment pages left open side by side: only the newest stays valid.
    const open = await this.stripe.checkout.sessions.list({ customer, status: "open", limit: 100 });
    for (const s of open.data) await this.stripe.checkout.sessions.expire(s.id);
    const left = u.trial ? Math.floor((u.trial - Date.now()) / 1000) : 0;
    const s = await this.stripe.checkout.sessions.create({
      mode: "subscription", customer, client_reference_id: String(u.id), allow_promotion_codes: true,
      line_items: [{ price, quantity: 1 }],
      // Paying early must not cost the rest of the trial. Stripe needs it to end at least two days ahead.
      ...(left > 2 * 86_400 + 600 ? { subscription_data: { trial_end: Math.floor(u.trial! / 1000) } } : {}),
      success_url: `${this.cfg.url}/?billing=done`, cancel_url: `${this.cfg.url}/?billing=back`,
    });
    return s.url;
  }

  async portal(customer: string): Promise<string> {
    return (await this.stripe.billingPortal.sessions.create({ customer, return_url: `${this.cfg.url}/?billing=done` })).url;
  }

  /**
   * Ask Stripe how things stand and store the answer. Events may come late, twice or out of
   * order; since each one only prompts this question, none of that matters.
   */
  async refresh(customer: string): Promise<string | null> {
    const subs = await this.stripe.subscriptions.list({ customer, status: "all", limit: 100 });
    const rank = (s: string) => (RANK.indexOf(s) + 1 || 99);
    const status = subs.data.map((s) => s.status as string).sort((a, b) => rank(a) - rank(b))[0] ?? null;
    this.store.setStatus(customer, status);
    return status;
  }

  /** False if the message is not really from Stripe. */
  async receive(body: string, signature: string): Promise<boolean> {
    let event: Stripe.Event;
    try {
      event = await this.stripe.webhooks.constructEventAsync(body, signature, this.cfg.webhookSecret);
    } catch {
      return false;
    }
    if (!RELEVANT.has(event.type)) return true;
    const customer = (event.data.object as { customer?: string | { id: string } | null }).customer;
    const id = typeof customer === "string" ? customer : customer?.id;
    if (id && this.store.byCustomer(id)) await this.refresh(id);
    return true;
  }

  /** Deleting a customer also ends their subscriptions at once. */
  async forget(customer: string) {
    await this.stripe.customers.del(customer);
  }
}

/** Settings from the environment: all of them, or none. Half a set is a mistake worth stopping for. */
export function billingConfig(env: NodeJS.ProcessEnv): BillingConfig | null {
  const need = { STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET, LEEWAY_URL: env.LEEWAY_URL };
  const prices = { ...(env.STRIPE_PRICE_MONTH ? { month: env.STRIPE_PRICE_MONTH } : {}), ...(env.STRIPE_PRICE_YEAR ? { year: env.STRIPE_PRICE_YEAR } : {}) };
  if (!env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET && !Object.keys(prices).length) return null;
  const missing = Object.entries(need).filter(([, v]) => !v).map(([k]) => k);
  if (!Object.keys(prices).length) missing.push("STRIPE_PRICE_MONTH or STRIPE_PRICE_YEAR");
  if (missing.length) throw new Error(`To charge for accounts, also set ${missing.join(", ")}.`);
  const trialDays = Number(env.LEEWAY_TRIAL_DAYS ?? 14);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) throw new Error("LEEWAY_TRIAL_DAYS must be a whole number of days.");
  return {
    key: need.STRIPE_SECRET_KEY!, webhookSecret: need.STRIPE_WEBHOOK_SECRET!, url: new URL(need.LEEWAY_URL!).origin, prices, trialDays,
    ...(env.STRIPE_API_BASE ? { apiBase: env.STRIPE_API_BASE } : {}),
  };
}
