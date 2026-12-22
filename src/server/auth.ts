import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt) as (p: string, s: Buffer, n: number, o: object) => Promise<Buffer>;
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${(await derive(password.normalize("NFKC"), salt, 32, COST)).toString("base64url")}`;
}

/** Costs the same whether or not the user exists, so names cannot be probed by timing. */
const DECOY = hashPassword(randomBytes(16).toString("hex"));
export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const [salt, hash] = (stored ?? (await DECOY)).split(".") as [string, string];
  const got = await derive(password.normalize("NFKC"), Buffer.from(salt, "base64url"), 32, COST);
  return timingSafeEqual(got, Buffer.from(hash, "base64url")) && stored !== null;
}

export const newToken = () => randomBytes(32).toString("base64url");
/** Only a hash is stored, so a leaked database does not leak live sessions. */
export const digest = (token: string) => createHash("sha256").update(token).digest("base64url");

/** Fixed-window limiter. In memory on purpose: one process serves one database. */
export class Limiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  /** Seconds to wait, or 0 if allowed. */
  take(key: string, now = Date.now()): number {
    if (this.hits.size > 10_000) for (const [k, h] of this.hits) if (h.until <= now) this.hits.delete(k);
    let h = this.hits.get(key);
    if (!h || h.until <= now) this.hits.set(key, (h = { n: 0, until: now + this.windowMs }));
    return ++h.n > this.max ? Math.ceil((h.until - now) / 1000) : 0;
  }
  clear = (key: string) => void this.hits.delete(key);
}
