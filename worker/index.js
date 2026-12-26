// GDOF Story Engine API (Cloudflare Worker).
// Routing only; the work is done in worker/lib/*. Every permission that
// concerns stories or media is enforced by PostgreSQL functions.
import { HttpError, clientIp, errorResponse, json, readJson } from './lib/http.js';
import { corsHeaders, withCors } from './lib/cors.js';
import { authenticateAdmin, recordAdminAction } from './lib/auth.js';
import { enforceRateLimit } from './lib/ratelimit.js';
import { checkAiServices, generateStory } from './lib/stories.js';
import {
  assertLegacyConfigured, deliverLegacy, deliverWebsiteStories, deliverySummary,
  publishDueStories, runScheduledWork,
} from './lib/delivery.js';
import {
  checkIntegrations, createPartnerKey, createWebsiteIntegration, listPartnerKeys,
  listWebsiteIntegrations, queuePublishedStories, revokePartnerKey, setIntegrationFormat, revokeWebsiteIntegration,
} from './lib/integrations.js';
import { listPublishedStories } from './lib/partnerApi.js';
import {
  mediaPreviewUrl, removeStoryMedia, servePublicMedia, suggestMediaCaption, uploadStoryMedia,
} from './lib/media.js';

// This is the Worker's entry module: the Workers runtime treats every named
// export here as an entrypoint and refuses to start if one is not a handler.
// Export only the default handler object from this file.
const API_VERSION = '1.1.0';

// PUBLIC_SITE_ONLY="true" (set by wrangler.preview.toml) turns this Worker into
// a read-only public preview: no admin, editor, generation, media-changing or
// delivery routes, and the scheduled handler does nothing. Only GET/HEAD API
// requests (health, public media, partner reads) are answered.
const isPublicSiteOnly = (env) => env?.PUBLIC_SITE_ONLY === 'true';

async function runGenerate(env, request, actor, body) {
  await enforceRateLimit(env, 'generate', actor.actor_id || clientIp(request));
  const result = await generateStory(env, body);
  await recordAdminAction(env, actor, 'generate_story', result.story?.id, { mode: result.story?.generation_mode || null });
  return json({ message: 'Draft generated and queued for editorial review.', ...result }, 201);
}

const MANAGE_ACTIONS = {
  generate_now: (ctx) => runGenerate(ctx.env, ctx.request, ctx.actor, ctx.body),
  create_key: async ({ env, body, actor }) => json({
    message: 'Partner API key created. Copy it now; it cannot be retrieved later.',
    ...(await createPartnerKey(env, body.client_name, actor)),
  }, 201),
  list_keys: async ({ env }) => json({ keys: await listPartnerKeys(env) }),
  revoke_key: async ({ env, body, actor }) => json({ message: 'Partner API key revoked.', key: await revokePartnerKey(env, body.key_id, actor) }),
  create_integration: async ({ env, body, actor }) => json({
    message: 'Website integration created. Copy the API key now; it cannot be retrieved later.',
    ...(await createWebsiteIntegration(env, body.site_name, body.endpoint_url, actor)),
  }, 201),
  list_integrations: async ({ env }) => json({ integrations: await listWebsiteIntegrations(env) }),
  check_integrations: async ({ env }) => json({ integrations: await checkIntegrations(env) }),
  revoke_integration: async ({ env, body, actor }) => json({
    message: 'Website integration revoked.',
    integration: await revokeWebsiteIntegration(env, body.integration_id, actor),
  }),
  check_ai_services: async ({ env }) => json(await checkAiServices(env)),
  set_integration_format: async ({ env, body, actor }) => json({
    message: 'Event format updated.',
    integration: await setIntegrationFormat(env, body.integration_id, body.event_format, actor),
  }),
  queue_published: async ({ env, body, actor }) => {
    const queued = await queuePublishedStories(env, body.integration_id, actor);
    return json({ message: queued + ' published stor' + (queued === 1 ? 'y' : 'ies') + ' queued for this website.', queued });
  },
  deliver_websites: async ({ env, body, actor }) => {
    const result = await deliverWebsiteStories(env, Number(body.limit || 10));
    await recordAdminAction(env, actor, 'deliver_websites', null, deliverySummary(result));
    return json(result);
  },
  publish_due: async ({ env }) => json({ results: await publishDueStories(env) }),
  add_webhook: async ({ env, body, actor }) => {
    await recordAdminAction(env, actor, 'add_webhook_refused', null, { target_url: String(body.target_url || '').slice(0, 500) });
    return json({ error: 'Partner webhooks are deprecated and no longer accepted. Use a website integration instead.' }, 410);
  },
};

async function handleManage(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  const body = await readJson(request);
  if (!body || typeof body.action !== 'string') return json({ error: 'A valid action is required.' }, 400);
  const handler = Object.hasOwn(MANAGE_ACTIONS, body.action) ? MANAGE_ACTIONS[body.action] : null;
  if (!handler) return json({ error: 'Unsupported admin action.' }, 400);
  return handler({ env, request, body, actor: auth.actor });
}

async function handleGenerate(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  return runGenerate(env, request, auth.actor, (await readJson(request)) || {});
}

async function handleDeliver(request, env) {
  const auth = await authenticateAdmin(request, env);
  if (auth.response) return auth.response;
  assertLegacyConfigured(env);
  const body = (await readJson(request)) || {};
  const result = await deliverLegacy(env, Number(body.limit || 10));
  await recordAdminAction(env, auth.actor, 'deliver_legacy', null, deliverySummary(result));
  return json(result);
}

const ROUTES = [
  ['GET', '/api/v1/health', (_request, env) => json({
    ok: true, service: 'GDOF Story Engine API', version: API_VERSION,
    ...(isPublicSiteOnly(env) ? { mode: 'public-site-only' } : {}),
  })],
  ['GET', '/api/v1/stories', listPublishedStories],
  ['POST', '/api/v1/manage', handleManage],
  ['POST', '/api/v1/generate', handleGenerate],
  ['POST', '/api/v1/deliver', handleDeliver],
  ['POST', '/api/v1/media/upload', uploadStoryMedia],
  ['POST', '/api/v1/media/suggest', suggestMediaCaption],
  ['POST', '/api/v1/media/preview-url', mediaPreviewUrl],
  ['POST', '/api/v1/media/remove', removeStoryMedia],
];

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (isPublicSiteOnly(env) && request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'This is a read-only public preview. Staff and delivery features are switched off here.' }, 503);
  }
  const match = ROUTES.find(([method, path]) => method === request.method && path === url.pathname);
  if (match) return match[2](request, env, ctx);
  if (url.pathname.startsWith('/api/v1/media/') && (request.method === 'GET' || request.method === 'HEAD')) {
    return servePublicMedia(request, env, ctx);
  }
  if (ROUTES.some(([, path]) => path === url.pathname)) return json({ error: 'Method not allowed' }, 405);
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    let response;
    try {
      response = await route(request, env, ctx);
    } catch (error) {
      response = errorResponse(error);
      if (!(error instanceof HttpError)) console.error('Unhandled error on', new URL(request.url).pathname);
    }
    return withCors(response, request, env);
  },

  async scheduled(_controller, env, ctx) {
    if (isPublicSiteOnly(env)) { console.log('Scheduled run skipped: public-site-only preview.'); return; }
    const work = runScheduledWork(env).then((report) => console.log('Scheduled run:', JSON.stringify(report)));
    if (ctx?.waitUntil) ctx.waitUntil(work);
    await work;
  },
};
