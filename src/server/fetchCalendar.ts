/**
 * Fetches a calendar from an address the user typed.
 *
 * That makes this server a tool for reaching whatever it can reach, so: only
 * http(s), only public addresses (checked at the moment of connection, which also
 * defeats DNS answers that change between check and use), every redirect checked
 * again, and hard limits on time and size.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, bits, "ipv4");
// Outside 2000::/3 nothing is public; inside it, these can carry a private IPv4 address.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPublicAddress(mapped[1]!);
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  if (v === 6) return publicV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
  return false;
}

const guardedLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (err, found) => {
    const list = (found as unknown as LookupAddress[] | undefined) ?? [];
    if (err) return done(err, "", 0);
    if (!list.length || !list.every((a) => isPublicAddress(a.address))) return done(new FetchError("That address is not on the public internet."), "", 0);
    if (options.all) (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    else done(null, list[0]!.address, list[0]!.family);
  });
};

export class FetchError extends Error {}
const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT = 15_000;

export interface FetchOptions {
  /** For tests only. */
  allowPrivate?: boolean;
}

export async function fetchCalendar(address: string, opt: FetchOptions = {}): Promise<string> {
  const signal = AbortSignal.timeout(TIMEOUT);
  let url = normalise(address);
  for (let hop = 0; hop < 5; hop++) {
    const r = await once(url, signal, opt);
    if ("body" in r) return r.body;
    url = normalise(new URL(r.location, url).href);
  }
  throw new FetchError("That address redirects too many times.");
}

function normalise(address: string): URL {
  let url: URL;
  try {
    url = new URL(address.trim().replace(/^webcals?:/i, "https:"));
  } catch {
    throw new FetchError("That is not a valid address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new FetchError("Only http and https addresses work.");
  return url;
}

function once(url: URL, signal: AbortSignal, opt: FetchOptions): Promise<{ body: string } | { location: string }> {
  // A literal IP skips the lookup hook, so it has to be checked here.
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (!opt.allowPrivate && isIP(literal) && !isPublicAddress(literal)) throw new FetchError("That address is not on the public internet.");
  return new Promise((resolve, reject) => {
    const fail = (e: Error) =>
      reject(e instanceof FetchError ? e : new FetchError(signal.aborted ? "The calendar took too long to answer." : "Could not reach that address."));
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        signal, agent: false,
        headers: { "user-agent": "Leeway/1.0 (calendar import)", accept: "text/calendar, text/plain;q=0.8, */*;q=0.1", "accept-encoding": "gzip, br, deflate" },
        ...(opt.allowPrivate ? {} : { lookup: guardedLookup }),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          return resolve({ location: res.headers.location });
        }
        if (status !== 200) {
          res.destroy();
          return fail(new FetchError(status === 401 || status === 403 || status === 404 ? "That calendar is private or gone." : `The calendar's server answered ${status}.`));
        }
        const enc = res.headers["content-encoding"];
        const unzip = enc === "gzip" ? createGunzip() : enc === "br" ? createBrotliDecompress() : enc === "deflate" ? createInflate() : null;
        const body = unzip ? res.pipe(unzip) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        // Counted after decompression, so a small file cannot unpack into a huge one.
        body.on("data", (c: Buffer) => {
          if ((size += c.length) > MAX_BYTES) {
            res.destroy();
            body.destroy();
            return fail(new FetchError("That calendar is too large."));
          }
          chunks.push(c);
        });
        body.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8") }));
        body.on("error", fail);
        res.on("error", fail);
      },
    );
    req.on("error", fail);
    req.end();
  });
}
