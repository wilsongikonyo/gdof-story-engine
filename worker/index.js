const CATEGORIES = [
  { slug: "food-security-family-support", name: "Food Security & Family Support" },
  { slug: "education-bursaries", name: "Education & Bursaries" },
  { slug: "youth-entrepreneurship", name: "Youth Entrepreneurship" },
  { slug: "employment-livelihoods", name: "Employment & Livelihoods" },
  { slug: "community-development", name: "Community Development" },
  { slug: "emergency-relief", name: "Emergency Relief" },
  { slug: "animal-rescue-welfare", name: "Animal Rescue & Welfare" },
];

const STORY_SCHEMA = {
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

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.CORS_ORIGIN || "*").split(",").map((item) => item.trim());
  const allowOrigin = allowed.includes("*") ? "*" : (allowed.includes(origin) ? origin : allowed[0] || "null");
  return {
    "access-control-allow-origin": allowOrigin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-admin-secret, x-api-key",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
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

function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a || ""));
  const right = new TextEncoder().encode(String(b || ""));
  if (left.length !== right.length) return false;
  let result = 0;
  for (let i = 0; i < left.length; i++) result |= left[i] ^ right[i];
  return result === 0;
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

async function authenticateAdmin(request, env) {
  requiredEnv(env, ["ADMIN_SECRET"]);
  const supplied = request.headers.get("x-admin-secret") || "";
  if (!safeEqual(supplied, env.ADMIN_SECRET)) {
    return json({ error: "Unauthorized" }, 401);
  }
  return null;
}

async function getResearch(env, queryText) {
  requiredEnv(env, ["RELIEFWEB_APPNAME"]);
  const url = "https://api.reliefweb.int/v2/reports?appname=" + encodeURIComponent(env.RELIEFWEB_APPNAME);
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
  requiredEnv(env, ["OPENAI_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RELIEFWEB_APPNAME"]);
  const research = await getResearch(env, input.research_query);
  if (!research.length) throw new Error("ReliefWeb returned no matching reports. Try a broader research query.");
  const researchText = research.map((item, index) =>
    [
      "SOURCE " + (index + 1),
      "Title: " + item.title,
      "URL: " + item.url,
      "Date: " + item.date,
      "Country: " + item.country,
      "Publisher: " + item.source,
      "Themes: " + item.themes.join(", "),
      "Extract: " + item.body,
    ].join("\n")
  ).join("\n\n");

  const instructions = [
    "You are the editorial research and impact-story writer for Global Development and Opportunity Foundation, Inc. (GDOF).",
    "Write an original, responsible, evidence-grounded programme story suitable for a nonprofit audience.",
    "Use only facts supported by the supplied source material. Never invent beneficiaries, names, quotations, statistics, locations, dates, GDOF activities, outcomes, funding, or direct involvement by GDOF.",
    "If sources describe a general humanitarian issue rather than a GDOF project, frame the result as a contextual issue brief or proposed area of response, not as an achievement by GDOF.",
    "Do not imply that GDOF delivered assistance unless the source material explicitly establishes that fact.",
    "Avoid sensationalism, exploitative descriptions, identifying vulnerable people, and unsupported claims. Use dignified, people-first language.",
    "Choose exactly one category slug from the provided schema. Write a concise title, a 2-3 sentence summary, and a coherent full story with useful context and practical implications.",
    "The source_notes field must identify the evidence used and its limitations. Include source names, dates, and URLs in that field.",
    "If the supplied sources do not support a credible story, say so in source_notes and keep the story cautious rather than filling gaps.",
    "This story is a draft for editorial approval. Do not state or imply that it has been approved or published.",
    "GDOF programme categories: " + CATEGORIES.map((item) => item.slug + " = " + item.name).join("; "),
  ].join("\n");

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.OPENAI_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || "gpt-6.2-sol",
      store: false,
      instructions,
      input: "Create one evidence-grounded GDOF impact story draft from these ReliefWeb research records:\n\n" + researchText,
      max_output_tokens: 2200,
      text: {
        format: {
          type: "json_schema",
          name: "gdof_impact_story",
          strict: true,
          schema: STORY_SCHEMA,
        },
      },
    }),
  });
  const responseData = await response.json();
  if (!response.ok) {
    const detail = responseData.error?.message || "OpenAI request failed";
    throw new Error("OpenAI error (" + response.status + "): " + detail);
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

  const inserted = await supabaseRequest(env, "stories?select=id,category_slug,title,summary,full_story,status,created_at", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      category_slug: category.slug,
      generation_mode: "ai",
      title: draft.title,
      summary: draft.summary,
      full_story: draft.full_story,
      media: sourceMedia,
      external_reference_url: research[0]?.url || null,
      status: "PENDING_APPROVAL",
    }),
  });

  return {
    story: Array.isArray(inserted) ? inserted[0] : inserted,
    category,
    source_count: research.length,
    source_notes: draft.source_notes,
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

async function createWebsiteIntegration(env, siteName, endpointUrl) {
  if (!siteName || !String(siteName).trim()) throw new Error("site_name is required.");
  let parsed;
  try { parsed = new URL(endpointUrl); } catch { throw new Error("A valid HTTPS endpoint URL is required."); }
  if (parsed.protocol !== "https:") throw new Error("Integration endpoints must use HTTPS.");
  const apiKey = randomApiKey();
  const rows = await supabaseRequest(env, "website_integrations?select=id,site_name,endpoint_url,api_key_prefix,is_active,created_at", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      site_name: String(siteName).trim().slice(0, 120),
      endpoint_url: parsed.toString(),
      api_key_hash: await sha256(apiKey),
      api_key_prefix: apiKey.slice(0, 18),
      api_key_encrypted: await encryptApiKey(env, apiKey),
    }),
  });
  return { api_key: apiKey, integration: Array.isArray(rows) ? rows[0] : rows };
}

async function listWebsiteIntegrations(env) {
  return await supabaseRequest(env,
    "website_integrations?select=id,site_name,endpoint_url,api_key_prefix,is_active,created_at,revoked_at&order=created_at.desc"
  );
}

async function revokeWebsiteIntegration(env, id) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("A valid integration ID is required.");
  await supabaseRequest(env, "website_integrations?id=eq." + id, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ is_active: false, revoked_at: new Date().toISOString() }),
  });
  await supabaseRequest(env, "website_delivery_queue?integration_id=eq." + id + "&delivery_status=in.(PENDING,FAILED)", {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ delivery_status: "FAILED", last_error: "Integration revoked." }),
  });
  return { id, revoked: true };
}

async function deliverWebsiteStories(env, limit = 10) {
  const pending = await supabaseRequest(env,
    "website_delivery_queue?select=id,story_id,integration_id,payload,attempt_count&delivery_status=in.(PENDING,FAILED)&order=created_at.asc&limit=" + Math.min(Math.max(limit, 1), 25)
  );
  const results = [];
  for (const item of pending || []) {
    const integrations = await supabaseRequest(env,
      "website_integrations?select=id,site_name,endpoint_url,api_key_encrypted& id=eq." + item.integration_id + "&is_active=eq.true&revoked_at=is.null&limit=1"
    );
    const integration = integrations?.[0];
    if (!integration) continue;
    await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ delivery_status: "SENDING", attempt_count: (item.attempt_count || 0) + 1, last_error: null }),
    });
    try {
      const apiKey = await decryptApiKey(env, integration.api_key_encrypted);
      const response = await fetch(integration.endpoint_url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "x-gdof-event": "story.created",
          "idempotency-key": item.id,
        },
        body: JSON.stringify({ event: "story.created", delivery_id: item.id, story: item.payload }),
      });
      const responseText = await response.text();
      if (!response.ok) throw new Error("Destination responded " + response.status + ": " + responseText.slice(0, 400));
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch {}
      await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          delivery_status: "DELIVERED",
          destination_story_id: result.story_id || result.id || null,
          delivered_at: new Date().toISOString(),
          last_error: null,
        }),
      });
      results.push({ delivery_id: item.id, website: integration.site_name, status: "DELIVERED" });
    } catch (error) {
      await supabaseRequest(env, "website_delivery_queue?id=eq." + item.id, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ delivery_status: "FAILED", last_error: error.message.slice(0, 1000) }),
      });
      results.push({ delivery_id: item.id, website: integration.site_name, status: "FAILED", error: error.message });
    }
  }
  return { processed: results.length, results };
}

async function createPartnerKey(env, clientName) {
  if (!clientName || !String(clientName).trim()) throw new Error("client_name is required.");
  const apiKey = randomApiKey();
  const keyHash = await sha256(apiKey);
  const rows = await supabaseRequest(env, "api_keys?select=id,client_name,key_prefix,created_at", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      client_name: String(clientName).trim().slice(0, 120),
      key_hash: keyHash,
      key_prefix: apiKey.slice(0, 18),
    }),
  });
  return { api_key: apiKey, record: Array.isArray(rows) ? rows[0] : rows };
}

async function registerWebhook(env, targetUrl) {
  let parsed;
  try { parsed = new URL(targetUrl); } catch { throw new Error("A valid webhook URL is required."); }
  if (parsed.protocol !== "https:") throw new Error("Webhook URLs must use HTTPS.");
  const rows = await supabaseRequest(env, "partner_webhooks?select=id,target_url,created_at", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ target_url: parsed.toString(), is_active: true }),
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function listPublishedStories(request, env) {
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
      const response = await fetch(env.MAIN_SITE_INGEST_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-gdof-delivery-secret": env.MAIN_SITE_INGEST_SECRET },
        body: JSON.stringify(item.payload),
      });
      const responseText = await response.text();
      if (!response.ok) throw new Error("Main website responded " + response.status + ": " + responseText.slice(0, 500));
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

async function handleManage(request, env) {
  const unauthorized = await authenticateAdmin(request, env);
  if (unauthorized) return unauthorized;
  const body = await readJson(request);
  if (!body || typeof body.action !== "string") return json({ error: "A valid action is required." }, 400);

  try {
    if (body.action === "generate_now") {
      const result = await generateStory(env, body);
      return json({ message: "Draft generated and queued for editorial review.", ...result }, 201);
    }
    if (body.action === "create_key") {
      const result = await createPartnerKey(env, body.client_name);
      return json({ message: "Partner API key created. Copy it now; it cannot be retrieved later.", ...result }, 201);
    }
    if (body.action === "create_integration") {
      const result = await createWebsiteIntegration(env, body.site_name, body.endpoint_url);
      return json({ message: "Website integration created. Copy the API key now; it cannot be retrieved later.", ...result }, 201);
    }
    if (body.action === "list_integrations") {
      return json({ integrations: await listWebsiteIntegrations(env) });
    }
    if (body.action === "revoke_integration") {
      return json({ message: "Website integration revoked.", integration: await revokeWebsiteIntegration(env, body.integration_id) });
    }
    if (body.action === "deliver_websites") {
      return json(await deliverWebsiteStories(env, Number(body.limit || 10)));
    }
    if (body.action === "add_webhook") {
      const webhook = await registerWebhook(env, body.target_url);
      return json({ message: "Webhook registered.", webhook }, 201);
    }
    return json({ error: "Unsupported admin action." }, 400);
  } catch (error) {
    return json({ error: error.message }, 502);
  }
}

async function handleGenerate(request, env) {
  const unauthorized = await authenticateAdmin(request, env);
  if (unauthorized) return unauthorized;
  const body = await readJson(request) || {};
  try {
    const result = await generateStory(env, body);
    return json({ message: "Draft generated and queued for editorial review.", ...result }, 201);
  } catch (error) {
    return json({ error: error.message }, 502);
  }
}

async function handleDeliver(request, env) {
  const unauthorized = await authenticateAdmin(request, env);
  if (unauthorized) return unauthorized;
  const body = await readJson(request) || {};
  try {
    return json(await deliverPending(env, Number(body.limit || 10)));
  } catch (error) {
    return json({ error: error.message }, 502);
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
      } else {
        response = json({ error: "Not found" }, 404);
      }
    } catch (error) {
      response = json({ error: error.message || "Internal server error" }, 500);
    }
    return withCors(response, request, env);
  },

  async scheduled(_controller, env) {
    await deliverWebsiteStories(env, 10);
  },
};
