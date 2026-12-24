// End-to-end: the real Worker code against the LOCAL Supabase stack (REST,
// Auth, Storage), with a mock partner website and a mock OpenAI server.
// Run with `npm run test:e2e` (scripts/test-e2e.mjs supplies local keys and
// refuses anything that is not 127.0.0.1/localhost).
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import worker from '../../worker/index.js';

const API = process.env.E2E_SUPABASE_URL;
const ANON = process.env.E2E_ANON_KEY;
const SERVICE = process.env.E2E_SERVICE_KEY;
const run = Date.now().toString(36);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);

let partner; let partnerUrl; const partnerInbox = [];
let openai; let openaiUrl; const openaiRequests = [];
let env; let editor; let admin; let storyId; let mediaId; let integrationKey;

function listen(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
const readBody = (req) => new Promise((resolve) => { let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => resolve(data)); });

async function rest(path, { method = 'GET', token = null, key = ANON, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { apikey: key, authorization: 'Bearer ' + (token || key), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
const rpc = (fn, body, token) => rest('/rest/v1/rpc/' + fn, { method: 'POST', token, body });

async function makeUser(role) {
  const email = role + '-' + run + '@e2e.local';
  const password = 'E2e-' + run + '-pass!';
  const created = await rest('/auth/v1/admin/users', { method: 'POST', key: SERVICE, body: { email, password, email_confirm: true } });
  expect(created.status).toBe(200);
  const upd = await rest('/rest/v1/profiles?id=eq.' + created.data.id, { method: 'PATCH', key: SERVICE, body: { role } });
  expect(upd.status).toBe(204);
  const session = await rest('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
  expect(session.status).toBe(200);
  return { id: created.data.id, token: session.data.access_token };
}

const call = (path, init = {}) => worker.fetch(new Request('http://127.0.0.1:8787' + path, init), env, { waitUntil: () => {} });
const manage = async (body, token = admin.token) => {
  const res = await call('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};

beforeAll(async () => {
  if (!API || !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):/.test(API)) throw new Error('E2E tests only run against local Supabase.');
  partner = await listen(async (req, res) => {
    partnerInbox.push({ headers: req.headers, body: JSON.parse(await readBody(req)) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ story_id: 'partner-' + partnerInbox.length }));
  });
  partnerUrl = 'http://127.0.0.1:' + partner.address().port + '/ingest';
  openai = await listen(async (req, res) => {
    const body = JSON.parse(await readBody(req));
    openaiRequests.push(body);
    const schema = body.text?.format?.name;
    const output = schema === 'gdof_image_caption'
      ? { caption: 'Students reading together.', alt_text: 'Three students reading at a library table.' }
      : { category_slug: 'education-bursaries', title: 'Bursaries keep students learning', summary: 'A summary.', full_story: 'Paragraph one.\n\nParagraph two.', verification_notes: 'Confirm enrolment numbers.' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'completed', output_text: JSON.stringify(output) }));
  });
  openaiUrl = 'http://127.0.0.1:' + openai.address().port;

  env = {
    SUPABASE_URL: API,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE,
    OPENAI_API_KEY: 'sk-e2e-not-real',
    OPENAI_BASE_URL: openaiUrl,
    API_KEY_ENCRYPTION_SECRET: 'e2e-encryption-secret',
    LOCAL_TEST_MODE: 'true',
    PUBLIC_API_BASE_URL: 'https://api.example.org',
  };
  editor = await makeUser('editor');
  admin = await makeUser('admin');
}, 30000);

afterAll(async () => {
  // Leave no active integration behind in the local database.
  if (integrationKey?.id) await manage({ action: 'revoke_integration', integration_id: integrationKey.id }).catch(() => {});
  partner?.close(); openai?.close();
});

describe('story lifecycle end to end (local Supabase)', () => {
  it('registers a partner website as an admin', async () => {
    const created = await manage({ action: 'create_integration', site_name: 'E2E partner ' + run, endpoint_url: partnerUrl });
    expect(created.status).toBe(201);
    integrationKey = { id: created.data.integration.id, key: created.data.api_key };
  });

  it('refuses /manage for an editor', async () => {
    expect((await manage({ action: 'list_keys' }, editor.token)).status).toBe(403);
  });

  it('generates an AI draft that waits for review', async () => {
    const res = await manage({
      action: 'generate_now', generation_mode: 'manual',
      brief: 'GDOF bursaries supported verified students at Lakeside School in 2026.',
      source_material: 'Bursary register signed by the head teacher, 2026.',
      testimonies: 'A parent said the support helped.', testimony_consent: false,
    });
    expect(res.status).toBe(201);
    expect(res.data.story.status).toBe('PENDING_APPROVAL');
    expect(openaiRequests.at(-1).instructions).toMatch(/Do not quote them/);
    const pub = await rpc('get_public_story', { p_id: res.data.story.id });
    expect(pub.data).toEqual([]);
  });

  it('creates a hand-written draft as an editor', async () => {
    const res = await rpc('create_story_draft', {
      p_title: 'E2E story ' + run, p_summary: 'Summary', p_full_story: 'Full story text.',
      p_category_slug: 'education-bursaries', p_external_reference_url: null, p_submit: false,
    }, editor.token);
    expect(res.status).toBe(200);
    storyId = res.data;
  });

  it('uploads an image to private storage through the Worker', async () => {
    const form = new FormData();
    form.append('story_id', storyId);
    form.append('file', new File([JPEG], 'class.jpg', { type: 'image/jpeg' }));
    const res = await call('/api/v1/media/upload', { method: 'POST', headers: { authorization: 'Bearer ' + editor.token }, body: form });
    const data = await res.json();
    expect(res.status, JSON.stringify(data)).toBe(201);
    mediaId = data.media_id;
    expect((await call('/api/v1/media/' + mediaId)).status).toBe(404);
  });

  it('gives editors a short-lived preview URL', async () => {
    const res = await call('/api/v1/media/preview-url', { method: 'POST', headers: { authorization: 'Bearer ' + editor.token, 'content-type': 'application/json' }, body: JSON.stringify({ media_id: mediaId }) });
    const data = await res.json();
    expect(res.status).toBe(200);
    const file = await fetch(data.url);
    expect(Buffer.from(await file.arrayBuffer()).equals(JPEG)).toBe(true);
  });

  it('stores an AI caption only as a suggestion', async () => {
    const res = await call('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editor.token, 'content-type': 'application/json' }, body: JSON.stringify({ media_id: mediaId }) });
    expect(res.status).toBe(200);
    const media = await rpc('get_story_media', { p_story_id: storyId }, editor.token);
    expect(media.data[0].ai_caption_suggestion).toBe('Students reading together.');
    expect(media.data[0].caption).toBeNull();
  });

  it('approves the image, places it in a chapter and gets the story approved', async () => {
    expect((await rpc('update_media_text', { p_media_id: mediaId, p_caption: 'Students reading together.', p_alt_text: 'Three students at a table.' }, editor.token)).status).toBe(200);
    expect((await rpc('review_media', { p_media_id: mediaId, p_action: 'approve' }, editor.token)).data).toBe('APPROVED');
    expect((await rpc('save_story_chapters', { p_story_id: storyId, p_chapters: [{ heading: 'Opening', body: 'Chapter text.', media_id: mediaId }] }, editor.token)).data).toBe(1);
    expect((await rpc('submit_story', { p_id: storyId }, editor.token)).data).toBe('PENDING_APPROVAL');
    const blocked = await rpc('review_story', { p_id: storyId, p_action: 'approve' }, editor.token);
    expect(blocked.status).toBe(400);
    expect(blocked.data.message).toMatch(/consent/);
    expect((await rpc('set_story_consent', { p_id: storyId, p_confirmed: true, p_notes: 'Written consent from parents and school, 2026.' }, editor.token)).status).toBe(200);
    expect((await rpc('review_story', { p_id: storyId, p_action: 'approve' }, editor.token)).data).toBe('APPROVED');
  });

  it('delivers nothing before publication', async () => {
    await worker.scheduled({}, env, { waitUntil: () => {} });
    expect(partnerInbox.filter((m) => m.body.story?.id === storyId)).toHaveLength(0);
  });

  it('publishes: public page, public media and partner delivery', async () => {
    expect((await rpc('review_story', { p_id: storyId, p_action: 'publish' }, editor.token)).data).toBe('PUBLISHED');

    const page = await rpc('get_public_story', { p_id: storyId });
    expect(page.data[0].cover_image_path).toBe('/api/v1/media/' + mediaId);
    const chapters = await rpc('get_public_story_chapters', { p_story_id: storyId });
    expect(chapters.data[0]).toMatchObject({ image_url: '/api/v1/media/' + mediaId, media_type: 'image/jpeg', alt_text: 'Three students at a table.' });

    const image = await call('/api/v1/media/' + mediaId);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await image.arrayBuffer()).equals(JPEG)).toBe(true);

    await worker.scheduled({}, env, { waitUntil: () => {} });
    const message = partnerInbox.find((m) => m.body.story?.id === storyId);
    expect(message.headers['x-gdof-event']).toBe('story.published');
    expect(message.headers['x-api-key']).toBe(integrationKey.key);
    expect(message.body.story.chapters[0].media_path).toBe('https://api.example.org/api/v1/media/' + mediaId);
    expect(message.body.story).not.toHaveProperty('verification_notes');
    expect(message.body.story).not.toHaveProperty('consent_notes');

    await worker.scheduled({}, env, { waitUntil: () => {} });
    expect(partnerInbox.filter((m) => m.body.story?.id === storyId)).toHaveLength(1);
  });

  it('serves published stories to partners with an API key', async () => {
    const key = await manage({ action: 'create_key', client_name: 'E2E ' + run });
    const res = await call('/api/v1/stories?limit=5&include=chapters', { headers: { 'x-api-key': key.data.api_key } });
    const data = await res.json();
    expect(res.status).toBe(200);
    const story = data.stories.find((s) => s.id === storyId);
    expect(story.chapters[0].image_url).toBe('https://api.example.org/api/v1/media/' + mediaId);
    await manage({ action: 'revoke_key', key_id: key.data.record.id });
  });

  it('unpublishes: media goes private and partners are told', async () => {
    expect((await rpc('review_story', { p_id: storyId, p_action: 'unpublish', p_comment: 'E2E correction' }, editor.token)).data).toBe('APPROVED');
    expect((await call('/api/v1/media/' + mediaId)).status).toBe(404);
    expect((await rpc('get_public_story', { p_id: storyId })).data).toEqual([]);
    await worker.scheduled({}, env, { waitUntil: () => {} });
    const notice = partnerInbox.filter((m) => m.body.story?.id === storyId).at(-1);
    expect(notice.headers['x-gdof-event']).toBe('story.unpublished');
    expect(notice.body.revision).toBe(2);
  });
});
