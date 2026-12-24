import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import { encryptApiKey } from '../../worker/lib/crypto.js';
import { MP4, JPEG, PNG, TEST_ENV, fakeJwt, installFetch, jsonResponse, request } from '../helpers/fakeFetch.js';

afterEach(() => vi.unstubAllGlobals());

const STORY_ID = '22222222-2222-4222-8222-222222222222';
const MEDIA_ID = '33333333-3333-4333-8333-333333333333';
const env = { ...TEST_ENV };
const call = (req, e = env) => worker.fetch(req, e, { waitUntil: () => {} });
const editorToken = fakeJwt();

function uploadForm(bytes, type, name = 'photo.jpg', extra = {}) {
  const form = new FormData();
  form.append('story_id', STORY_ID);
  form.append('file', new File([bytes], name, { type }));
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return form;
}

describe('routing', () => {
  it('serves health with open CORS', async () => {
    installFetch();
    const res = await call(request('/api/v1/health', { headers: { origin: 'https://any.example' } }));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('returns 404 for unknown paths and 405 for wrong methods', async () => {
    installFetch();
    expect((await call(request('/api/v1/nope'))).status).toBe(404);
    expect((await call(request('/api/v1/manage'))).status).toBe(405);
  });

  it('answers preflight requests', async () => {
    const res = await call(request('/api/v1/manage', { method: 'OPTIONS', headers: { origin: 'https://admin.example.org' } }));
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://admin.example.org');
  });
});

describe('/api/v1/manage', () => {
  it('requires authentication', async () => {
    installFetch();
    const res = await call(request('/api/v1/manage', { method: 'POST', json: { action: 'list_keys' } }));
    expect(res.status).toBe(401);
  });

  it('refuses signed-in users who are not admins', async () => {
    installFetch({ rpc: { admin_session_status: () => 'not_admin' } });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'list_keys' } }));
    expect(res.status).toBe(403);
  });

  it('refuses ended sessions and invalid tokens', async () => {
    installFetch({ rpc: { admin_session_status: () => 'no_session' } });
    expect((await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'list_keys' } }))).status).toBe(401);
    installFetch({ rpc: { admin_session_status: () => jsonResponse({ message: 'JWT expired' }, 401) } });
    expect((await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer x.y.z' }, json: { action: 'list_keys' } }))).status).toBe(401);
  });

  it('runs admin actions for admins and rejects unknown actions', async () => {
    installFetch({
      rpc: { admin_session_status: () => 'ok' },
      rest: (c) => (c.url.includes('/api_keys?') ? [{ id: 'k1', client_name: 'Partner' }] : undefined),
    });
    const ok = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'list_keys' } }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).keys).toHaveLength(1);
    const bad = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'constructor' } }));
    expect(bad.status).toBe(400);
  });

  it('switches a website event format through the audited database function', async () => {
    let args;
    installFetch({ rpc: { admin_session_status: () => 'ok', admin_set_integration_format: (b) => { args = b; return { id: args.p_id, event_format: 'v2', changed: true }; } } });
    const id = '66666666-6666-4666-8666-666666666666';
    const ok = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'set_integration_format', integration_id: id, event_format: 'v2' } }));
    expect(ok.status).toBe(200);
    expect(args).toMatchObject({ p_id: id, p_format: 'v2' });
    expect(args.p_actor).toBeTruthy();
    const bad = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'set_integration_format', integration_id: id, event_format: 'v3' } }));
    expect(bad.status).toBe(400);
  });

  it('returns 400 (not 500) for integration URL rule violations', async () => {
    installFetch({ rpc: { admin_session_status: () => 'ok' } });
    const res = await call(request('/api/v1/manage', {
      method: 'POST', headers: { authorization: 'Bearer ' + editorToken },
      json: { action: 'create_integration', site_name: 'Bad', endpoint_url: 'http://example.org/x' },
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/HTTPS/);
  });

  it('throttles the shared admin secret', async () => {
    installFetch({ rpc: { admin_secret_allowed: () => false } });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { 'x-admin-secret': 'guess' }, json: { action: 'list_keys' } }));
    expect(res.status).toBe(429);
  });

  it('generates a draft as PENDING_APPROVAL and audits it', async () => {
    let inserted;
    const audit = [];
    installFetch({
      rpc: {
        admin_session_status: () => 'ok',
        rate_limit_hit: () => true,
        admin_record_action: (body) => { audit.push(body); return null; },
      },
      rest: (c) => {
        if (c.method === 'POST' && c.url.includes('/stories?')) { inserted = c.json(); return [{ id: STORY_ID, ...inserted }]; }
        return undefined;
      },
      other: (c) => (c.url.endsWith('/responses')
        ? jsonResponse({ output_text: JSON.stringify({ category_slug: 'education-bursaries', title: 'Bursaries open doors', summary: 'S.', full_story: 'Story.', verification_notes: 'Check dates.' }) })
        : undefined),
    });
    const res = await call(request('/api/v1/manage', {
      method: 'POST', headers: { authorization: 'Bearer ' + editorToken },
      json: { action: 'generate_now', generation_mode: 'manual', brief: 'A verified bursary programme supported 12 students in 2026.', source_material: 'Signed programme report, 2026.' },
    }));
    expect(res.status).toBe(201);
    expect(inserted.status).toBe('PENDING_APPROVAL');
    expect(inserted.verification_notes).toBe('Check dates.');
    expect(audit[0].p_action).toBe('generate_story');
  });

  it('explains when the AI service is unavailable', async () => {
    installFetch({
      rpc: { admin_session_status: () => 'ok', rate_limit_hit: () => true },
      other: () => jsonResponse({ error: { message: 'bad key' } }, 401),
    });
    const res = await call(request('/api/v1/manage', {
      method: 'POST', headers: { authorization: 'Bearer ' + editorToken },
      json: { action: 'generate_now', generation_mode: 'manual', brief: 'A verified bursary programme supported 12 students in 2026.', source_material: 'Signed programme report, 2026.' },
    }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/OPENAI_API_KEY/);
  });

  it('explains an unapproved ReliefWeb application name', async () => {
    installFetch({
      rpc: { admin_session_status: () => 'ok' },
      other: (c) => (c.url.includes('reliefweb') ? jsonResponse({ error: 'forbidden' }, 403) : undefined),
    });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'generate_now', generation_mode: 'ai' } }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/RELIEFWEB_APPNAME/);
  });

  it('checks the AI services without exposing secrets', async () => {
    installFetch({
      rpc: { admin_session_status: () => 'ok' },
      other: (c) => {
        if (c.url.includes('/models/')) return new Response('{}', { status: 404 });
        if (c.url.includes('reliefweb')) return jsonResponse({ data: [] });
        return undefined;
      },
    });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'check_ai_services' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.openai.ok).toBe(false);
    expect(body.openai.message).toMatch(/not available/);
    expect(body.reliefweb.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain(env.OPENAI_API_KEY);
  });

  it('refuses bad reference URLs before calling the AI service', async () => {
    const calls = installFetch({ rpc: { admin_session_status: () => 'ok', rate_limit_hit: () => true } });
    const res = await call(request('/api/v1/manage', {
      method: 'POST', headers: { authorization: 'Bearer ' + editorToken },
      json: { action: 'generate_now', generation_mode: 'manual', brief: 'x'.repeat(40), source_material: 'y'.repeat(30), external_reference_url: 'javascript:alert(1)' },
    }));
    expect(res.status).toBe(400);
    expect(calls.some((c) => c.url.endsWith('/responses'))).toBe(false);
  });
});

describe('/api/v1/stories (partner API)', () => {
  it('requires a valid key', async () => {
    installFetch({ rest: () => [] });
    expect((await call(request('/api/v1/stories'))).status).toBe(401);
    expect((await call(request('/api/v1/stories', { headers: { 'x-api-key': 'nope' } }))).status).toBe(401);
  });

  it('returns only published stories and public columns', async () => {
    let storyQuery;
    installFetch({
      rpc: { rate_limit_hit: () => true },
      rest: (c) => {
        if (c.url.includes('/api_keys?')) return [{ id: 'k', client_name: 'Partner' }];
        if (c.url.includes('/stories?')) { storyQuery = new URL(c.url).searchParams; return [{ id: STORY_ID, title: 'T' }]; }
        return undefined;
      },
    });
    const res = await call(request('/api/v1/stories?limit=3&featured=true&q=water', { headers: { 'x-api-key': 'gdof_live_x' } }));
    expect(res.status).toBe(200);
    expect(storyQuery.get('status')).toBe('eq.PUBLISHED');
    expect(storyQuery.get('is_featured')).toBe('eq.true');
    expect(storyQuery.get('search_vector')).toBe('wfts(english).water');
    expect(storyQuery.get('select')).not.toMatch(/notes|consent|created_by|generation_mode/);
  });

  it('rate limits per key', async () => {
    installFetch({
      rpc: { rate_limit_hit: () => false },
      rest: (c) => (c.url.includes('/api_keys?') ? [{ id: 'k', client_name: 'P' }] : []),
    });
    const res = await call(request('/api/v1/stories', { headers: { 'x-api-key': 'gdof_live_x' } }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });

  it('returns no stories for unknown categories without querying them (backward compatible)', async () => {
    const urls = [];
    installFetch({ rpc: { rate_limit_hit: () => true }, rest: (c) => { urls.push(c.url); return c.url.includes('/api_keys?') ? [{ id: 'k', client_name: 'P' }] : [{ id: 'leak' }]; } });
    const res = await call(request('/api/v1/stories?category=x%26status%3Deq.DRAFT', { headers: { 'x-api-key': 'k' } }));
    expect(res.status).toBe(200);
    expect((await res.json()).stories).toEqual([]);
    expect(urls.some((u) => u.includes('/stories?'))).toBe(false);
  });
});

describe('media routes', () => {
  const editorRpc = { is_story_editor: () => true, rate_limit_hit: () => true };

  it('refuses non-editors', async () => {
    installFetch({ rpc: { is_story_editor: () => false } });
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(JPEG, 'image/jpeg') }));
    expect(res.status).toBe(403);
  });

  it('refuses files whose content does not match the declared type', async () => {
    installFetch({ rpc: editorRpc });
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(PNG, 'image/jpeg') }));
    expect(res.status).toBe(415);
  });

  it('refuses unsupported files', async () => {
    installFetch({ rpc: editorRpc });
    const svg = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(svg, 'image/svg+xml', 'x.svg') }));
    expect(res.status).toBe(415);
  });

  it('enforces the 5 MB image limit', async () => {
    installFetch({ rpc: editorRpc });
    const big = new Uint8Array(5 * 1024 * 1024 + 10);
    big.set(JPEG);
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(big, 'image/jpeg') }));
    expect(res.status).toBe(413);
  });

  it('uploads a video and registers it with the editor token', async () => {
    let stored;
    let registered;
    installFetch({
      rpc: { ...editorRpc, register_story_media: (body, c) => { registered = { body, auth: c.headers.get('authorization') }; return MEDIA_ID; } },
      storage: (c) => { stored = c; return jsonResponse({ Key: 'x' }); },
    });
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(MP4, 'video/mp4', 'clip.mp4') }));
    expect(res.status).toBe(201);
    expect(stored.url).toMatch(new RegExp('/storage/v1/object/story-media/' + STORY_ID + '/[0-9a-f-]+\\.mp4$'));
    expect(stored.headers.get('content-type')).toBe('video/mp4');
    expect(registered.body.p_mime_type).toBe('video/mp4');
    expect(registered.body.p_original_filename).toBe('clip.mp4');
    expect(registered.auth).toBe('Bearer ' + editorToken);
  });

  it('deletes the stored file when the database refuses the upload', async () => {
    const storageCalls = [];
    installFetch({
      rpc: { ...editorRpc, register_story_media: () => jsonResponse({ message: 'This story can only change while it is DRAFT' }, 409) },
      storage: (c) => { storageCalls.push(c.method); return jsonResponse({}); },
    });
    const res = await call(request('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, body: uploadForm(JPEG, 'image/jpeg') }));
    expect(res.status).toBe(409);
    expect(storageCalls).toEqual(['POST', 'DELETE']);
  });

  it('replaces media and deletes the old file', async () => {
    const storageCalls = [];
    installFetch({
      rpc: { ...editorRpc, register_story_media: () => MEDIA_ID, replace_story_media: () => STORY_ID + '/old.jpg' },
      storage: (c) => { storageCalls.push(c.method + ' ' + (c.body && c.method === 'DELETE' ? c.body : '')); return jsonResponse({}); },
    });
    const res = await call(request('/api/v1/media/upload', {
      method: 'POST', headers: { authorization: 'Bearer ' + editorToken },
      body: uploadForm(JPEG, 'image/jpeg', 'new.jpg', { replaces_media_id: '44444444-4444-4444-8444-444444444444' }),
    }));
    expect(res.status).toBe(201);
    expect(storageCalls[1]).toContain('old.jpg');
  });

  it('removes media through the database, then deletes the file', async () => {
    const order = [];
    installFetch({
      rpc: { ...editorRpc, remove_story_media: () => { order.push('db'); return STORY_ID + '/a.jpg'; } },
      storage: (c) => { order.push('storage ' + c.method); return jsonResponse({}); },
    });
    const res = await call(request('/api/v1/media/remove', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }));
    expect(res.status).toBe(200);
    expect(order).toEqual(['db', 'storage DELETE']);
  });

  it('refuses AI suggestions for videos before calling the AI service', async () => {
    const calls = installFetch({
      rpc: { ...editorRpc, get_media_file: () => [{ story_id: STORY_ID, storage_path: 'p.mp4', mime_type: 'video/mp4', media_status: 'PENDING', story_status: 'PENDING_APPROVAL' }] },
    });
    const res = await call(request('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }));
    expect(res.status).toBe(409);
    expect(calls.some((c) => c.url.includes('/responses'))).toBe(false);
  });

  it('saves an AI caption only as a suggestion', async () => {
    let saved;
    installFetch({
      rpc: {
        ...editorRpc,
        get_media_file: () => [{ story_id: STORY_ID, storage_path: STORY_ID + '/a.jpg', mime_type: 'image/jpeg', media_status: 'PENDING', story_status: 'PENDING_APPROVAL' }],
        save_media_ai_suggestion: (body) => { saved = body; return null; },
      },
      storage: () => new Response(JPEG),
      other: (c) => (c.url.endsWith('/responses') ? jsonResponse({ output_text: '{"caption":"Volunteers sort maize.","alt_text":"People sorting sacks."}' }) : undefined),
    });
    const res = await call(request('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }));
    expect(res.status).toBe(200);
    expect(saved).toEqual({ p_media_id: MEDIA_ID, p_caption: 'Volunteers sort maize.', p_alt_text: 'People sorting sacks.' });
  });

  it('serves only approved media of published stories', async () => {
    installFetch({ rpc: { rate_limit_hit: () => true, get_public_media: () => [] } });
    expect((await call(request('/api/v1/media/' + MEDIA_ID))).status).toBe(404);
    expect((await call(request('/api/v1/media/not-a-uuid'))).status).toBe(404);
  });

  it('streams public media with safe headers and passes Range through', async () => {
    let storageRange;
    installFetch({
      rpc: { rate_limit_hit: () => true, get_public_media: () => [{ storage_path: STORY_ID + '/v.mp4', mime_type: 'video/mp4' }] },
      storage: (c) => {
        storageRange = c.headers.get('range');
        return new Response(MP4.slice(0, 4), { status: 206, headers: { 'content-range': 'bytes 0-3/16', 'content-length': '4' } });
      },
    });
    const res = await call(request('/api/v1/media/' + MEDIA_ID, { headers: { range: 'bytes=0-3' } }));
    expect(res.status).toBe(206);
    expect(storageRange).toBe('bytes=0-3');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-range')).toBe('bytes 0-3/16');
  });
});

describe('scheduled delivery', () => {
  const ITEM = { id: '55555555-5555-4555-8555-555555555555', story_id: STORY_ID, integration_id: '66666666-6666-4666-8666-666666666666', payload: { id: STORY_ID, title: 'T', cover_image_path: '/api/v1/media/' + MEDIA_ID, chapters: [] }, attempt_count: 1, event_type: 'story.published', revision: 2 };

  async function setup(partnerResponse, attempt = 1, { format = 'v2', item = ITEM } = {}) {
    const encrypted = await encryptApiKey(env, 'partner-secret-key');
    const patches = [];
    let partnerCall;
    const order = [];
    installFetch({
      rpc: {
        publish_due_stories: () => { order.push('publish'); return []; },
        claim_website_deliveries: () => { order.push('claim'); return [{ ...item, attempt_count: attempt }]; },
      },
      rest: (c) => {
        if (c.url.includes('/website_integrations?')) return [{ id: ITEM.integration_id, site_name: 'Partner', endpoint_url: 'http://127.0.0.1:9/ingest', api_key_encrypted: encrypted, event_format: format }];
        if (c.method === 'PATCH') { patches.push(c.json()); return new Response(null, { status: 204 }); }
        return undefined;
      },
      other: (c) => { partnerCall = c; return partnerResponse(); },
    });
    await worker.scheduled({}, { ...env, PUBLIC_API_BASE_URL: 'https://api.gdof.org' }, { waitUntil: () => {} });
    return { patches, partnerCall, order };
  }

  it('publishes due stories, then delivers with event, revision and idempotency key', async () => {
    const { patches, partnerCall, order } = await setup(() => jsonResponse({ story_id: 'remote-1' }));
    expect(order).toEqual(['publish', 'claim']);
    expect(partnerCall.headers.get('x-gdof-event')).toBe('story.published');
    expect(partnerCall.headers.get('idempotency-key')).toBe(ITEM.id + ':2');
    expect(partnerCall.headers.get('x-api-key')).toBe('partner-secret-key');
    const body = partnerCall.json();
    expect(body.story.cover_image_path).toBe('https://api.gdof.org/api/v1/media/' + MEDIA_ID);
    expect(patches[0]).toMatchObject({ delivery_status: 'DELIVERED', destination_story_id: 'remote-1' });
  });

  it('records failures with backoff, never storing the response text', async () => {
    const { patches } = await setup(() => new Response('internal secret stack trace', { status: 500 }));
    expect(patches[0].delivery_status).toBe('FAILED');
    expect(patches[0].last_error).toBe('Destination responded 500.');
    expect(new Date(patches[0].next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60 * 1000);
  });

  it('labels published stories story.created for legacy-format websites', async () => {
    const { patches, partnerCall } = await setup(() => jsonResponse({ id: 'remote-2' }), 1, { format: 'legacy' });
    expect(partnerCall.headers.get('x-gdof-event')).toBe('story.created');
    expect(partnerCall.json().event).toBe('story.created');
    expect(partnerCall.json().story.title).toBe('T');
    expect(partnerCall.headers.get('idempotency-key')).toBe(ITEM.id + ':2');
    expect(patches[0]).toMatchObject({ delivery_status: 'DELIVERED' });
  });

  it('skips unpublish notices for legacy-format websites without calling them', async () => {
    const item = { ...ITEM, event_type: 'story.unpublished', payload: { id: STORY_ID, status: 'APPROVED' } };
    const { patches, partnerCall } = await setup(() => jsonResponse({}), 1, { format: 'legacy', item });
    expect(partnerCall).toBeUndefined();
    expect(patches[0].delivery_status).toBe('SKIPPED');
    expect(patches[0].last_error).toMatch(/legacy event format/);
  });

  it('sends unpublish notices to v2 websites', async () => {
    const item = { ...ITEM, event_type: 'story.unpublished', payload: { id: STORY_ID, status: 'APPROVED' } };
    const { partnerCall } = await setup(() => jsonResponse({}), 1, { item });
    expect(partnerCall.headers.get('x-gdof-event')).toBe('story.unpublished');
  });

  it('marks the last attempt DEAD and does not follow redirects', async () => {
    const { patches } = await setup(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }), 8);
    expect(patches[0].delivery_status).toBe('DEAD');
    expect(patches[0].last_error).toMatch(/redirect/);
  });
});
