/**
 * Step 15: webhook delivery for events. Three jobs, all pure functions so they are easy to test:
 *   1. checkCallbackUrl   refuse addresses a server must never call (SSRF)
 *   2. signWebhook        the Standard Webhooks HMAC signature the MCP Events spec asks for
 *   3. postSigned         one signed POST that never follows a redirect
 *
 * SSRF (server-side request forgery) means tricking the server into calling an address inside its
 * own network. A client could register http://169.254.169.254/ or https://localhost/ as its
 * "callback". We refuse such URLs ourselves instead of trusting the platform to block them.
 * One limit stays honest: a name that LOOKS public but resolves to a private address can't be
 * caught without a DNS lookup, which a Worker cannot do. Cloudflare's own network blocks calls to
 * private addresses; this check is the first lock, not the only one.
 */

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

function isPrivateV4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return (
    a === 0 || // "this network"
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, includes the cloud metadata address 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0) || // protocol assignments, documentation
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".private"];

/**
 * A callback URL must be https, on the standard port, with a real public-looking host name.
 * new URL() has already turned odd spellings of an IP (2130706433, 0x7f.1, 127.1) into dotted form,
 * so the checks below see what the network would see.
 */
export function checkCallbackUrl(raw: string): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "That is not a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "The callback URL must start with https://." };
  if (url.username || url.password) return { ok: false, reason: "The callback URL must not contain a user name or password." };
  if (url.port && url.port !== "443") return { ok: false, reason: "The callback URL must use the standard https port (443)." };
  if (url.hash) return { ok: false, reason: "The callback URL must not have a # part." };
  if (raw.length > 500) return { ok: false, reason: "The callback URL is too long (500 characters at most)." };
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || host.includes(":")) return { ok: false, reason: "An IPv6 address can't be a callback. Use a host name." };
  if (/^[\d.]+$/.test(host)) {
    if (isPrivateV4(host)) return { ok: false, reason: "That address is private or local; a callback must be on the public internet." };
    return { ok: false, reason: "Use a host name, not an IP address, for a callback." };
  }
  if (host === "localhost" || !host.includes(".")) return { ok: false, reason: "That host is local; a callback must be on the public internet." };
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: "That host name is for a private network; a callback must be on the public internet." };
  return { ok: true, url };
}

// ---------------------------------------------------------------- signing

/** The secret the client chose: "whsec_" followed by base64 of 24 to 64 random bytes. Returns the bytes, or null. */
export function parseSecret(secret: string): Uint8Array | null {
  if (!secret.startsWith("whsec_")) return null;
  try {
    const bin = atob(secret.slice("whsec_".length));
    if (bin.length < 24 || bin.length > 64) return null;
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Standard Webhooks: base64(HMAC-SHA256(secret, id + "." + timestamp + "." + body)), prefixed "v1,". */
export async function signWebhook(secret: Uint8Array, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export type PostResult = { ok: true; body: string } | { ok: false; reason: "timeout" | "connection_refused" | "http_4xx" | "http_5xx" | "tls_error" | "redirect"; status?: number };

/**
 * One signed POST. A redirect is NOT followed: it would let a callback bounce the server to an
 * address that the URL check never saw. Fails after 5 seconds so one slow receiver cannot hold
 * the queue consumer for long.
 */
export async function postSigned(
  doFetch: Fetcher,
  url: string,
  secret: Uint8Array,
  message: { id: string; subscriptionId: string; body: string },
  timeoutMs = 5000,
): Promise<PostResult> {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signWebhook(secret, message.id, timestamp, message.body);
  try {
    const res = await doFetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "content-type": "application/json",
        "webhook-id": message.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
        "x-mcp-subscription-id": message.subscriptionId,
      },
      body: message.body,
    });
    if (res.status >= 300 && res.status < 400) return { ok: false, reason: "redirect", status: res.status };
    if (res.status >= 400 && res.status < 500) return { ok: false, reason: "http_4xx", status: res.status };
    if (res.status >= 500) return { ok: false, reason: "http_5xx", status: res.status };
    return { ok: true, body: (await res.text().catch(() => "")).slice(0, 2000) };
  } catch (error) {
    return { ok: false, reason: (error as Error).name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
}

/** A random challenge for the verification request. */
export const newChallenge = (): string => crypto.randomUUID().replace(/-/g, "");
