// Fetches pages and images that a visitor names, without letting the link
// reach anything on a private network.
import dns from "node:dns";
import net from "node:net";
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from "undici";

export class FetchProblem extends Error {
  constructor(
    public code: "bad_url" | "blocked_host" | "site_refused" | "not_found" | "unreachable" | "too_large",
    message: string,
  ) {
    super(message);
  }
}

const privateRanges = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) privateRanges.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32],
  ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) privateRanges.addSubnet(address, prefix, "ipv6");

// Only the local test server sets this.
const allowPrivate = () => process.env.ALLOW_PRIVATE_HOSTS === "1";

export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return privateRanges.check(mapped[1], "ipv4");
  if (/^::ffff:/i.test(address)) return true;
  const family = net.isIP(address);
  if (!family) return true;
  return privateRanges.check(address, family === 6 ? "ipv6" : "ipv4");
}

// The check runs on the address the socket really connects to, so a name that
// changes its answer between check and connect gains nothing.
const agent = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error, "", 0);
        if (!allowPrivate() && addresses.some((entry) => isPrivateAddress(entry.address))) {
          return callback(Object.assign(new Error("private address"), { code: "EPRIVATE" }), "", 0);
        }
        if (options.all) return (callback as any)(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
      });
    },
  },
  headersTimeout: 20_000,
  bodyTimeout: 30_000,
});

export function parseHttpUrl(input: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new FetchProblem("bad_url", "not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchProblem("bad_url", "not http(s)");
  if (url.username || url.password) throw new FetchProblem("bad_url", "credentials in URL");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate()) {
    if (net.isIP(host) ? isPrivateAddress(host) : !host.includes(".") || /\.(local|internal|localhost)$/i.test(host)) {
      throw new FetchProblem("blocked_host", "private host");
    }
  }
  return url;
}

const USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

export async function safeFetch(
  input: string,
  options: { referer?: string; accept: string; json?: boolean },
): Promise<{ response: UndiciResponse; url: string }> {
  let url = parseHttpUrl(input);
  for (let hop = 0; hop < 6; hop++) {
    let response: UndiciResponse;
    try {
      response = await undiciFetch(url, {
        dispatcher: agent,
        redirect: "manual",
        headers: {
          "user-agent": options.json ? "manhwa-reader/1.0" : USER_AGENT,
          accept: options.accept,
          "accept-language": "ko,en;q=0.9,ar;q=0.8",
          ...(options.referer ? { referer: options.referer } : {}),
        },
      });
    } catch (error: any) {
      const code = error?.cause?.code ?? error?.code;
      if (code === "EPRIVATE") throw new FetchProblem("blocked_host", "private host");
      throw new FetchProblem("unreachable", String(code ?? error?.message ?? "network error"));
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new FetchProblem("unreachable", "redirect without a target");
      url = parseHttpUrl(location, url.href);
      continue;
    }
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      throw new FetchProblem("not_found", `HTTP ${response.status}`);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new FetchProblem([401, 403, 429, 503].includes(response.status) ? "site_refused" : "unreachable", `HTTP ${response.status}`);
    }
    return { response, url: url.href };
  }
  throw new FetchProblem("unreachable", "too many redirects");
}

export async function readLimited(response: UndiciResponse, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) throw new FetchProblem("too_large", "response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
  const head = Buffer.from(bytes.subarray(0, 2048)).toString("latin1");
  const charset =
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function sniffImage(bytes: Uint8Array): string | null {
  const ascii = Buffer.from(bytes.subarray(0, 16)).toString("latin1");
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii.startsWith("\x89PNG")) return "image/png";
  if (ascii.startsWith("GIF8")) return "image/gif";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "image/webp";
  if (ascii.slice(4, 8) === "ftyp" && /avif|avis|mif1/.test(ascii.slice(8, 16))) return "image/avif";
  return null;
}
