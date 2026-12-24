import { HttpError, requiredEnv } from './http.js';
import { decryptApiKey } from './crypto.js';
import { serviceRpc, supabaseRequest } from './supabase.js';
import { checkOutboundTarget, readCapped, safeDeliveryFetch } from './ssrf.js';

export const MAX_DELIVERY_ATTEMPTS = 8;

// Wait before the next retry: 5 min, 10 min, 20 min ... capped at 6 hours.
export function retryDelayMs(attempt) {
  const step = Math.max(Number(attempt) || 1, 1) - 1;
  return Math.min(5 * 60 * 1000 * 2 ** step, 6 * 60 * 60 * 1000);
}

// Relative media paths in payloads become absolute when the Worker's public
// URL is known (PUBLIC_API_BASE_URL), so partner websites can load them.
export function absolutizePayload(payload, env) {
  const base = String(env.PUBLIC_API_BASE_URL || '').replace(/\/$/, '');
  if (!base || !payload || typeof payload !== 'object') return payload;
  const fix = (path) => (typeof path === 'string' && path.startsWith('/api/') ? base + path : path);
  return {
    ...payload,
    cover_image_path: fix(payload.cover_image_path),
    chapters: Array.isArray(payload.chapters)
      ? payload.chapters.map((chapter) => ({ ...chapter, media_path: fix(chapter.media_path) }))
      : payload.chapters,
  };
}

async function markRow(env, table, id, patch) {
  await supabaseRequest(env, table + '?id=eq.' + id, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(patch),
  });
}

function failurePatch(attempts, error) {
  return {
    delivery_status: attempts >= MAX_DELIVERY_ATTEMPTS ? 'DEAD' : 'FAILED',
    locked_at: null,
    next_attempt_at: new Date(Date.now() + retryDelayMs(attempts)).toISOString(),
    last_error: String(error.message || error).slice(0, 1000),
  };
}

// What a website receives for one queue row, by its event format.
// 'legacy' websites (registered before Stage 5) keep the original event name
// for published stories and cannot receive unpublish notices.
export function websiteMessage(item, format) {
  const event = item.event_type || 'story.published';
  if (format !== 'legacy') return { event };
  if (event === 'story.unpublished') {
    return { event, skip: 'Not sent: this website uses the legacy event format, which has no unpublish event. Switch it to v2 once it supports story.unpublished.' };
  }
  return { event: 'story.created' };
}

// Partner websites. The database claims due rows (published stories or
// unpublish notices, active integrations only), marks them SENDING and
// increments attempt_count (see claim_website_deliveries).
export async function deliverWebsiteStories(env, limit = 10) {
  const claimed = await serviceRpc(env, 'claim_website_deliveries', {
    p_limit: Math.min(Math.max(Number(limit) || 10, 1), 25),
    p_max_attempts: MAX_DELIVERY_ATTEMPTS,
  });
  const results = [];
  for (const item of claimed || []) {
    const integrations = await supabaseRequest(env,
      'website_integrations?select=id,site_name,endpoint_url,api_key_encrypted,event_format&id=eq.' + item.integration_id + '&is_active=eq.true&revoked_at=is.null&limit=1');
    const integration = integrations?.[0];
    if (!integration) {
      await markRow(env, 'website_delivery_queue', item.id, { delivery_status: 'FAILED', locked_at: null, last_error: 'Integration inactive.' });
      continue;
    }
    const message = websiteMessage(item, integration.event_format);
    const event = message.event;
    if (message.skip) {
      await markRow(env, 'website_delivery_queue', item.id, { delivery_status: 'SKIPPED', locked_at: null, last_error: message.skip });
      results.push({ delivery_id: item.id, website: integration.site_name, event, status: 'SKIPPED' });
      continue;
    }
    try {
      // URL rules and DNS are re-checked before every delivery.
      await checkOutboundTarget(integration.endpoint_url, env);
      const apiKey = await decryptApiKey(env, integration.api_key_encrypted);
      const response = await safeDeliveryFetch(integration.endpoint_url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'x-gdof-event': event,
          // Same row and revision = same message: destinations can drop repeats.
          'idempotency-key': item.id + ':' + (item.revision || 1),
        },
        body: JSON.stringify({
          event,
          delivery_id: item.id,
          revision: item.revision || 1,
          story: absolutizePayload(item.payload, env),
        }),
      });
      // The destination's response text is never stored: only its status.
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Destination responded ' + response.status + '.');
      }
      const responseText = await readCapped(response);
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch { /* not JSON */ }
      await markRow(env, 'website_delivery_queue', item.id, {
        delivery_status: 'DELIVERED',
        destination_story_id: result?.story_id || result?.id || null,
        delivered_at: new Date().toISOString(),
        locked_at: null,
        last_error: null,
      });
      results.push({ delivery_id: item.id, website: integration.site_name, event, status: 'DELIVERED' });
    } catch (error) {
      const patch = failurePatch(Number(item.attempt_count) || 1, error);
      await markRow(env, 'website_delivery_queue', item.id, patch);
      results.push({ delivery_id: item.id, website: integration.site_name, event, status: patch.delivery_status, error: patch.last_error });
    }
  }
  return { processed: results.length, results };
}

// Legacy main-site delivery (MAIN_SITE_INGEST_URL). Published stories only,
// same retry, backoff and DEAD rules as website deliveries.
export async function deliverLegacy(env, limit = 10) {
  requiredEnv(env, ['MAIN_SITE_INGEST_URL', 'MAIN_SITE_INGEST_SECRET']);
  const claimed = await serviceRpc(env, 'claim_legacy_deliveries', {
    p_limit: Math.min(Math.max(Number(limit) || 10, 1), 25),
    p_max_attempts: MAX_DELIVERY_ATTEMPTS,
  });
  const results = [];
  for (const item of claimed || []) {
    try {
      await checkOutboundTarget(env.MAIN_SITE_INGEST_URL, env);
      const response = await safeDeliveryFetch(env.MAIN_SITE_INGEST_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-gdof-delivery-secret': env.MAIN_SITE_INGEST_SECRET,
          'idempotency-key': item.id,
        },
        body: JSON.stringify(absolutizePayload(item.payload, env)),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error('Main website responded ' + response.status + '.');
      }
      const responseText = await readCapped(response);
      let result = {};
      try { result = responseText ? JSON.parse(responseText) : {}; } catch { /* not JSON */ }
      await markRow(env, 'story_delivery_queue', item.id, {
        delivery_status: 'DELIVERED',
        main_site_story_id: result?.story_id || result?.id || null,
        delivered_at: new Date().toISOString(),
        locked_at: null,
        last_error: null,
      });
      results.push({ queue_id: item.id, status: 'DELIVERED' });
    } catch (error) {
      const patch = failurePatch(Number(item.attempt_count) || 1, error);
      await markRow(env, 'story_delivery_queue', item.id, patch);
      results.push({ queue_id: item.id, status: patch.delivery_status, error: patch.last_error });
    }
  }
  return { processed: results.length, results };
}

export async function publishDueStories(env) {
  return (await serviceRpc(env, 'publish_due_stories', { p_limit: 20 })) || [];
}

export function deliverySummary(result) {
  const results = result?.results || [];
  return {
    processed: results.length,
    delivered: results.filter((r) => r.status === 'DELIVERED').length,
    failed: results.filter((r) => r.status !== 'DELIVERED').length,
  };
}

// Cron: scheduled publications first (so they are delivered in the same run),
// then website deliveries, then the legacy main site if it is configured.
// One failing step never stops the others.
export async function runScheduledWork(env) {
  const report = {};
  try { report.published = await publishDueStories(env); } catch (error) {
    console.error('Scheduled publication failed:', error.message); report.published_error = error.message;
  }
  try { report.websites = deliverySummary(await deliverWebsiteStories(env, 10)); } catch (error) {
    console.error('Website delivery failed:', error.message); report.websites_error = error.message;
  }
  if (env.MAIN_SITE_INGEST_URL && env.MAIN_SITE_INGEST_SECRET) {
    try { report.legacy = deliverySummary(await deliverLegacy(env, 10)); } catch (error) {
      console.error('Legacy delivery failed:', error.message); report.legacy_error = error.message;
    }
  }
  return report;
}

export function assertLegacyConfigured(env) {
  if (!env.MAIN_SITE_INGEST_URL || !env.MAIN_SITE_INGEST_SECRET) {
    throw new HttpError(503, 'Main-site delivery is not configured (MAIN_SITE_INGEST_URL, MAIN_SITE_INGEST_SECRET).');
  }
}
