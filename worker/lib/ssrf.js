// Outbound URL safety (SSRF protection) for integration endpoints.
// Moved unchanged from worker/index.js (Stage 4 review); functions exported for tests.

export const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet"];
// Public DNS services whose names resolve to any address you put in them,
// including rebinding services. Refused outright.
export const WILDCARD_DNS_DOMAINS = [
  "nip.io", "sslip.io", "xip.io", "nip.direct", "localtest.me", "lvh.me", "vcap.me",
  "traefik.me", "local.gd", "localhost.direct", "rbndr.us", "1u.ms",
];
export const DNS_TIMEOUT_MS = 5000;
export const DELIVERY_RESPONSE_MAX_BYTES = 64 * 1024;

// LOCAL_TEST_MODE only takes effect when SUPABASE_URL itself is local, so it
// can never relax these checks against a hosted project.
export function isLocalTestMode(env) {
  if (env.LOCAL_TEST_MODE !== "true") return false;
  try {
    const host = new URL(env.SUPABASE_URL).hostname;
    return host === "127.0.0.1" || host === "localhost";
  } catch {
    return false;
  }
}

export function isLocalTestTarget(parsed, env) {
  return isLocalTestMode(env) && parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
}

// Static checks on the URL itself (no network).
export function checkOutboundUrl(raw, env) {
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error("A valid HTTPS endpoint URL is required."); }
  if (isLocalTestTarget(parsed, env)) return parsed;
  if (parsed.protocol !== "https:") throw new Error("Integration endpoints must use HTTPS.");
  if (parsed.username || parsed.password) throw new Error("Endpoint URLs must not contain a username or password.");
  if (parsed.port && parsed.port !== "443") throw new Error("Endpoint URLs must use the standard HTTPS port.");
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  // The URL parser normalises decimal, octal and hex IPv4 forms to dotted form.
  if (host.startsWith("[") || host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    throw new Error("Endpoint URLs must use a domain name, not an IP address.");
  }
  if (!host.includes(".") || host === "localhost" || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error("Endpoint URLs must use a public domain name.");
  }
  if (WILDCARD_DNS_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))) {
    throw new Error("Endpoint URLs must not use wildcard DNS services.");
  }
  return parsed;
}

// --- IP address classification (IANA special-purpose registries) ---
export function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

export const BLOCKED_IPV4 = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.31.196.0", 24], ["192.52.193.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["192.175.48.0", 24], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

export function isPublicIPv4(ip) {
  const value = ipv4ToInt(ip);
  if (value === null) return false;
  return !BLOCKED_IPV4.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
}

// Returns 8 numbers (16-bit groups) or null.
export function ipv6Groups(ip) {
  let text = String(ip).toLowerCase();
  if (text.includes(".")) {
    // Trailing dotted IPv4 (e.g. ::ffff:1.2.3.4).
    const at = text.lastIndexOf(":");
    const v4 = ipv4ToInt(text.slice(at + 1));
    if (v4 === null) return null;
    text = text.slice(0, at + 1) + (Math.floor(v4 / 65536)).toString(16) + ":" + (v4 % 65536).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

export function isPublicIPv6(ip) {
  const g = ipv6Groups(ip);
  if (!g) return false;
  // Only global unicast 2000::/3 can be public ...
  if ((g[0] & 0xe000) !== 0x2000) return false;
  // ... minus IETF protocol assignments incl. Teredo (2001::/23), documentation
  // (2001:db8::/32, 3fff::/20), 6to4 (2002::/16) and ORCHIDv2 / benchmarking.
  if (g[0] === 0x2001 && g[1] < 0x0200) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  if (g[0] === 0x2002) return false;
  if ((g[0] & 0xfff0) === 0x3ff0) return false;
  return true;
}

// Resolve the host over DNS-over-HTTPS and refuse it unless every A and AAAA
// address is public. Fails closed: lookup errors refuse the URL.
export async function resolvePublicAddresses(host, env) {
  const base = (env.DNS_RESOLVER_URL || "https://cloudflare-dns.com/dns-query").replace(/\/$/, "");
  const addresses = [];
  let answered = false;
  for (const type of ["A", "AAAA"]) {
    let data;
    try {
      const response = await fetch(base + "?name=" + encodeURIComponent(host) + "&type=" + type, {
        headers: { accept: "application/dns-json" },
        redirect: "manual",
        signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error("resolver responded " + response.status);
      data = await response.json();
    } catch (error) {
      throw new Error("DNS lookup for " + host + " failed (" + error.message + "); delivery refused.");
    }
    if (data.Status === 3) continue; // NXDOMAIN
    if (data.Status !== 0) throw new Error("DNS lookup for " + host + " failed (status " + data.Status + "); delivery refused.");
    answered = true;
    for (const answer of data.Answer || []) {
      if (answer.type === 1 || answer.type === 28) addresses.push({ type: answer.type, ip: String(answer.data).trim() });
    }
  }
  if (!answered || addresses.length === 0) throw new Error("The endpoint domain " + host + " does not resolve to any address.");
  const blocked = addresses.find((a) => (a.type === 1 ? !isPublicIPv4(a.ip) : !isPublicIPv6(a.ip)));
  if (blocked) {
    throw new Error("The endpoint domain " + host + " resolves to a private, reserved or loopback address (" + blocked.ip + ").");
  }
  return addresses.map((a) => a.ip);
}

// Full check before storing or contacting an endpoint: URL rules, then DNS.
export async function checkOutboundTarget(raw, env) {
  const parsed = checkOutboundUrl(raw, env);
  if (!isLocalTestTarget(parsed, env)) await resolvePublicAddresses(parsed.hostname.replace(/\.$/, ""), env);
  return parsed;
}

// Read at most `max` bytes of a response body; returns null (and stops
// reading) if it is larger.
export async function readCapped(response, max = DELIVERY_RESPONSE_MAX_BYTES) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(all);
}

// Outbound delivery: no redirects (a redirect could point anywhere) and a timeout.
export async function safeDeliveryFetch(url, options) {
  const response = await fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("Destination redirected (" + response.status + "); redirects are not followed.");
  }
  return response;
}

