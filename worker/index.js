// GDOF Story Engine API (Cloudflare Worker).
// Routing only; the work is done in worker/lib/*. Every permission that
// concerns stories or media is enforced by PostgreSQL functions.
import { HttpError, clientIp, errorResponse, json, readJson } from './lib/http.js';
import { corsHeaders, withCors } from './lib/cors.js';
import { authenticateAdmin, recordAdminAction } from './lib/auth.js';
import { enforceRateLimit } from './lib/ratelimit.js';
import { checkAiServices, generateStory } from './lib/stories.js';
import { serviceRpc } from './lib/supabase.js';
import { CATEGORIES } from '../shared/categories.js';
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

async function runGenerate(env, request, actor, body) {
  await enforceRateLimit(env, 'generate', actor.actor_id || clientIp(request));
  const { ai, ...result } = await generateStory(env, body);
  // Which provider and model wrote the draft is kept internal: it goes to the
  // admin-only audit log and is not part of the response or any story payload.
  await recordAdminAction(env, actor, 'generate_story', result.story?.id, {
    mode: result.story?.generation_mode || null,
    ai_provider: ai?.provider || null,
    ai_model: ai?.model || null,
    ai_fallback: Boolean(ai?.fallback_used),
  });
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
  ['GET', '/api/v1/health', () => json({ ok: true, service: 'GDOF Story Engine API', version: API_VERSION })],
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
    const work = (async () => {
      const report = await runScheduledWork(env);
      try {
        const slots = await serviceRpc(env, 'claim_story_generation_slot');
        const slot = Array.isArray(slots) ? slots[0] : null;
        if (slot?.category_slug) {
          const category = CATEGORIES.find((item) => item.slug === slot.category_slug);
          if (!category) throw new Error('Scheduler returned an unsupported category.');
          const result = await generateStory(env, {
            generation_mode: 'research',
            category_slug: category.slug,
            research_query: category.name + ' humanitarian development programme evidence reports',
          });
          const story = result.story;
          if (!story?.id) throw new Error('The generator did not return a saved story.');
          if (!env.MAIN_SITE_INGEST_URL || !env.GDOF_STORY_ENGINE_API_KEY) {
            report.automatic_draft = { status: 'created_in_engine_only', slot: slot.slot_number, category: category.slug, story_id: story.id, delivery: 'Main-site intake secrets are not configured.' };
          } else {
            const endpoint = new URL(env.MAIN_SITE_INGEST_URL);
            if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'globaldevelopmentopportunityfoundation.org' || endpoint.pathname !== '/api/story-ingest') {
              throw new Error('MAIN_SITE_INGEST_URL must be the HTTPS GDOF main-site /api/story-ingest endpoint.');
            }
            const response = await fetch(endpoint.toString(), {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-api-key': env.GDOF_STORY_ENGINE_API_KEY,
                'idempotency-key': story.id,
              },
              body: JSON.stringify({
                event: 'story.created',
                delivery_id: story.id,
                story: {
                  id: story.id,
                  category_slug: story.category_slug,
                  title: story.title,
                  summary: story.summary,
                  full_story: story.full_story,
                  media: story.media || [],
                  external_reference_url: story.external_reference_url || null,
                  source_notes: story.source_notes || null,
                  verification_notes: story.verification_notes || null,
                  evidence_status: 'SOURCE_REVIEW_REQUIRED',
                },
              }),
              signal: AbortSignal.timeout(20000),
            });
            const responseText = await response.text();
            if (!response.ok) throw new Error('Main GDOF website intake responded ' + response.status + '.');
            let receipt = {};
            try { receipt = responseText ? JSON.parse(responseText) : {}; } catch {}
            report.automatic_draft = { status: 'created_and_delivered', slot: slot.slot_number, category: category.slug, story_id: story.id, main_site_story_id: receipt.story_id || null, approval_status: receipt.status || 'PENDING_APPROVAL' };
          }
        } else {
          report.automatic_draft = { status: 'not_due' };
        }
      } catch (error) {
        report.automatic_draft = { status: 'failed', error: String(error.message || error).slice(0, 300) };
        console.error('Automatic story generation failed:', error.message);
      }
      console.log('Scheduled run:', JSON.stringify(report));
    })();
    if (ctx?.waitUntil) ctx.waitUntil(work);
    await work;
  },
};
