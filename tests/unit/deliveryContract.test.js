// The exact message a partner website (the GDOF main site) receives.
// MAIN_SITE_INTEGRATION.md documents this contract; the main site's
// /api/story-ingest relies on it. Network and database calls are mocked.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = { claimed: [], integration: null, patches: [] };

vi.mock('../../worker/lib/supabase.js', () => ({
  serviceRpc: vi.fn(async () => db.claimed),
  supabaseRequest: vi.fn(async (_env, path, init) => {
    if (init?.method === 'PATCH') { db.patches.push({ path, body: JSON.parse(init.body) }); return null; }
    return db.integration ? [db.integration] : [];
  }),
}));
vi.mock('../../worker/lib/crypto.js', () => ({ decryptApiKey: vi.fn(async () => 'gdof_site_TESTKEY') }));
vi.mock('../../worker/lib/ssrf.js', () => ({
  checkOutboundTarget: vi.fn(async () => {}),
  readCapped: vi.fn(async (response) => response.text()),
  safeDeliveryFetch: vi.fn(),
}));

const { deliverWebsiteStories } = await import('../../worker/lib/delivery.js');
const { safeDeliveryFetch } = await import('../../worker/lib/ssrf.js');

// Every key story_public_payload() can produce (20261227000001).
const PUBLIC_STORY_KEYS = [
  'id', 'category_slug', 'title', 'summary', 'full_story', 'media', 'external_reference_url', 'status',
  'is_featured', 'published_at', 'featured_at', 'created_at', 'updated_at', 'cover_image_path', 'chapters',
];
const CHAPTER_KEYS = ['chapter_number', 'heading', 'body', 'media_path', 'media_type', 'caption', 'alt_text'];
const INTERNAL = ['source_notes', 'verification_notes', 'consent_notes', 'consent_confirmed', 'created_by',
  'generation_mode', 'reviewed_by', 'approved_by', 'review_comment', 'api_key'];

const STORY = {
  id: '11111111-1111-4111-8111-111111111111', category_slug: 'education-bursaries', title: 'T', summary: 'S',
  full_story: 'Body', media: [], external_reference_url: null, status: 'PUBLISHED', is_featured: true,
  published_at: '2026-12-20T10:00:00Z', featured_at: '2026-12-21T10:00:00Z', created_at: '2026-12-19T10:00:00Z',
  updated_at: '2026-12-21T10:00:00Z', cover_image_path: '/api/v1/media/22222222-2222-4222-8222-222222222222',
  chapters: [{ chapter_number: 1, heading: 'About', body: 'Text', media_path: '/api/v1/media/22222222-2222-4222-8222-222222222222',
    media_type: 'image/jpeg', caption: 'C', alt_text: 'A' }],
};
const ENV = { PUBLIC_API_BASE_URL: 'https://engine.globaldevelopmentopportunityfoundation.org' };
const row = (over = {}) => ({ id: '33333333-3333-4333-8333-333333333333', story_id: STORY.id, integration_id: 'i1',
  payload: STORY, attempt_count: 1, event_type: 'story.published', revision: 4, ...over });

beforeEach(() => {
  db.claimed = [row()];
  db.integration = { id: 'i1', site_name: 'GDOF main site', endpoint_url: 'https://globaldevelopmentopportunityfoundation.org/api/story-ingest',
    api_key_encrypted: 'enc', event_format: 'v2' };
  db.patches = [];
  safeDeliveryFetch.mockReset();
  safeDeliveryFetch.mockResolvedValue(new Response(JSON.stringify({ ok: true, id: 'engine-1' }), { status: 200 }));
});

const sent = () => {
  const [url, init] = safeDeliveryFetch.mock.calls[0];
  return { url, headers: init.headers, body: JSON.parse(init.body), method: init.method };
};

describe('delivery contract (v2)', () => {
  it('sends story.published with the documented headers and envelope', async () => {
    await deliverWebsiteStories(ENV);
    const { url, method, headers, body } = sent();
    expect(url).toBe('https://globaldevelopmentopportunityfoundation.org/api/story-ingest');
    expect(method).toBe('POST');
    expect(headers).toEqual({
      'content-type': 'application/json',
      'x-api-key': 'gdof_site_TESTKEY',
      'x-gdof-event': 'story.published',
      'idempotency-key': '33333333-3333-4333-8333-333333333333:4',
    });
    expect(Object.keys(body).sort()).toEqual(['delivery_id', 'event', 'revision', 'story']);
    expect(body).toMatchObject({ event: 'story.published', delivery_id: '33333333-3333-4333-8333-333333333333', revision: 4 });
  });

  it('sends only public story fields, with absolute approved-media URLs', async () => {
    await deliverWebsiteStories(ENV);
    const { story } = sent().body;
    expect(Object.keys(story).every((k) => PUBLIC_STORY_KEYS.includes(k))).toBe(true);
    for (const k of INTERNAL) expect(story).not.toHaveProperty(k);
    expect(Object.keys(story.chapters[0]).sort()).toEqual([...CHAPTER_KEYS].sort());
    expect(story.cover_image_path).toBe('https://engine.globaldevelopmentopportunityfoundation.org/api/v1/media/22222222-2222-4222-8222-222222222222');
    expect(story.chapters[0].media_path).toMatch(/^https:\/\/engine\.globaldevelopmentopportunityfoundation\.org\/api\/v1\/media\//);
    expect(story.featured_at).toBe('2026-12-21T10:00:00Z');
  });

  it('sends story.unpublished with only id and status', async () => {
    db.claimed = [row({ event_type: 'story.unpublished', revision: 5, payload: { id: STORY.id, status: 'APPROVED' } })];
    await deliverWebsiteStories(ENV);
    const { headers, body } = sent();
    expect(headers['x-gdof-event']).toBe('story.unpublished');
    expect(headers['idempotency-key']).toBe('33333333-3333-4333-8333-333333333333:5');
    expect(body.story).toEqual({ id: STORY.id, status: 'APPROVED' });
  });

  it('marks a 2xx reply as delivered, without storing the reply text', async () => {
    await deliverWebsiteStories(ENV);
    expect(db.patches.at(-1).body).toMatchObject({ delivery_status: 'DELIVERED', destination_story_id: 'engine-1', last_error: null });
  });

  it('retries a failed delivery later and never stores the destination response body', async () => {
    safeDeliveryFetch.mockResolvedValue(new Response('secret internal error detail', { status: 500 }));
    await deliverWebsiteStories(ENV);
    const patch = db.patches.at(-1).body;
    expect(patch.delivery_status).toBe('FAILED');
    expect(patch.last_error).toBe('Destination responded 500.');
    expect(JSON.stringify(patch)).not.toContain('secret internal error detail');
  });

  it('gives up (DEAD) after the eighth attempt', async () => {
    db.claimed = [row({ attempt_count: 8 })];
    safeDeliveryFetch.mockResolvedValue(new Response('', { status: 503 }));
    await deliverWebsiteStories(ENV);
    expect(db.patches.at(-1).body.delivery_status).toBe('DEAD');
  });
});

describe('delivery contract (legacy websites)', () => {
  it('maps story.published to story.created and skips unpublish', async () => {
    db.integration.event_format = 'legacy';
    await deliverWebsiteStories(ENV);
    expect(sent().body.event).toBe('story.created');
    safeDeliveryFetch.mockClear();
    db.claimed = [row({ event_type: 'story.unpublished', payload: { id: STORY.id, status: 'APPROVED' } })];
    await deliverWebsiteStories(ENV);
    expect(safeDeliveryFetch).not.toHaveBeenCalled();
    expect(db.patches.at(-1).body.delivery_status).toBe('SKIPPED');
  });
});
