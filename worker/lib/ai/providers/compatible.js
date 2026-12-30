import { aiError } from '../errors.js';
import { dataUrl, parseModelJson, requestJson } from '../transport.js';
import { checkOutboundUrl, isLocalTestTarget, resolvePublicAddresses } from '../../ssrf.js';

const LABEL = 'Self-hosted model';

// The endpoint is a Worker secret, never an admin form field, so it cannot be
// pointed at arbitrary addresses from the dashboard. It follows the same
// rules as partner-website endpoints (ssrf.js): HTTPS on the standard port, a
// public domain name (no IP address, no userinfo, no wildcard-DNS domain).
// Plain HTTP to 127.0.0.1 is accepted only in local test mode, which itself
// requires a local Supabase.
export function compatBase(env) {
  const raw = String(env.AI_COMPAT_BASE_URL || '').trim();
  if (!raw) return null;
  let url;
  try { url = checkOutboundUrl(raw, env); } catch { return null; }
  if (url.search || url.hash) return null;
  return url.toString().replace(/\/$/, '');
}

// Before each use: the domain must resolve only to public addresses, so a
// DNS change cannot turn the endpoint into a path to an internal network.
async function assertPublicEndpoint(env) {
  const base = compatBase(env);
  const url = new URL(base);
  if (isLocalTestTarget(url, env)) return base;
  try {
    await resolvePublicAddresses(url.hostname.replace(/\.$/, ''), env);
  } catch {
    throw aiError('misconfigured', 'The self-hosted model endpoint does not resolve to a public address. An administrator must check AI_COMPAT_BASE_URL.');
  }
  return base;
}

function headers(env) {
  const result = {};
  if (env.AI_COMPAT_API_KEY) result.authorization = 'Bearer ' + env.AI_COMPAT_API_KEY;
  // Cloudflare Access service token, for an endpoint published through Cloudflare Tunnel.
  if (env.AI_COMPAT_ACCESS_CLIENT_ID && env.AI_COMPAT_ACCESS_CLIENT_SECRET) {
    result['cf-access-client-id'] = env.AI_COMPAT_ACCESS_CLIENT_ID;
    result['cf-access-client-secret'] = env.AI_COMPAT_ACCESS_CLIENT_SECRET;
  }
  return result;
}

function classify(status, data) {
  const code = data?.error?.code || data?.error?.type;
  if (status === 401 || status === 403) return { kind: 'auth', message: 'The self-hosted model endpoint refused the server credentials. An administrator must check AI_COMPAT_API_KEY or the Access token.' };
  if (status === 402 || code === 'insufficient_quota') return { kind: 'quota', message: 'The self-hosted model endpoint reports its quota is used up.' };
  if (status === 404) return { kind: 'not_found', message: 'The configured self-hosted model is not available on the endpoint.' };
  if (status === 429) return { kind: 'rate_limited', message: 'The self-hosted model endpoint is busy. Wait a few minutes and try again.' };
  if (status === 408 || status === 409 || status >= 500) return { kind: 'unavailable', message: 'The self-hosted model endpoint is temporarily unavailable (' + status + ').' };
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
  secrets: ['AI_COMPAT_BASE_URL'],
  configured: (env) => Boolean(compatBase(env)),
  supportsImages: (env) => env.AI_COMPAT_VISION === 'true',

  async generate(env, model, req, { timeoutMs, sleepFn, retries } = {}) {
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

    const endpoint = await assertPublicEndpoint(env);
    const { data } = await requestJson({
      url: endpoint + '/chat/completions', headers: headers(env), body,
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
    const endpoint = await assertPublicEndpoint(env);
    const response = await fetch(endpoint + '/models', { headers: headers(env), signal: AbortSignal.timeout(15000), redirect: 'manual' });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); return response.status; }
    const data = await response.json().catch(() => ({}));
    return (data.data || []).some((item) => item.id === model) ? 200 : 404;
  },
};
