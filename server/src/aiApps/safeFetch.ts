import dns from "node:dns";
import https from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * Downloads a file whose address came from outside. The address must be https and must not lead inside: every IP the name
 * resolves to is checked at the moment of connecting, so a name can't be public when checked and private when used.
 */

export class FetchError extends Error {}

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const)
  inside.addSubnet(net, bits, "ipv4");
// Only 2000::/3 is public IPv6. Inside it: documentation, and the tunnels that carry an IPv4 address.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001:db8::", 32], ["2001::", 23], ["2002::", 16]] as const) inside.addSubnet(net, bits, "ipv6");

export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !inside.check(ip, "ipv4");
  if (kind === 6) return publicV6.check(ip, "ipv6") && !inside.check(ip, "ipv6");
  return false;
}

const lookup: NonNullable<https.RequestOptions["lookup"]> = (host, options, done) => {
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    const addresses = found as unknown as dns.LookupAddress[];
    if (error) return done(error, "", 0);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) return done(new FetchError("That address isn't public."), "", 0);
    if (options.all) return (done as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
    done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

function get(url: URL, maxBytes: number, signal: AbortSignal): Promise<{ redirect: string } | { bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { lookup, signal, headers: { "user-agent": "PageManager/1.0", accept: "*/*" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ redirect: res.headers.location });
      }
      const refuse = (why: string) => {
        res.destroy();
        reject(new FetchError(why));
      };
      if (status !== 200) return refuse(`The file's address answered ${status}.`);
      if (Number(res.headers["content-length"] ?? 0) > maxBytes) return refuse("The file is too large.");
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (part: Buffer) => {
        size += part.length;
        if (size > maxBytes) return refuse("The file is too large.");
        parts.push(part);
      });
      res.on("end", () => resolve({ bytes: Buffer.concat(parts) }));
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

export async function safeFetch(address: string, o: { maxBytes: number; timeoutMs: number; redirects?: number }): Promise<Buffer> {
  const signal = AbortSignal.timeout(o.timeoutMs);
  let next = address;
  for (let left = o.redirects ?? 0; ; left--) {
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw new FetchError("That isn't a web address.");
    }
    // An address written as an IP never reaches lookup(), so it is checked here.
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) throw new FetchError("The file must have a plain https address.");
    if (isIP(host) && !isPublicAddress(host)) throw new FetchError("That address isn't public.");
    let r: Awaited<ReturnType<typeof get>>;
    try {
      r = await get(url, o.maxBytes, signal);
    } catch (e) {
      // Never pass the address on: a temporary download link is a secret of its own.
      throw e instanceof FetchError ? e : new FetchError(signal.aborted ? "The download took too long." : "Couldn't download the file.");
    }
    if ("bytes" in r) return r.bytes;
    if (left <= 0) throw new FetchError("The file's address points somewhere else.");
    next = new URL(r.redirect, url).href;
  }
}
