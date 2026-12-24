import { HttpError, UUID_RE, text } from './http.js';
import { encryptApiKey, randomApiKey, sha256 } from './crypto.js';
import { serviceRpc, supabaseRequest } from './supabase.js';
import { checkOutboundTarget } from './ssrf.js';

// URL rule violations are the caller's mistake: 400 with the reason.
async function checkEndpoint(url, env) {
  try {
    return await checkOutboundTarget(url, env);
  } catch (error) {
    throw new HttpError(400, error.message);
  }
}

export async function createWebsiteIntegration(env, siteName, endpointUrl, actor) {
  const name = text(siteName, 120);
  if (!name) throw new HttpError(400, 'site_name is required.');
  const parsed = await checkEndpoint(endpointUrl, env);
  const apiKey = randomApiKey();
  const integration = await serviceRpc(env, 'admin_create_integration', {
    p_site_name: name,
    p_endpoint_url: parsed.toString(),
    p_key_hash: await sha256(apiKey),
    p_key_prefix: apiKey.slice(0, 18),
    p_key_encrypted: await encryptApiKey(env, apiKey),
    p_actor: actor,
  });
  return { api_key: apiKey, integration };
}

export async function listWebsiteIntegrations(env) {
  return await supabaseRequest(env,
    'website_integrations?select=id,site_name,endpoint_url,api_key_prefix,is_active,event_format,created_at,revoked_at&order=created_at.desc');
}

export async function revokeWebsiteIntegration(env, id, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, 'A valid integration ID is required.');
  return await serviceRpc(env, 'admin_revoke_integration', { p_id: id, p_actor: actor });
}

// 'legacy': published stories are labelled story.created (the original
// event) and unpublish notices are skipped. 'v2': story.published and
// story.unpublished.
export const EVENT_FORMATS = ['legacy', 'v2'];

export async function setIntegrationFormat(env, id, format, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, 'A valid integration ID is required.');
  if (!EVENT_FORMATS.includes(format)) throw new HttpError(400, 'event_format must be legacy or v2.');
  return await serviceRpc(env, 'admin_set_integration_format', { p_id: id, p_format: format, p_actor: actor });
}

export async function queuePublishedStories(env, id, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, 'A valid integration ID is required.');
  return await serviceRpc(env, 'admin_queue_published_stories', { p_integration_id: id, p_actor: actor });
}

// Checks every active integration's URL (rules + DNS) without sending
// anything, and reports recent failed or dead deliveries plus pending ones.
export async function checkIntegrations(env) {
  const integrations = await supabaseRequest(env,
    'website_integrations?select=id,site_name,endpoint_url,event_format&is_active=eq.true&revoked_at=is.null&order=created_at.desc');
  const rows = await supabaseRequest(env,
    'website_delivery_queue?select=integration_id,delivery_status,event_type,last_error&delivery_status=in.(PENDING,FAILED,DEAD)&order=next_attempt_at.desc&limit=2000');
  const results = [];
  for (const integration of integrations || []) {
    let urlOk = true;
    let problem = null;
    try { await checkOutboundTarget(integration.endpoint_url, env); } catch (error) { urlOk = false; problem = error.message; }
    const mine = (rows || []).filter((row) => row.integration_id === integration.id);
    results.push({
      id: integration.id,
      site_name: integration.site_name,
      endpoint_url: integration.endpoint_url,
      event_format: integration.event_format,
      url_ok: urlOk,
      problem,
      pending: mine.filter((row) => row.delivery_status === 'PENDING' && row.event_type !== 'story.created').length,
      failed: mine.filter((row) => row.delivery_status === 'FAILED').length,
      dead: mine.filter((row) => row.delivery_status === 'DEAD').length,
      last_error: mine.find((row) => row.last_error)?.last_error || null,
    });
  }
  return results;
}

export async function createPartnerKey(env, clientName, actor) {
  const name = text(clientName, 120);
  if (!name) throw new HttpError(400, 'client_name is required.');
  const apiKey = randomApiKey();
  const record = await serviceRpc(env, 'admin_create_api_key', {
    p_client_name: name,
    p_key_hash: await sha256(apiKey),
    p_key_prefix: apiKey.slice(0, 18),
    p_actor: actor,
  });
  return { api_key: apiKey, record };
}

export async function listPartnerKeys(env) {
  return await supabaseRequest(env, 'api_keys?select=id,client_name,key_prefix,created_at,revoked_at&order=created_at.desc');
}

export async function revokePartnerKey(env, id, actor) {
  if (!id || !UUID_RE.test(String(id))) throw new HttpError(400, 'A valid key ID is required.');
  return await serviceRpc(env, 'admin_revoke_api_key', { p_id: id, p_actor: actor });
}
