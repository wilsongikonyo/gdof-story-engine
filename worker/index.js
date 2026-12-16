
const CATEGORIES = [
  { slug: "food-security-family-support", name: "Food Security & Family Support" },
  { slug: "education-bursaries", name: "Education & Bursaries" },
  { slug: "youth-entrepreneurship", name: "Youth Entrepreneurship" },
  { slug: "employment-livelihoods", name: "Employment & Livelihoods" },
  { slug: "community-development", name: "Community Development" },
  { slug: "emergency-relief", name: "Emergency Relief" },
  { slug: "animal-rescue-welfare", name: "Animal Rescue & Welfare" },
];

const MANUAL_STORY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    category_slug: { type: "string", enum: CATEGORIES.map((item) => item.slug) },
    title: { type: "string" },
    summary: { type: "string" },
    full_story: { type: "string" },
    verification_notes: { type: "string" },
  },
  required: ["category_slug", "title", "summary", "full_story", "verification_notes"],
};

const RESEARCH_STORY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    category_slug: { type: "string", enum: CATEGORIES.map((item) => item.slug) },
    title: { type: "string" },
    summary: { type: "string" },
    full_story: { type: "string" },
    source_notes: { type: "string" },
  },
  required: ["category_slug", "title", "summary", "full_story", "source_notes"],
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

const EDITOR_MEDIA_ROUTES = ["/api/v1/media/upload", "/api/v1/media/suggest", "/api/v1/media/preview-url"];

// Public routes may be called from any website (CORS_ORIGIN, default "*").
// Admin and editor routes only send CORS headers for origins in ALLOWED_ORIGIN;
// without it they work only from the same origin.
function isPublicRoute(pathname) {
  return pathname === "/api/v1/health"
    || pathname === "/api/v1/stories"
    || (pathname.startsWith("/api/v1/media/") && !EDITOR_MEDIA_ROUTES.includes(pathname));
}

function originList(value) {
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const pathname = new URL(request.url).pathname;
  const common = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
  if (isPublicRoute(pathname)) {
    const allowed = originList(env.CORS_ORIGIN || "*");
    const allowOrigin = allowed.includes("*") ? "*" : (allowed.includes(origin) ? origin : allowed[0] || "null");
    return {
      ...common,
      "access-control-allow-origin": allowOrigin,
      "access-control-allow-headers": "content-type, x-api-key",
    };
  }
  if (origin && originList(env.ALLOWED_ORIGIN).includes(origin)) {
    return {
      ...common,
      "access-control-allow-origin": origin,
      "access-control-allow-headers": "content-type, x-admin-secret, authorization",
    };
  }
  return { vary: "Origin" };
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

function requiredEnv(env, names) {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new Error("Missing Worker secrets/configuration: " + missing.join(", "));
}

// Constant-time comparison: both values are hashed first, so neither the
// content nor the length of the secret affects timing.
async function safeEqual(a, b) {
  const left = await sha256(String(a || ""));
  const right = await sha256(String(b || ""));
  let result = 0;
  for (let i = 0; i < left.length; i++) result |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return result === 0 && String(b || "").length > 0;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomApiKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "gdof_live_" + [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function supabaseHeaders(env, extra = {}) {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
    "content-type": "application/json",
    ...extra,
  };
}

async function supabaseRequest(env, path, options = {}) {
  requiredEnv(env, ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  const response = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/" + path, {
    ...options,
    headers: supabaseHeaders(env, options.headers || {}),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = data && (data.message || data.error || data.hint) ? (data.message || data.error || data.hint) : response.statusText;
    throw new Error("Supabase error (" + response.status + "): " + message);
  }
  return data;
}

function jwtClaims(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}

// Admin access: a signed-in Supabase admin whose session is still active
// (role and session checked by PostgreSQL), or the shared ADMIN_SECRET (kept
// for scripts; throttled after repeated failures). Returns { response } on
// refusal or { actor } on success.
async function authenticateAdmin(request, env) {
  const token = bearerToken(request);
  const client = request.headers.get("cf-connecting-ip") || "unknown";
  if (token) {
    let status;
    try {
      status = await userRpc(env, token, "admin_session_status");
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        console.warn("Admin sign-in refused: invalid token from", client);
        return { response: json({ error: "Unauthorized" }, 401) };
      }
      console.error("Admin check unavailable:", error.message);
      return { response: json({ error: "The admin check is temporarily unavailable. Try again shortly." }, 503) };
    }
    if (status === "no_session") {
      console.warn("Admin sign-in refused: session ended, from", client);
      return { response: json({ error: "Your session has ended. Sign in again." }, 401) };
    }
    if (status !== "ok") {
      console.warn("Admin sign-in refused: not an admin, from", client);
      return { response: json({ error: "Only admins can use this action." }, 403) };
    }
    // The token was verified by PostgREST in the call above.
    const claims = jwtClaims(token);
    return { actor: { actor_type: "admin_user", actor_id: claims.sub || null, actor_email: claims.email || null } };
  }

  const supplied = request.headers.get("x-admin-secret") || "";
  if (!supplied) return { response: json({ error: "Unauthorized" }, 401) };
  requiredEnv(env, ["ADMIN_SECRET"]);
  const clientKey = await sha256(client);
  let allowed;
  try {
    allowed = await serviceRpc(env, "admin_secret_allowed", { p_client_key: clientKey });
  } catch (error) {
    console.error("Admin secret throttle unavailable:", error.message);
    return { response: json({ error: "The admin check is temporarily unavailable. Try again shortly." }, 503) };
  }
  // When throttled, the secret is not even compared, so guesses learn nothing.
  if (allowed !== true) {
    console.warn("Admin secret throttled for", client);
    return { response: json({ error: "Too many failed attempts. Try again later." }, 429, { "retry-after": "900" }) };
  }
  if (!(await safeEqual(supplied, env.ADMIN_SECRET))) {
    console.warn("Admin secret rejected from", client);
    try { await serviceRpc(env, "admin_secret_failed", { p_client_key: clientKey }); } catch (error) {
      console.error("Could not record failed admin secret attempt:", error.message);
    }
    return { response: json({ error: "Unauthorized" }, 401) };
  }
  return { actor: { actor_type: "admin_secret", actor_id: null, actor_email: null } };
}

// Service-role RPC that keeps PostgREST's status (404, 409, 400 ...) so admin
// routes can return it. Functions raise SQLSTATE 'PTnnn' for HTTP status nnn.
async function serviceRpc(env, fn, body = {}) {
  const response = await fetch(supabaseBase(env) + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const message = (data && (data.message || data.error)) || "Database request failed.";
    const status = [400, 404, 409].includes(response.status) ? response.status : 502;
    throw new HttpError(status, message);
  }
  return data;
}

// Audit rows for actions that are not key/integration changes (those are
// written by the same PostgreSQL function that makes the change).
async function recordAdminAction(env, actor, action, targetId, detail = {}) {
  await serviceRpc(env, "admin_record_action", {
    p_actor: actor,
    p_action: action,
    p_target: targetId ? String(targetId) : null,
    p_detail: detail,
  });
}

// ---------------------------------------------------------------------------
// Outbound URL safety (SSRF protection) for integration endpoints.
// ---------------------------------------------------------------------------
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet"];
// Public DNS services whose names resolve to any address you put in them,
// including rebinding services. Refused outright.
const WILDCARD_DNS_DOMAINS = [
  "nip.io", "sslip.io", "xip.io", "nip.direct", "localtest.me", "lvh.me", "vcap.me",
  "traefik.me", "local.gd", "localhost.direct", "rbndr.us", "1u.ms",
];
const DNS_TIMEOUT_MS = 5000;
const DELIVERY_RESPONSE_MAX_BYTES = 64 * 1024;

// LOCAL_TEST_MODE only takes effect when SUPABASE_URL itself is local, so it
// can never relax these checks against a hosted project.
function isLocalTestMode(env) {
  if (env.LOCAL_TEST_MODE !== "true") return false;
  try {
    const host = new URL(env.SUPABASE_URL).hostname;
    return host === "127.0.0.1" || host === "localhost";
  } catch {
    return false;
  }
}

function isLocalTestTarget(parsed, env) {
  return isLocalTestMode(env) && parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
}

// Static checks on the URL itself (no network).
function checkOutboundUrl(raw, env) {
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
function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

const BLOCKED_IPV4 = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.31.196.0", 24], ["192.52.193.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["192.175.48.0", 24], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

function isPublicIPv4(ip) {
  const value = ipv4ToInt(ip);
  if (value === null) return false;
  return !BLOCKED_IPV4.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)));
}

// Returns 8 numbers (16-bit groups) or null.
function ipv6Groups(ip) {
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

function isPublicIPv6(ip) {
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
async function resolvePublicAddresses(host, env) {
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
async function checkOutboundTarget(raw, env) {
  const parsed = checkOutboundUrl(raw, env);
  if (!isLocalTestTarget(parsed, env)) await resolvePublicAddresses(parsed.hostname.replace(/\.$/, ""), env);
  return parsed;
}

// Read at most `max` bytes of a response body; returns null (and stops
// reading) if it is larger.
async function readCapped(response, max = DELIVERY_RESPONSE_MAX_BYTES) {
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
async function safeDeliveryFetch(url, options) {
  const response = await fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(15000) });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("Destination redirected (" + response.status + "); redirects are not followed.");
  }
  return response;
}

async function getResearch(env, queryText) {
  requiredEnv(env, ["RELIEFWEB_APPNAME"]);
  const baseUrl = (env.RELIEFWEB_BASE_URL || "https://api.reliefweb.int").replace(/\/$/, "");
  const url = baseUrl + "/v2/reports?appname=" + encodeURIComponent(env.RELIEFWEB_APPNAME);
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: { value: queryText || "humanitarian development food security education livelihoods community" },
      limit: 8,
      profile: "list",
      fields: { include: ["body", "date.created", "theme.name", "format.name"] },
      sort: ["date.created:desc"],
      slim: 1,
    }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error("ReliefWeb error (" + response.status + "): " + (data.message || "Research request failed"));
  return (data.data || []).map((item) => {
    const fields = item.fields || {};
    return {
      id: item.id,
      title: fields.title || "",
      url: fields.url || ("https://reliefweb.int/node/" + item.id),
      date: fields.date?.created || "",
      country: (fields.primary_country || fields.country || []).name || "",
      source: Array.isArray(fields.source) ? fields.source.map((source) => source.name).join(", ") : "",
      themes: Array.isArray(fields.theme) ? fields.theme.map((theme) => theme.name) : [],
      body: String(fields.body || "").slice(0, 9000),
    };
  }).filter((item) => item.title && item.url);
}

function extractOutputText(response) {
  if (typeof response.output_text === "string") return response.output_text;
  for (const item of response.output || []) {
    if (item.type !== "message") continue;
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) return content.text;
      if (content.type === "refusal") throw new Error("The model declined to generate this story.");
    }
  }
  throw new Error("OpenAI returned no story text.");
}

async function generateStory(env, input = {}) {
  requiredEnv(env, ["OPENAI_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);

  const mode = String(input.generation_mode || input.mode || "ai").toLowerCase();
  const isManual = mode === "manual";
  if (!isManual && !["ai", "research", "hybrid"].includes(mode)) {
    throw new Error("generation_mode must be manual, ai, research, or hybrid.");
  }

  let research = [];
  let schema;
  let instructions;
  let modelInput;
  let generationMode;

  if (isManual) {
    const brief = String(input.brief || input.story_brief || "").trim();
    const sourceMaterial = String(input.source_material || input.sources || "").trim();
    if (brief.length < 30) throw new Error("For manual mode, provide a factual brief of at least 30 characters.");
    if (sourceMaterial.length < 20) throw new Error("For manual mode, provide source material or verification evidence of at least 20 characters.");

    schema = MANUAL_STORY_SCHEMA;
    generationMode = "manual";
    instructions = [
      "You are the editorial writer for Global Development and Opportunity Foundation (GDOF).",
      "Turn the supplied factual brief into a clear, dignified nonprofit story draft.",
      "Use only facts in the brief and source material. Do not invent names, quotations, statistics, dates, locations, beneficiaries, GDOF activities, results, or funding.",
      "Do not claim GDOF delivered assistance or achieved an outcome unless the supplied material explicitly proves it.",
      "If a fact is uncertain or unsupported, omit it or clearly qualify it. Never disguise an assumption as a fact.",
      "Use respectful, people-first language and protect vulnerable people's privacy.",
      "Choose exactly one category_slug from the schema. Write a concise title, a 2-3 sentence summary, and a coherent full_story.",
      "verification_notes must state what information was supplied, what remains unverified, and what an editor should check before publication.",
      "This is an unpublished draft requiring human editorial review.",
      "GDOF categories: " + CATEGORIES.map((item) => item.slug + " = " + item.name).join("; "),
    ].join("\n");
    modelInput = "FACTUAL BRIEF:\n" + brief + "\n\nSOURCE MATERIAL / VERIFICATION EVIDENCE:\n" + sourceMaterial + "\n\nOPTIONAL REFERENCE URL:\n" + String(input.external_reference_url || "Not supplied");
  } else {
    requiredEnv(env, ["RELIEFWEB_APPNAME"]);
    research = await getResearch(env, input.research_query);
    if (!research.length) throw new Error("ReliefWeb returned no matching reports. Try a broader research query.");

    const researchText = research.map((item, index) => [
      "SOURCE " + (index + 1),
      "Title: " + item.title,
      "URL: " + item.url,
      "Date: " + item.date,
      "Country: " + item.country,
      "Publisher: " + item.source,
      "Themes: " + item.themes.join(", "),
      "Extract: " + item.body,
    ].join("\n")).join("\n\n");

    schema = RESEARCH_STORY_SCHEMA;
    generationMode = mode === "hybrid" ? "hybrid" : "ai";
    instructions = [
      "You are the editorial research and impact-story writer for Global Development and Opportunity Foundation (GDOF).",
      "Write an original, responsible, evidence-grounded nonprofit story draft.",
      "Use only facts supported by the supplied ReliefWeb material. Never invent beneficiaries, names, quotations, statistics, locations, dates, GDOF activities, outcomes, funding, or direct involvement by GDOF.",
      "If sources describe a general humanitarian issue rather than a GDOF project, frame the result as a contextual issue brief or proposed area of response, not as a GDOF achievement.",
      "Do not imply GDOF delivered assistance unless the source material explicitly establishes that fact.",
      "Avoid sensationalism and protect vulnerable people's privacy. Use dignified, people-first language.",
      "Choose exactly one category_slug from the schema. Write a concise title, a 2-3 sentence summary, and a coherent full_story.",
      "source_notes must identify the evidence used, source names, dates, URLs, and limitations.",
      "This is an unpublished draft requiring human editorial review.",
      "GDOF categories: " + CATEGORIES.map((item) => item.slug + " = " + item.name).join("; "),
    ].join("\n");
    modelInput = "Create one evidence-grounded GDOF story draft from these ReliefWeb records:\n\n" + researchText;
  }

  const openAiBaseUrl = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const response = await fetch(openAiBaseUrl + "/responses", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.OPENAI_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-6.2-sol",
      store: false,
      instructions,
      input: modelInput,
      max_output_tokens: 2600,
      text: {
        format: {
          type: "json_schema",
          name: isManual ? "gdof_manual_story" : "gdof_research_story",
          strict: true,
          schema,
        },
      },
    }),
  });

  const responseData = await response.json();
  if (!response.ok) {
    throw new Error("OpenAI error (" + response.status + "): " + (responseData.error?.message || "Story generation failed"));
  }

  const draft = JSON.parse(extractOutputText(responseData));
  const category = CATEGORIES.find((item) => item.slug === draft.category_slug);
  if (!category) throw new Error("The model returned an unsupported category.");

  const sourceMedia = research.map((item) => ({
    type: "source",
    title: item.title,
    url: item.url,
    published_at: item.date || null,
    publisher: item.source || null,
    country: item.country || null,
  }));

  const storyRecord = {
    category_slug: category.slug,
    generation_mode: generationMode,
    title: draft.title,
    summary: draft.summary,
    full_story: draft.full_story,
    media: sourceMedia,
    external_reference_url: input.external_reference_url || research[0]?.url || null,
    status: "PENDING_APPROVAL",
  };
  if (isManual) storyRecord.verification_notes = draft.verification_notes;
  else storyRecord.source_notes = draft.source_notes;

  const inserted = await supabaseRequest(env,
    "stories?select=id,category_slug,generation_mode,title,summary,full_story,verification_notes,source_notes,status,created_at",
    {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(storyRecord),
    }
  );

  return {
    story: Array.isArray(inserted) ? inserted[0] : inserted,
    category,
    generation_mode: generationMode,
    source_count: research.length,
    verification_notes: draft.verification_notes || null,
    source_notes: draft.source_notes || null,
  };
}

async function encryptionKey(env) {
  requiredEnv(env, ["API_KEY_ENCRYPTION_SECRET"]);
  const material = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.API_KEY_ENCRYPTION_SECRET));
  return crypto.subtle.importKey("raw", material, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptApiKey(env, value) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  const bytes = new Uint8Array(iv.length + encrypted.byteLength);
  bytes.set(iv, 0);
  bytes.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...bytes));
}

async function decryptApiKey(env, value) {
  const key = await encryptionKey(env);
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return new TextDecoder().decode(plain);
}

async function createWebsiteIntegration(env, siteName, endpointUrl, actor) {
  if (!siteName || !String(siteName).trim()) throw new Error("site_name is required.");
  const parsed = await checkOutboundTarget(endpointUrl, env);
  const apiKey = randomApiKey();
  const integration = await serviceRpc(env, "admin_create_integration", {
    p_site_name: String(siteName).trim().slice(0, 120),
    p_endpoint_url: parsed.toString(),
    p_key_hash: await sha256(apiKey),
    p_key_prefix: apiKey.slice(0, 18),
    p_key_encrypted: await encryptApiKey(env, apiKey),
    p_actor: actor,
  });
  return { api_key: apiKey, integration };
}

async function listWebsiteIntegrations(env) {
  return await supabaseRequest(env,
    "website_integrations?select=id,site_name,endpoint_url,api_key_prefix,is_active,created_at,revoked_at&order=created_at.desc"
  );
}

async function revokeWebsiteIntegration(env, id, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, "A valid integration ID is required.");
  return await serviceRpc(env, "admin_revoke_integration", { p_id: id, p_actor: actor });
}

// Checks every active integration's URL (rules + DNS) without sending
// anything, and reports recent failed or dead deliveries.
async function checkIntegrations(env) {
  const integrations = await supabaseRequest(env,
    "website_integrations?select=id,site_name,endpoint_url&is_active=eq.true&revoked_at=is.null&order=created_at.desc"
  );
  const problems = await supabaseRequest(env,
    "website_delivery_queue?select=integration_id,delivery_status,last_error&delivery_status=in.(FAILED,DEAD)&order=next_attempt_at.desc&limit=1000"
  );
  const results = [];
  for (const integration of integrations || []) {
    let url_ok = true;
    let problem = null;
    try { await checkOutboundTarget(integration.endpoint_url, env); } catch (error) { url_ok = false; problem = error.message; }
    const mine = (problems || []).filter((row) => row.integration_id === integration.id);
    results.push({
      id: integration.id,
      site_name: integration.site_name,
      endpoint_url: integration.endpoint_url,
      url_ok,
      problem,
      failed: mine.filter((row) => row.delivery_status === "FAILED").length,
      dead: mine.filter((row) => row.delivery_status === "DEAD").length,
      last_error: mine[0]?.last_error || null,
    });
  }
  return results;
}

const MAX_DELIVERY_ATTEMPTS = 8;

// Wait before the next retry: 5 min, 10 min, 20 min ... capped at 6 hours.
function retryDelayMs(attempt) {
  const step = Math.max(Number(attempt) || 1, 1) - 1;
  return Math.min(5 * 60 * 1000 * 2 ** step, 6 * 60 * 60 * 1000);
}

async function deliverWebsiteStories(env, limit = 10) {
  // The database claims due rows for active integrations only, marks them
  // SENDING and increments attempt_count (see claim_website_deliveries).
  const claimed = await supabaseRequest(env, "rpc/claim_website_deliveries", {
    method: "POST",
    body: JSON.stringify({
      p_limit: Math.min(Math.max(Number(limit) || 10, 1), 25),
      p_max_attempts: MAX_DELIVERY_ATTEMPTS,
    }),
  });
  const results = [];
  for (const item of claimed || []) {
    const integrations = await supabaseRequest(env,
      "website_integrations?select=id,site_name,endpoint_url,api_key_encrypted&id=eq." + item.integration_id + "&is_active=eq.true&revoked_at=is.null&limit=1"
    );
    const integration = integrations?.[0];
    if (!integration) {
      await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ delivery_status: "FAILED", locked_at: null, last_error: "Integration inactive." }),
      });
      continue;
    }
    try {
      // URL rules and DNS are re-checked before every delivery.
      await checkOutboundTarget(integration.endpoint_url, env);
      const apiKey = await decryptApiKey(env, integration.api_key_encrypted);
      const response = await safeDeliveryFetch(integration.endpoint_url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "x-gdof-event": "story.created",
          "idempotency-key": item.id,
        },
        body: JSON.stringify({ event: "story.created", delivery_id: item.id, story: item.payload }),
      });
      // The destination's response text is never stored: only its status.
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Destination responded " + response.status + ".");
      }
      const responseText = await readCapped(response);
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch {}
      await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          delivery_status: "DELIVERED",
          destination_story_id: result.story_id || result.id || null,
          delivered_at: new Date().toISOString(),
          locked_at: null,
          last_error: null,
        }),
      });
      results.push({ delivery_id: item.id, website: integration.site_name, status: "DELIVERED" });
    } catch (error) {
      const attempts = Number(item.attempt_count) || 1;
      const status = attempts >= MAX_DELIVERY_ATTEMPTS ? "DEAD" : "FAILED";
      await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          delivery_status: status,
          locked_at: null,
          next_attempt_at: new Date(Date.now() + retryDelayMs(attempts)).toISOString(),
          last_error: error.message.slice(0, 1000),
        }),
      });
      results.push({ delivery_id: item.id, website: integration.site_name, status, error: error.message });
    }
  }
  return { processed: results.length, results };
}

async function createPartnerKey(env, clientName, actor) {
  if (!clientName || !String(clientName).trim()) throw new Error("client_name is required.");
  const apiKey = randomApiKey();
  const record = await serviceRpc(env, "admin_create_api_key", {
    p_client_name: String(clientName).trim().slice(0, 120),
    p_key_hash: await sha256(apiKey),
    p_key_prefix: apiKey.slice(0, 18),
    p_actor: actor,
  });
  return { api_key: apiKey, record };
}

async function listPartnerKeys(env) {
  return await supabaseRequest(env,
    "api_keys?select=id,client_name,key_prefix,created_at,revoked_at&order=created_at.desc"
  );
}

async function revokePartnerKey(env, id, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, "A valid key ID is required.");
  return await serviceRpc(env, "admin_revoke_api_key", { p_id: id, p_actor: actor });
}

async function listPublishedStories(request, env) {
  try {
    return await listPublishedStoriesInner(request, env);
  } catch (error) {
    console.error("GET /api/v1/stories failed:", error.message);
    return json({ error: "The story service is temporarily unavailable." }, 503);
  }
}

async function listPublishedStoriesInner(request, env) {
  const apiKey = request.headers.get("x-api-key");
  if (!apiKey) return json({ error: "An x-api-key is required." }, 401);
  const keyHash = await sha256(apiKey);
  const keys = await supabaseRequest(env, "api_keys?select=id,client_name&key_hash=eq." + keyHash + "&revoked_at=is.null&limit=1");
  if (!keys?.length) return json({ error: "Invalid or revoked API key." }, 401);

  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 5), 1), 50);
  const category = url.searchParams.get("category");
  const params = new URLSearchParams({
    select: "id,category_slug,title,summary,full_story,media,external_reference_url,created_at",
    status: "eq.PUBLISHED",
    order: "created_at.desc",
    limit: String(limit),
  });
  if (category) params.set("category_slug", "eq." + category);
  const stories = await supabaseRequest(env, "stories?" + params.toString());
  return json({ client: keys[0].client_name, count: stories.length, stories });
}

async function deliverPending(env, limit = 10) {
  requiredEnv(env, ["MAIN_SITE_INGEST_URL", "MAIN_SITE_INGEST_SECRET"]);
  const pending = await supabaseRequest(env,
    "story_delivery_queue?select=id,story_id,payload,attempt_count&delivery_status=eq.PENDING&order=created_at.asc&limit=" + Math.min(Math.max(limit, 1), 25)
  );
  const results = [];
  for (const item of pending || []) {
    await supabaseRequest(env, "story_delivery_queue?id=eq." + item.id, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ delivery_status: "SENDING", attempt_count: (item.attempt_count || 0) + 1, last_error: null }),
    });
    try {
      const response = await safeDeliveryFetch(env.MAIN_SITE_INGEST_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-gdof-delivery-secret": env.MAIN_SITE_INGEST_SECRET },
        body: JSON.stringify(item.payload),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Main website responded " + response.status + ".");
      }
      const responseText = await readCapped(response);
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch {}
      await supabaseRequest(env, "story_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          delivery_status: "DELIVERED",
          main_site_story_id: result.story_id || result.id || null,
          delivered_at: new Date().toISOString(),
          last_error: null,
        }),
      });
      results.push({ queue_id: item.id, status: "DELIVERED" });
    } catch (error) {
      await supabaseRequest(env, "story_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ delivery_status: "FAILED", last_error: error.message.slice(0, 1000) }),
      });
      results.push({ queue_id: item.id, status: "FAILED", error: error.message });
    }
  }
  return { processed: results.length, results };
}

function adminErrorStatus(error) {
  return error instanceof HttpError ? error.status : 502;
}

function deliverySummary(result) {
  const results = result?.results || [];
  return {
    processed: results.length,
    delivered: results.filter((r) => r.status === "DELIVERED").length,
    failed: results.filter((r) => r.status !== "DELIVERED").length,
  };
}

async function handleManage(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  const actor = auth.actor;
  const body = await readJson(request);
  if (!body || typeof body.action !== "string") return json({ error: "A valid action is required." }, 400);

  try {
    if (body.action === "generate_now") {
      const result = await generateStory(env, body);
      await recordAdminAction(env, actor, "generate_story", result.story?.id, { mode: result.story?.generation_mode || null });
      return json({ message: "Draft generated and queued for editorial review.", ...result }, 201);
    }
    if (body.action === "create_key") {
      const result = await createPartnerKey(env, body.client_name, actor);
      return json({ message: "Partner API key created. Copy it now; it cannot be retrieved later.", ...result }, 201);
    }
    if (body.action === "create_integration") {
      const result = await createWebsiteIntegration(env, body.site_name, body.endpoint_url, actor);
      return json({ message: "Website integration created. Copy the API key now; it cannot be retrieved later.", ...result }, 201);
    }
    if (body.action === "list_integrations") {
      return json({ integrations: await listWebsiteIntegrations(env) });
    }
    if (body.action === "check_integrations") {
      return json({ integrations: await checkIntegrations(env) });
    }
    if (body.action === "revoke_integration") {
      const integration = await revokeWebsiteIntegration(env, body.integration_id, actor);
      return json({ message: "Website integration revoked.", integration });
    }
    if (body.action === "list_keys") {
      return json({ keys: await listPartnerKeys(env) });
    }
    if (body.action === "revoke_key") {
      const key = await revokePartnerKey(env, body.key_id, actor);
      return json({ message: "Partner API key revoked.", key });
    }
    if (body.action === "deliver_websites") {
      const result = await deliverWebsiteStories(env, Number(body.limit || 10));
      await recordAdminAction(env, actor, "deliver_websites", null, deliverySummary(result));
      return json(result);
    }
    if (body.action === "add_webhook") {
      await recordAdminAction(env, actor, "add_webhook_refused", null, { target_url: String(body.target_url || "").slice(0, 500) });
      return json({ error: "Partner webhooks are deprecated and no longer accepted. Use a website integration instead." }, 410);
    }
    return json({ error: "Unsupported admin action." }, 400);
  } catch (error) {
    return json({ error: error.message }, adminErrorStatus(error));
  }
}

async function handleGenerate(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  const body = await readJson(request) || {};
  try {
    const result = await generateStory(env, body);
    await recordAdminAction(env, auth.actor, "generate_story", result.story?.id, { mode: result.story?.generation_mode || null });
    return json({ message: "Draft generated and queued for editorial review.", ...result }, 201);
  } catch (error) {
    return json({ error: error.message }, adminErrorStatus(error));
  }
}

async function handleDeliver(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  const body = await readJson(request) || {};
  try {
    const result = await deliverPending(env, Number(body.limit || 10));
    await recordAdminAction(env, auth.actor, "deliver_legacy", null, deliverySummary(result));
    return json(result);
  } catch (error) {
    return json({ error: error.message }, adminErrorStatus(error));
  }
}

// ---------------------------------------------------------------------------
// Story media (Stage 3)
// Files live in a PRIVATE Supabase Storage bucket with no storage policies;
// only this Worker (service role) reads or writes them. Every editor action is
// authorised by PostgreSQL: the Worker calls database functions with the
// editor's own Supabase access token, so role checks happen in the database.
// ---------------------------------------------------------------------------

const MEDIA_BUCKET = "story-media";
const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
const MEDIA_EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MEDIA_CAPTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    caption: { type: "string" },
    alt_text: { type: "string" },
  },
  required: ["caption", "alt_text"],
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Detect the real image type from the file's first bytes.
function sniffImageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((value, index) => bytes[index] === value)) return "image/png";
  if (bytes.length >= 12
    && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF"
    && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function bearerToken(request) {
  const match = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function supabaseBase(env) {
  requiredEnv(env, ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]);
  return env.SUPABASE_URL.replace(/\/$/, "");
}

// Call a database function AS THE SIGNED-IN USER. PostgreSQL checks the role.
async function userRpc(env, token, fn, body = {}) {
  const response = await fetch(supabaseBase(env) + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const status = response.status === 401 ? 401 : response.status === 403 ? 403 : response.status === 404 ? 404 : 400;
    throw new HttpError(status, (data && (data.message || data.error)) || "Request was refused.");
  }
  return data;
}

async function storageRequest(env, path, options = {}) {
  const response = await fetch(supabaseBase(env) + "/storage/v1/" + path, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
      ...(options.headers || {}),
    },
  });
  if (!response.ok) {
    const text = await response.text();
    throw new HttpError(502, "Storage error (" + response.status + "): " + text.slice(0, 300));
  }
  return response;
}

function objectPath(storagePath) {
  return MEDIA_BUCKET + "/" + storagePath.split("/").map(encodeURIComponent).join("/");
}

async function requireEditor(env, token) {
  if (!token) throw new HttpError(401, "Sign in as an editor first.");
  const isEditor = await userRpc(env, token, "is_story_editor");
  if (isEditor !== true) throw new HttpError(403, "Only editors and admins can manage story images.");
}

async function uploadStoryMedia(request, env) {
  const token = bearerToken(request);
  await requireEditor(env, token);

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MEDIA_MAX_BYTES + 64 * 1024) throw new HttpError(413, "Images must be 5 MB or smaller.");

  let form;
  try { form = await request.formData(); } catch { throw new HttpError(400, "Send the image as multipart/form-data."); }
  const storyId = String(form.get("story_id") || "");
  const file = form.get("file");
  if (!UUID_RE.test(storyId)) throw new HttpError(400, "A valid story_id is required.");
  if (!file || typeof file.arrayBuffer !== "function") throw new HttpError(400, "An image file is required.");
  if (file.size > MEDIA_MAX_BYTES) throw new HttpError(413, "Images must be 5 MB or smaller.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new HttpError(400, "The image file is empty.");
  if (bytes.length > MEDIA_MAX_BYTES) throw new HttpError(413, "Images must be 5 MB or smaller.");
  const sniffed = sniffImageType(bytes);
  if (!sniffed) throw new HttpError(415, "Only JPEG, PNG and WebP images are accepted.");
  if (file.type && file.type !== sniffed) throw new HttpError(415, "The file's contents do not match its type (" + file.type + ").");

  const storagePath = storyId + "/" + crypto.randomUUID() + "." + MEDIA_EXTENSIONS[sniffed];
  await storageRequest(env, "object/" + objectPath(storagePath), {
    method: "POST",
    headers: { "content-type": sniffed, "x-upsert": "false" },
    body: bytes,
  });

  try {
    const mediaId = await userRpc(env, token, "register_story_media", {
      p_story_id: storyId,
      p_storage_path: storagePath,
      p_mime_type: sniffed,
      p_size_bytes: bytes.length,
    });
    return json({ message: "Image uploaded. It needs a caption, alt text and approval.", media_id: mediaId }, 201);
  } catch (error) {
    // The database refused (e.g. story not editable): remove the orphan file.
    await storageRequest(env, "object/" + MEDIA_BUCKET, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefixes: [storagePath] }),
    }).catch(() => {});
    throw error;
  }
}

async function editorMediaFile(env, token, mediaId) {
  if (!UUID_RE.test(String(mediaId || ""))) throw new HttpError(400, "A valid media_id is required.");
  await requireEditor(env, token);
  const rows = await userRpc(env, token, "get_media_file", { p_media_id: mediaId });
  const file = Array.isArray(rows) ? rows[0] : null;
  if (!file) throw new HttpError(404, "Image not found.");
  return file;
}

async function suggestMediaCaption(request, env) {
  requiredEnv(env, ["OPENAI_API_KEY"]);
  const token = bearerToken(request);
  const body = await readJson(request) || {};
  const file = await editorMediaFile(env, token, body.media_id);
  if (!["PENDING_APPROVAL", "REJECTED"].includes(file.story_status)) {
    // Checked before anything is sent to OpenAI.
    throw new HttpError(409, "Images can only change while the story is PENDING_APPROVAL or REJECTED.");
  }

  const download = await storageRequest(env, "object/" + objectPath(file.storage_path));
  const bytes = new Uint8Array(await download.arrayBuffer());

  const openAiBaseUrl = (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const response = await fetch(openAiBaseUrl + "/responses", {
    method: "POST",
    headers: { authorization: "Bearer " + env.OPENAI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-6.2-sol",
      store: false,
      instructions: [
        "You write image captions and alt text for Global Development and Opportunity Foundation (GDOF) nonprofit stories.",
        "Describe only what is visible. Do not identify, name or guess the identity, age, health, ethnicity or circumstances of any person.",
        "Do not invent places, dates, programmes or outcomes. Use dignified, people-first language.",
        "caption: one short sentence suitable under the image. alt_text: a concise, factual description for screen readers (under 200 characters).",
        "This is a suggestion that an editor will review.",
      ].join("\n"),
      input: [{
        role: "user",
        content: [
          { type: "input_text", text: "Suggest a caption and alt text for this story image." },
          { type: "input_image", image_url: "data:" + file.mime_type + ";base64," + bytesToBase64(bytes) },
        ],
      }],
      max_output_tokens: 400,
      text: { format: { type: "json_schema", name: "gdof_image_caption", strict: true, schema: MEDIA_CAPTION_SCHEMA } },
    }),
  });
  const responseData = await response.json();
  if (!response.ok) {
    throw new HttpError(502, "OpenAI error (" + response.status + "): " + (responseData.error?.message || "Caption suggestion failed"));
  }
  const suggestion = JSON.parse(extractOutputText(responseData));

  await userRpc(env, token, "save_media_ai_suggestion", {
    p_media_id: body.media_id,
    p_caption: String(suggestion.caption || ""),
    p_alt_text: String(suggestion.alt_text || ""),
  });
  return json({ message: "Suggestion saved. An editor must accept or edit it before approval.", suggestion });
}

async function mediaPreviewUrl(request, env) {
  const token = bearerToken(request);
  const body = await readJson(request) || {};
  const file = await editorMediaFile(env, token, body.media_id);
  const expiresIn = 300;
  const signed = await storageRequest(env, "object/sign/" + objectPath(file.storage_path), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expiresIn }),
  });
  const data = await signed.json();
  const signedPath = data.signedURL || data.signedUrl;
  if (!signedPath) throw new HttpError(502, "Storage did not return a signed URL.");
  return json({ url: supabaseBase(env) + "/storage/v1" + signedPath, expires_in: expiresIn });
}

// Public: only APPROVED images of PUBLISHED stories. Everything else is 404.
async function servePublicMedia(mediaId, env) {
  if (!UUID_RE.test(mediaId)) return json({ error: "Not found" }, 404);
  const rows = await supabaseRequest(env, "rpc/get_public_media", {
    method: "POST",
    body: JSON.stringify({ p_media_id: mediaId }),
  });
  const file = Array.isArray(rows) ? rows[0] : null;
  if (!file) return json({ error: "Not found" }, 404);
  const download = await storageRequest(env, "object/" + objectPath(file.storage_path));
  return new Response(download.body, {
    status: 200,
    headers: {
      "content-type": file.mime_type,
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

async function handleMedia(handler, request, env) {
  try {
    return await handler(request, env);
  } catch (error) {
    return json({ error: error.message }, error instanceof HttpError ? error.status : 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });

    let response;
    try {
      if (url.pathname === "/api/v1/health" && request.method === "GET") {
        response = json({ ok: true, service: "GDOF Story Engine API", version: "1.0.0" });
      } else if (url.pathname === "/api/v1/stories" && request.method === "GET") {
        response = await listPublishedStories(request, env);
      } else if (url.pathname === "/api/v1/manage" && request.method === "POST") {
        response = await handleManage(request, env);
      } else if (url.pathname === "/api/v1/generate" && request.method === "POST") {
        response = await handleGenerate(request, env);
      } else if (url.pathname === "/api/v1/deliver" && request.method === "POST") {
        response = await handleDeliver(request, env);
      } else if (url.pathname === "/api/v1/media/upload" && request.method === "POST") {
        response = await handleMedia(uploadStoryMedia, request, env);
      } else if (url.pathname === "/api/v1/media/suggest" && request.method === "POST") {
        response = await handleMedia(suggestMediaCaption, request, env);
      } else if (url.pathname === "/api/v1/media/preview-url" && request.method === "POST") {
        response = await handleMedia(mediaPreviewUrl, request, env);
      } else if (url.pathname.startsWith("/api/v1/media/") && request.method === "GET") {
        try {
          response = await servePublicMedia(url.pathname.slice("/api/v1/media/".length), env);
        } catch (error) {
          console.error("GET /api/v1/media failed:", error.message);
          response = json({ error: "The image is temporarily unavailable." }, 503);
        }
      } else {
        response = json({ error: "Not found" }, 404);
      }
    } catch (error) {
      console.error("Unhandled error:", error && error.message);
      response = json({ error: "Internal server error" }, 500);
    }
    return withCors(response, request, env);
  },

  async scheduled(_controller, env) {
    await deliverWebsiteStories(env, 10);
  },
};
