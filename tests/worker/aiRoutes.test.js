import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import { JPEG, TEST_ENV, fakeJwt, installFetch, jsonResponse, request } from '../helpers/fakeFetch.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const STORY_ID = '22222222-2222-4222-8222-222222222222';
const MEDIA_ID = '33333333-3333-4333-8333-333333333333';
const editorToken = fakeJwt();
const call = (req, env) => worker.fetch(req, env, { waitUntil: () => {} });
const DRAFT = { category_slug: 'education-bursaries', title: 'Bursaries open doors', summary: 'S.', full_story: 'Story.', verification_notes: 'Check dates.' };
const MANUAL = { action: 'generate_now', generation_mode: 'manual', brief: 'A verified bursary programme supported 12 students in 2026.', source_material: 'Signed programme report, 2026.', testimonies: 'A parent said thank you.' };

function quiet() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
}

function generateFetch(other) {
  const state = { audit: [], inserted: null };
  const calls = installFetch({
    rpc: {
      admin_session_status: () => 'ok',
      rate_limit_hit: () => true,
      admin_record_action: (body) => { state.audit.push(body); return null; },
    },
    rest: (c) => {
      if (c.method === 'POST' && c.url.includes('/stories?')) { state.inserted = c.json(); return [{ id: STORY_ID, ...state.inserted }]; }
      return undefined;
    },
    other,
  });
  return { calls, state };
}

describe('story generation through approved providers', () => {
  it('drafts with a self-hosted model and no OpenAI key; provider and model stay internal', async () => {
    quiet();
    const env = { ...TEST_ENV, OPENAI_API_KEY: undefined, AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1', AI_DRAFTING_PROVIDERS: 'compatible:llama3.1:8b' };
    const { calls, state } = generateFetch((c) => (c.url === 'http://127.0.0.1:11434/v1/chat/completions'
      ? jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(DRAFT) } }], usage: { prompt_tokens: 1, completion_tokens: 2 } })
      : undefined));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: MANUAL }), env);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(state.inserted.status).toBe('PENDING_APPROVAL');
    expect(Object.keys(state.inserted).some((key) => key.startsWith('ai_'))).toBe(false);
    expect(body.ai).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/llama|compatible/);
    expect(state.audit[0]).toMatchObject({ p_action: 'generate_story' });
    expect(JSON.stringify(state.audit[0])).toContain('"ai_provider":"compatible"');
    expect(JSON.stringify(state.audit[0])).toContain('"ai_model":"llama3.1:8b"');
    expect(calls.some((c) => c.url.includes('api.openai.com'))).toBe(false);
  });

  it('falls back to the next provider approved for drafting and records it', async () => {
    quiet();
    const env = { ...TEST_ENV, ANTHROPIC_API_KEY: 'sk-ant-test', AI_DRAFTING_PROVIDERS: 'openai:gpt-x, anthropic:claude-m' };
    const { state } = generateFetch((c) => {
      if (c.url.endsWith('/responses')) return jsonResponse({ error: { code: 'insufficient_quota' } }, 429);
      if (c.url.endsWith('/v1/messages')) return jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(DRAFT) }] });
      return undefined;
    });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: MANUAL }), env);
    expect(res.status).toBe(201);
    expect(JSON.stringify(state.audit[0])).toMatch(/"ai_provider":"anthropic".*"ai_fallback":true/);
  });

  it('never sends testimonies to a provider approved only for research', async () => {
    quiet();
    const env = { ...TEST_ENV, ANTHROPIC_API_KEY: 'sk-ant-test', AI_DRAFTING_PROVIDERS: 'openai:gpt-x', AI_RESEARCH_PROVIDERS: 'anthropic:claude-m, openai:gpt-x' };
    const { calls } = generateFetch((c) => (c.url.endsWith('/responses') ? jsonResponse({ error: { code: 'insufficient_quota' } }, 429) : undefined));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: MANUAL }), env);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/quota/);
    expect(calls.some((c) => c.url.includes('anthropic.com'))).toBe(false);
  });

  it('research mode uses the research providers, not the drafting ones', async () => {
    quiet();
    const env = { ...TEST_ENV, ANTHROPIC_API_KEY: 'sk-ant-test', AI_DRAFTING_PROVIDERS: 'anthropic:claude-m', AI_RESEARCH_PROVIDERS: 'openai:gpt-research' };
    const research = { data: [{ fields: { title: 'Flood report', url: 'https://reliefweb.int/r/1', date: { created: '2026-12-01' }, source: [{ name: 'OCHA' }], country: [{ name: 'Kenya' }], body: 'Text.' } }] };
    const { calls } = generateFetch((c) => {
      if (c.url.includes('reliefweb')) return jsonResponse(research);
      if (c.url.endsWith('/responses')) return jsonResponse({ output_text: JSON.stringify({ ...DRAFT, verification_notes: undefined, source_notes: 'OCHA, 2026.' }) });
      return undefined;
    });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'generate_now', generation_mode: 'ai', research_query: 'floods' } }), env);
    expect(res.status).toBe(201);
    const ai = calls.find((c) => c.url.endsWith('/responses'));
    expect(ai.json().model).toBe('gpt-research');
    expect(calls.some((c) => c.url.includes('anthropic.com'))).toBe(false);
  });

  it('explains which secret is missing before doing any research', async () => {
    quiet();
    const env = { ...TEST_ENV, OPENAI_API_KEY: undefined };
    const { calls } = generateFetch(() => undefined);
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'generate_now', generation_mode: 'ai' } }), env);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/research and document analysis.*OPENAI_API_KEY/);
    expect(calls.some((c) => c.url.includes('reliefweb'))).toBe(false);
  });
});

describe('image captions through approved providers', () => {
  const mediaRpc = (saved) => ({
    is_story_editor: () => true,
    rate_limit_hit: () => true,
    get_media_file: () => [{ story_id: STORY_ID, storage_path: STORY_ID + '/a.jpg', mime_type: 'image/jpeg', media_status: 'PENDING', story_status: 'PENDING_APPROVAL' }],
    save_media_ai_suggestion: (body) => { saved.push(body); return null; },
  });

  it('captions with Gemini when it is the approved captioning provider', async () => {
    quiet();
    const saved = [];
    const env = { ...TEST_ENV, GEMINI_API_KEY: 'gemini-test', AI_CAPTIONING_PROVIDERS: 'gemini:gemini-vision' };
    const calls = installFetch({
      rpc: mediaRpc(saved),
      storage: () => new Response(JPEG),
      other: (c) => (c.url.includes(':generateContent')
        ? jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"caption":"Volunteers sort maize.","alt_text":"People sorting sacks."}' }] } }] })
        : undefined),
    });
    const res = await call(request('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }), env);
    expect(res.status).toBe(200);
    expect(saved[0]).toEqual({ p_media_id: MEDIA_ID, p_caption: 'Volunteers sort maize.', p_alt_text: 'People sorting sacks.' });
    expect(calls.some((c) => c.url.endsWith('/responses'))).toBe(false);
  });

  it('never sends a photo to a provider that cannot read images', async () => {
    quiet();
    const env = { ...TEST_ENV, OPENAI_API_KEY: undefined, AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1', AI_CAPTIONING_PROVIDERS: 'compatible:text-model' };
    const calls = installFetch({ rpc: mediaRpc([]), storage: () => new Response(JPEG), other: () => undefined });
    const res = await call(request('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }), env);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/can read images/);
    expect(calls.some((c) => c.url.includes('11434'))).toBe(false);
  });
});

describe('Check AI services', () => {
  it('lists providers by task without credential values', async () => {
    const env = { ...TEST_ENV, ANTHROPIC_API_KEY: 'sk-ant-secret', AI_RESEARCH_PROVIDERS: 'anthropic:claude-m' };
    installFetch({
      rpc: { admin_session_status: () => 'ok' },
      other: (c) => (c.url.includes('reliefweb') ? jsonResponse({ data: [] }) : new Response('{}', { status: 200 })),
    });
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { action: 'check_ai_services' } }), env);
    const body = await res.json();
    expect(body.providers.anthropic).toMatchObject({ configured: true, tasks: { research: ['claude-m'] } });
    expect(body.providers.anthropic.models[0].ok).toBe(true);
    expect(body.providers.gemini).toMatchObject({ configured: false, tasks: {} });
    expect(JSON.stringify(body)).not.toMatch(/sk-ant-secret|sk-test-not-real/);
  });
});

describe('editorial workflow is unchanged whichever provider writes the draft', () => {
  const claude = (seen) => (c) => {
    if (!c.url.endsWith('/v1/messages')) return undefined;
    seen.push(c.json());
    return jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(DRAFT) }] });
  };
  const env = { ...TEST_ENV, OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: 'sk-ant-test', AI_DRAFTING_PROVIDERS: 'anthropic:claude-m' };

  it('testimonies without consent: the same no-quotation rule reaches the alternative provider', async () => {
    quiet();
    const seen = [];
    const { state } = generateFetch(claude(seen));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { ...MANUAL, testimony_consent: false } }), env);
    expect(res.status).toBe(201);
    expect(seen[0].system).toMatch(/WITHOUT confirmed consent to quote\. Do not quote them/);
    expect(seen[0].messages[0].content).toMatch(/TESTIMONIES \(no consent to quote\)/);
    expect(state.inserted.status).toBe('PENDING_APPROVAL');
  });

  it('testimonies with recorded consent: word-for-word rule is sent', async () => {
    quiet();
    const seen = [];
    generateFetch(claude(seen));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { ...MANUAL, testimony_consent: true } }), env);
    expect(res.status).toBe(201);
    expect(seen[0].system).toMatch(/supplied with recorded consent.*word for word/);
  });

  it('a provider cannot set the story status, publish it or add fields', async () => {
    quiet();
    const { state } = generateFetch((c) => (c.url.endsWith('/v1/messages')
      ? jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...DRAFT, status: 'PUBLISHED', published_at: '2026-01-01', consent_confirmed: true }) }] })
      : undefined));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: MANUAL }), env);
    expect(res.status).toBe(201);
    expect(state.inserted.status).toBe('PENDING_APPROVAL');
    expect(state.inserted).not.toHaveProperty('published_at');
    expect(state.inserted).not.toHaveProperty('consent_confirmed');
  });

  it('an unsupported category from any provider is refused, nothing is saved', async () => {
    quiet();
    const { state } = generateFetch((c) => (c.url.endsWith('/v1/messages')
      ? jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...DRAFT, category_slug: 'weapons' }) }] })
      : undefined));
    const res = await call(request('/api/v1/manage', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: MANUAL }), env);
    expect(res.status).toBe(502);
    expect(state.inserted).toBeNull();
  });

  it('captions work without an OpenAI key when Gemini is approved, and stay suggestions', async () => {
    quiet();
    const saved = [];
    installFetch({
      rpc: {
        is_story_editor: () => true, rate_limit_hit: () => true,
        get_media_file: () => [{ story_id: STORY_ID, storage_path: STORY_ID + '/a.jpg', mime_type: 'image/jpeg', media_status: 'PENDING', story_status: 'PENDING_APPROVAL' }],
        save_media_ai_suggestion: (body) => { saved.push(body); return null; },
      },
      storage: () => new Response(JPEG),
      other: (c) => (c.url.includes(':generateContent')
        ? jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"caption":"A classroom.","alt_text":"Desks in a classroom."}' }] } }] })
        : undefined),
    });
    const res = await call(request('/api/v1/media/suggest', { method: 'POST', headers: { authorization: 'Bearer ' + editorToken }, json: { media_id: MEDIA_ID } }),
      { ...TEST_ENV, OPENAI_API_KEY: undefined, GEMINI_API_KEY: 'gemini-test', AI_CAPTIONING_PROVIDERS: 'gemini:g' });
    expect(res.status).toBe(200);
    expect((await res.json()).message).toMatch(/editor must accept/);
    expect(saved).toHaveLength(1);
  });
});
