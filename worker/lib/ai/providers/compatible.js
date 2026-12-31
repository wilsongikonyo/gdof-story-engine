import { aiError } from '../errors.js';
import { MAX_AI_RESPONSE_BYTES, dataUrl, parseModelJson, requestJson } from '../transport.js';
import { isLocalTestMode, isLocalTestTarget, readCapped } from '../../ssrf.js';

const LABEL = 'Self-hosted model';

// How the Worker reaches a self-hosted, OpenAI-compatible model server.
//
// Production: ONLY through a Cloudflare binding named AI_COMPAT_VPC (a Workers
// VPC service that points at the model server through a Cloudflare Tunnel).
// Requests then travel inside Cloudflare to the one target registered for
// that service: there is no public DNS lookup to rebind and no public
// endpoint to impersonate. A Worker cannot pin fetch() to a checked IP
// address, so a public hostname would be only as trustworthy as whoever
// controls its DNS (a DNS change could send testimonies, photographs and the
// endpoint key to another server with a valid certificate). Public URLs are
// therefore not used in production at all.
//
// Local tests: http://127.0.0.1 or localhost through AI_COMPAT_BASE_URL, only
// in local test mode, which itself requires a local Supabase (ssrf.js), so it
// can never be switched on against the hosted project.
export function compatTransport(env) {
  const binding = env.AI_COMPAT_VPC;
  if (binding && typeof binding.fetch === 'function') {
    const base = bindingBase(env.AI_COMPAT_VPC_BASE_URL);
    if (!base) return null;
    return { base, via: 'binding', fetcher: (url, init) => binding.fetch(url, init) };
  }
  if (env.AI_COMPAT_BASE_URL && isLocalTestMode(env)) {
    let url;
    try { url = new URL(String(env.AI_COMPAT_BASE_URL).trim()); } catch { return null; }
    if (!isLocalTestTarget(url, env) || url.username || url.password || url.search || url.hash) return null;
    return { base: url.toString().replace(/\/$/, ''), via: 'local', fetcher: (u, init) => fetch(u, init) };
  }
  return null;
}

// The URL path used through the binding. Its host only names the service
// inside the private network (the binding decides where traffic goes), but
// it must still be a plain http(s) URL with no credentials, query or fragment.
function bindingBase(raw) {
  if (!raw) return null;
  let url;
  try { url = new URL(String(raw).trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  return url.toString().replace(/\/$/, '');
}

function headers(env) {
  return env.AI_COMPAT_API_KEY ? { authorization: 'Bearer ' + env.AI_COMPAT_API_KEY } : {};
}

function classify(status, data) {
  const code = data?.error?.code || data?.error?.type;
  if (status === 401 || status === 403) return { kind: 'auth', message: 'The self-hosted model server refused the server credentials. An administrator must check AI_COMPAT_API_KEY.' };
  if (status === 402 || code === 'insufficient_quota') return { kind: 'quota', message: 'The self-hosted model server reports its quota is used up.' };
  if (status === 404) return { kind: 'not_found', message: 'The configured self-hosted model is not available on the server.' };
  if (status === 429) return { kind: 'rate_limited', message: 'The self-hosted model server is busy. Wait a few minutes and try again.' };
  if (status === 408 || status === 409 || status >= 500) return { kind: 'unavailable', message: 'The self-hosted model server is temporarily unavailable (' + status + ').' };
  return { kind: 'bad_request', message: 'The self-hosted model rejected the request: ' + String(data?.error?.message || status).slice(0, 300) };
}

// How to ask for JSON. json_schema needs a server that supports structured
// outputs (recent Ollama, vLLM, LM Studio); json_object and none fall back to
// describing the schema in the instructions. Output is checked either way.
function jsonMode(env) {
  const mode = String(env.AI_COMPAT_JSON_MODE || 'json_schema');
  return ['json_schema', 'json_object', 'none'].includes(mode) ? mode : 'json_schema';
}

export const compatibleProvider = {
  id: 'compatible',
  label: LABEL,
  secrets: ['the AI_COMPAT_VPC binding and AI_COMPAT_VPC_BASE_URL'],
  configured: (env) => Boolean(compatTransport(env)),
  supportsImages: (env) => env.AI_COMPAT_VISION === 'true',
  // Shown in Admin's status check when a public URL was configured: it is
  // ignored in production rather than silently trusted.
  notice: (env) => (env.AI_COMPAT_BASE_URL && !compatTransport(env)
    ? 'AI_COMPAT_BASE_URL is ignored outside local tests. Connect the model server through a Cloudflare Tunnel and the AI_COMPAT_VPC binding.'
    : null),

  async generate(env, model, req, { timeoutMs, sleepFn, retries } = {}) {
    const transport = compatTransport(env);
    if (!transport) throw aiError('not_configured', 'The self-hosted model is not configured.');
    const mode = jsonMode(env);
    const system = mode === 'json_schema'
      ? req.instructions
      : req.instructions + '\nReply with one JSON object only, no other text, matching this JSON Schema:\n' + JSON.stringify(req.schema);
    const user = req.image
      ? [{ type: 'text', text: req.text }, { type: 'image_url', image_url: { url: dataUrl(req.image) } }]
      : req.text;
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: req.maxOutputTokens,
      stream: false,
    };
    if (mode === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } };
    if (mode === 'json_object') body.response_format = { type: 'json_object' };

    const { data } = await requestJson({
      url: transport.base + '/chat/completions', headers: headers(env), body, fetcher: transport.fetcher,
      label: LABEL, classify, timeoutMs, sleepFn, retries,
    });
    const choice = data.choices?.[0];
    if (choice?.message?.refusal) throw aiError('refusal', 'The AI model declined this request. Review the material and try again.');
    if (choice?.finish_reason === 'length') throw aiError('incomplete', 'The AI response was cut off before it finished. Try a shorter brief or try again.');
    return {
      data: parseModelJson(choice?.message?.content, LABEL),
      usage: { input_tokens: data.usage?.prompt_tokens ?? null, output_tokens: data.usage?.completion_tokens ?? null },
    };
  },

  async checkModel(env, model) {
    const transport = compatTransport(env);
    const response = await transport.fetcher(transport.base + '/models', { headers: headers(env), signal: AbortSignal.timeout(15000), redirect: 'manual' });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return response.status; }
    const raw = await readCapped(response, MAX_AI_RESPONSE_BYTES).catch(() => null);
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
    return (data.data || []).some((item) => item.id === model) ? 200 : 404;
  },
};
