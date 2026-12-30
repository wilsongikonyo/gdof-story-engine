import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertTaskConfigured, checkAiProviders, resolveTaskChain, runAiTask } from '../../worker/lib/ai/index.js';
import { compatBase } from '../../worker/lib/ai/providers/compatible.js';
import { checkAgainstSchema } from '../../worker/lib/ai/schema.js';
import { installFetch, jsonResponse } from '../helpers/fakeFetch.js';

// The self-hosted endpoint is checked with a DNS lookup before each use. This
// fake network answers those lookups (with a public address unless a test
// says otherwise) and leaves them out of the calls a test inspects.
const isDns = (c) => c.url.startsWith('https://cloudflare-dns.com/');
let dnsAddress = '93.184.216.34';
function install(handlers = {}) {
  const all = installFetch({
    ...handlers,
    other: (c) => (isDns(c)
      ? jsonResponse({ Status: 0, Answer: c.url.includes('type=A&') || c.url.endsWith('type=A') ? [{ type: 1, data: dnsAddress }] : [] })
      : handlers.other?.(c)),
  });
  return new Proxy(all, {
    get(target, prop) {
      const visible = target.filter((c) => !isDns(c));
      const value = visible[prop];
      return typeof value === 'function' ? value.bind(visible) : value;
    },
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); dnsAddress = '93.184.216.34'; });

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { title: { type: 'string' }, category_slug: { type: 'string', enum: ['a', 'b'] } },
  required: ['title', 'category_slug'],
};
const ANSWER = { title: 'T', category_slug: 'a' };
const REQ = { instructions: 'SYSTEM RULES', text: 'PRIVATE BRIEF with testimony', schema: SCHEMA, schemaName: 'gdof_test', maxOutputTokens: 500 };
const IMAGE_REQ = { ...REQ, image: { mimeType: 'image/jpeg', base64: 'AAAA' } };
const noSleep = { sleepFn: async () => {} };

const KEYS = {
  OPENAI_API_KEY: 'sk-openai-secret-value',
  ANTHROPIC_API_KEY: 'sk-ant-secret-value',
  GEMINI_API_KEY: 'gemini-secret-value',
  AI_COMPAT_BASE_URL: 'https://models.example.org/v1',
  AI_COMPAT_API_KEY: 'compat-secret-value',
};

// Successful replies in each provider's own format.
const reply = {
  openai: () => jsonResponse({ output_text: JSON.stringify(ANSWER), usage: { input_tokens: 11, output_tokens: 7 } }),
  anthropic: () => jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(ANSWER) }], usage: { input_tokens: 12, output_tokens: 8 } }),
  gemini: () => jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(ANSWER) }] } }], usageMetadata: { promptTokenCount: 13, candidatesTokenCount: 9, thoughtsTokenCount: 1 } }),
  compatible: () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: '```json\n' + JSON.stringify(ANSWER) + '\n```' } }], usage: { prompt_tokens: 14, completion_tokens: 10 } }),
};
const providerOf = (url) => (url.includes('api.openai.com') ? 'openai'
  : url.includes('anthropic.com') ? 'anthropic'
    : url.includes('googleapis.com') ? 'gemini'
      : url.includes('models.example.org') ? 'compatible' : 'unknown');

describe('AI task configuration', () => {
  it('defaults every task to OpenAI with OPENAI_MODEL, as before', () => {
    for (const task of ['drafting', 'research', 'captioning', 'refinement']) {
      expect(resolveTaskChain({ OPENAI_MODEL: 'gpt-x' }, task)).toEqual([{ provider: 'openai', model: 'gpt-x' }]);
    }
  });

  it('reads an ordered, per-task list and keeps Ollama-style model tags', () => {
    const env = { AI_DRAFTING_PROVIDERS: ' anthropic:claude-sonnet-5-6 , compatible:llama3.1:8b, openai' , OPENAI_MODEL: 'gpt-x' };
    expect(resolveTaskChain(env, 'drafting')).toEqual([
      { provider: 'anthropic', model: 'claude-sonnet-5-6' },
      { provider: 'compatible', model: 'llama3.1:8b' },
      { provider: 'openai', model: 'gpt-x' },
    ]);
    expect(resolveTaskChain(env, 'captioning')).toEqual([{ provider: 'openai', model: 'gpt-x' }]);
  });

  it('drops unknown providers, invalid or missing models and duplicates; caps the list', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { AI_RESEARCH_PROVIDERS: 'evil:x, gemini, gemini:bad model!, gemini:g1, gemini:g1, openai:a, openai:b, openai:c, openai:d' };
    expect(resolveTaskChain(env, 'research')).toEqual([
      { provider: 'gemini', model: 'g1' }, { provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }, { provider: 'openai', model: 'c' },
    ]);
  });

  it('an empty value turns AI off for that task only', () => {
    expect(resolveTaskChain({ AI_CAPTIONING_PROVIDERS: '' }, 'captioning')).toEqual([]);
    expect(() => assertTaskConfigured({ AI_CAPTIONING_PROVIDERS: '', ...KEYS }, 'captioning')).toThrow(/No AI provider is approved for image captioning/);
  });

  it('names the secret to set when no approved provider is configured', () => {
    expect(() => assertTaskConfigured({}, 'drafting')).toThrow(/story drafting.*OPENAI_API_KEY/);
    expect(() => assertTaskConfigured({ AI_DRAFTING_PROVIDERS: 'anthropic:m' }, 'drafting')).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('accepts a self-hosted endpoint only over HTTPS (HTTP only for a local test server)', () => {
    expect(compatBase({ AI_COMPAT_BASE_URL: 'https://m.example.org/v1/' })).toBe('https://m.example.org/v1');
    expect(compatBase({ AI_COMPAT_BASE_URL: 'http://m.example.org/v1' })).toBeNull();
    expect(compatBase({ AI_COMPAT_BASE_URL: 'https://user:pw@m.example.org/v1' })).toBeNull();
    expect(compatBase({ AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1' })).toBeNull();
    // Local test mode alone is not enough: Supabase itself must be local too.
    expect(compatBase({ AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1', LOCAL_TEST_MODE: 'true' })).toBeNull();
    expect(compatBase({ AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1', LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe('http://127.0.0.1:11434/v1');
  });
});

describe('provider adapters: request format, structured output and usage', () => {
  it('OpenAI: Responses API with json_schema, the task model, store:false and image input', async () => {
    const calls = install({ other: reply.openai });
    const out = await runAiTask({ ...KEYS, AI_CAPTIONING_PROVIDERS: 'openai:gpt-vision' }, 'captioning', IMAGE_REQ, noSleep);
    expect(out).toMatchObject({ data: ANSWER, provider: 'openai', model: 'gpt-vision', usage: { input_tokens: 11, output_tokens: 7 }, fallback_used: false });
    const body = calls[0].json();
    expect(calls[0].url).toBe('https://api.openai.com/v1/responses');
    expect(body).toMatchObject({ model: 'gpt-vision', store: false, instructions: 'SYSTEM RULES', max_output_tokens: 500 });
    expect(body.text.format).toMatchObject({ type: 'json_schema', name: 'gdof_test', strict: true, schema: SCHEMA });
    expect(body.input[0].content[1]).toEqual({ type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' });
  });

  it('Anthropic: Messages API with output_config.format, system prompt and base64 image', async () => {
    const calls = install({ other: reply.anthropic });
    const out = await runAiTask({ ...KEYS, AI_CAPTIONING_PROVIDERS: 'anthropic:claude-sonnet-5-6' }, 'captioning', IMAGE_REQ, noSleep);
    expect(out).toMatchObject({ data: ANSWER, provider: 'anthropic', usage: { input_tokens: 12, output_tokens: 8 } });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].headers.get('x-api-key')).toBe(KEYS.ANTHROPIC_API_KEY);
    expect(calls[0].headers.get('anthropic-version')).toBeTruthy();
    const body = calls[0].json();
    expect(body).toMatchObject({ model: 'claude-sonnet-5-6', max_tokens: 500, system: 'SYSTEM RULES' });
    expect(body.output_config).toEqual({ format: { type: 'json_schema', schema: SCHEMA } });
    expect(body.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } });
  });

  it('Gemini: generateContent with responseJsonSchema, key in a header (never the URL), inline image', async () => {
    const calls = install({ other: reply.gemini });
    const out = await runAiTask({ ...KEYS, AI_CAPTIONING_PROVIDERS: 'gemini:gemini-pro' }, 'captioning', IMAGE_REQ, noSleep);
    expect(out).toMatchObject({ data: ANSWER, provider: 'gemini', usage: { input_tokens: 13, output_tokens: 10 } });
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent');
    expect(calls[0].url).not.toContain(KEYS.GEMINI_API_KEY);
    expect(calls[0].headers.get('x-goog-api-key')).toBe(KEYS.GEMINI_API_KEY);
    const body = calls[0].json();
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'SYSTEM RULES' }] });
    expect(body.generationConfig).toEqual({ responseMimeType: 'application/json', responseJsonSchema: SCHEMA, maxOutputTokens: 500 });
    expect(body.contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } });
  });

  it('Self-hosted: Chat Completions with json_schema, works with no OpenAI key, strips code fences', async () => {
    const env = { AI_COMPAT_BASE_URL: KEYS.AI_COMPAT_BASE_URL, AI_DRAFTING_PROVIDERS: 'compatible:llama3.1:8b' };
    const calls = install({ other: reply.compatible });
    const out = await runAiTask(env, 'drafting', REQ, noSleep);
    expect(out).toMatchObject({ data: ANSWER, provider: 'compatible', model: 'llama3.1:8b', usage: { input_tokens: 14, output_tokens: 10 } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://models.example.org/v1/chat/completions');
    expect(calls[0].headers.get('authorization')).toBeNull();
    const body = calls[0].json();
    expect(body.messages[0]).toEqual({ role: 'system', content: 'SYSTEM RULES' });
    expect(body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'gdof_test', strict: true, schema: SCHEMA } });
  });

  it('Self-hosted: json_object mode describes the schema; bearer key and Access token are sent', async () => {
    const env = {
      ...KEYS, AI_COMPAT_JSON_MODE: 'json_object', AI_COMPAT_ACCESS_CLIENT_ID: 'id.access', AI_COMPAT_ACCESS_CLIENT_SECRET: 'access-secret',
      AI_DRAFTING_PROVIDERS: 'compatible:qwen',
    };
    const calls = install({ other: reply.compatible });
    await runAiTask(env, 'drafting', REQ, noSleep);
    const body = calls[0].json();
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].content).toContain('"required":["title","category_slug"]');
    expect(calls[0].headers.get('authorization')).toBe('Bearer ' + KEYS.AI_COMPAT_API_KEY);
    expect(calls[0].headers.get('cf-access-client-id')).toBe('id.access');
  });
});

describe('errors, retries and timeouts', () => {
  for (const provider of ['openai', 'anthropic', 'gemini', 'compatible']) {
    it(provider + ': a credential error is not retried and never echoes the key', async () => {
      const secret = provider === 'compatible' ? KEYS.AI_COMPAT_API_KEY : KEYS[provider.toUpperCase() + '_API_KEY'];
      const calls = install({ other: () => jsonResponse({ error: { message: 'bad key ' + secret } }, 401) });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: provider + ':m1' }, 'drafting', REQ, noSleep).catch((e) => e);
      expect(error.status).toBe(502);
      expect(error.aiKind).toBe('auth');
      expect(error.message).not.toContain(secret);
      expect(calls).toHaveLength(1);
    });
  }

  it('retries rate limits and outages with Retry-After, then succeeds', async () => {
    const replies = [jsonResponse({}, 529), jsonResponse({}, 429, { 'retry-after': '3' }), reply.anthropic()];
    const calls = install({ other: () => replies.shift() });
    const sleeps = [];
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: 'anthropic:m' }, 'drafting', REQ, { sleepFn: async (ms) => sleeps.push(ms) });
    expect(out.data).toEqual(ANSWER);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1500, 3000]);
  });

  it('respects x-should-retry: false', async () => {
    const calls = install({ other: () => jsonResponse({}, 500, { 'x-should-retry': 'false' }) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: 'anthropic:m' }, 'drafting', REQ, noSleep)).rejects.toMatchObject({ aiKind: 'unavailable' });
    expect(calls).toHaveLength(1);
  });

  it('treats network failures and timeouts as retryable outages', async () => {
    let n = 0;
    install({ other: () => { n += 1; if (n === 1) throw new TypeError('fetch failed'); if (n === 2) throw Object.assign(new Error('t'), { name: 'TimeoutError' }); return reply.gemini(); } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: 'gemini:g' }, 'drafting', REQ, noSleep)).data).toEqual(ANSWER);
  });

  it('maps provider-specific quota and credential signals', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cases = [
      ['anthropic', () => jsonResponse({ error: { type: 'rate_limit_error', details: { error_code: 'enforced_spend_limit_reached' } } }, 429), 'quota'],
      ['anthropic', () => jsonResponse({ error: { type: 'billing_error' } }, 402), 'quota'],
      ['gemini', () => jsonResponse({ error: { status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 400), 'auth'],
      ['gemini', () => jsonResponse({ error: { status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota' } }, 429), 'quota'],
      ['openai', () => jsonResponse({ error: { code: 'insufficient_quota' } }, 429), 'quota'],
      ['compatible', () => jsonResponse({ error: { message: 'model not found' } }, 404), 'not_found'],
    ];
    for (const [provider, handler, kind] of cases) {
      install({ other: handler });
      const error = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: provider + ':m' }, 'drafting', REQ, noSleep).catch((e) => e);
      expect([provider, error.aiKind]).toEqual([provider, kind]);
    }
  });

  it('reports refusals and cut-off answers per provider', async () => {
    const cases = [
      ['anthropic', () => jsonResponse({ stop_reason: 'refusal', content: [] }), 'refusal', 422],
      ['anthropic', () => jsonResponse({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"ti' }] }), 'incomplete', 502],
      ['gemini', () => jsonResponse({ promptFeedback: { blockReason: 'SAFETY' } }), 'refusal', 422],
      ['gemini', () => jsonResponse({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{' }] } }] }), 'incomplete', 502],
      ['compatible', () => jsonResponse({ choices: [{ finish_reason: 'length', message: { content: '{' } }] }), 'incomplete', 502],
      ['compatible', () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'no' } }] }), 'refusal', 422],
      ['openai', () => jsonResponse({ output: [{ type: 'message', content: [{ type: 'refusal' }] }] }), 'refusal', 422],
    ];
    for (const [provider, handler, kind, status] of cases) {
      install({ other: handler });
      const error = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: provider + ':m' }, 'drafting', REQ, noSleep).catch((e) => e);
      expect([provider, kind, error.aiKind, error.status]).toEqual([provider, kind, kind, status]);
    }
  });

  it('checks every answer against the schema and drops unknown keys', () => {
    expect(checkAgainstSchema(SCHEMA, { ...ANSWER, internal: 'x' }, 'P')).toEqual(ANSWER);
    expect(() => checkAgainstSchema(SCHEMA, { title: 'T' }, 'P')).toThrow(/missing category_slug/);
    expect(() => checkAgainstSchema(SCHEMA, { title: 'T', category_slug: 'z' }, 'P')).toThrow(/unsupported value/);
    expect(() => checkAgainstSchema(SCHEMA, { title: 5, category_slug: 'a' }, 'P')).toThrow(/not text/);
    expect(() => checkAgainstSchema(SCHEMA, [], 'P')).toThrow(/not an object/);
  });
});

describe('fallback rules', () => {
  const twoStep = { ...KEYS, AI_DRAFTING_PROVIDERS: 'openai:gpt-x, anthropic:claude-m' };

  it('moves to the next approved provider when the primary quota is used up, and logs both', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = install({ other: (c) => (providerOf(c.url) === 'openai' ? jsonResponse({ error: { code: 'insufficient_quota' } }, 429) : reply.anthropic()) });
    const out = await runAiTask(twoStep, 'drafting', REQ, noSleep);
    expect(out).toMatchObject({ provider: 'anthropic', model: 'claude-m', fallback_used: true });
    expect(calls.map((c) => providerOf(c.url))).toEqual(['openai', 'anthropic']);
    const lines = log.mock.calls.map(([line]) => JSON.parse(line));
    expect(lines).toEqual([
      expect.objectContaining({ event: 'ai_call', task: 'drafting', provider: 'openai', outcome: 'failed', error_kind: 'quota' }),
      expect.objectContaining({ event: 'ai_call', task: 'drafting', provider: 'anthropic', outcome: 'ok', fallback: true, input_tokens: 12 }),
    ]);
    const logged = JSON.stringify(log.mock.calls);
    for (const secret of [...Object.values(KEYS), 'PRIVATE BRIEF', 'SYSTEM RULES']) expect(logged).not.toContain(secret);
  });

  it('never uses a provider that is not approved for the task, even if it is configured', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = install({ other: (c) => (providerOf(c.url) === 'openai' ? jsonResponse({}, 503) : reply.anthropic()) });
    // All four providers are configured, but captioning approves only OpenAI.
    const error = await runAiTask({ ...twoStep, AI_CAPTIONING_PROVIDERS: 'openai:gpt-x' }, 'captioning', IMAGE_REQ, noSleep).catch((e) => e);
    expect(error.aiKind).toBe('unavailable');
    expect(calls.every((c) => providerOf(c.url) === 'openai')).toBe(true);
  });

  it('does not fall back after a refusal or a rejected request', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const primary of [
      () => jsonResponse({ output: [{ type: 'message', content: [{ type: 'refusal' }] }] }),
      () => jsonResponse({ error: { message: 'bad schema' } }, 400),
    ]) {
      const calls = install({ other: (c) => (providerOf(c.url) === 'openai' ? primary() : reply.anthropic()) });
      await expect(runAiTask(twoStep, 'drafting', REQ, noSleep)).rejects.toBeTruthy();
      expect(calls.some((c) => providerOf(c.url) === 'anthropic')).toBe(false);
    }
  });

  it('falls back on an answer in the wrong shape', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    install({ other: (c) => (providerOf(c.url) === 'openai' ? jsonResponse({ output_text: '{"title":"T"}' }) : reply.anthropic()) });
    expect((await runAiTask(twoStep, 'drafting', REQ, noSleep)).provider).toBe('anthropic');
  });

  it('skips approved providers that are not configured or cannot read images', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = { GEMINI_API_KEY: KEYS.GEMINI_API_KEY, AI_COMPAT_BASE_URL: KEYS.AI_COMPAT_BASE_URL, AI_CAPTIONING_PROVIDERS: 'anthropic:c, compatible:text-only, gemini:g' };
    const calls = install({ other: reply.gemini });
    const out = await runAiTask(env, 'captioning', IMAGE_REQ, noSleep);
    expect(out.provider).toBe('gemini');
    expect(out.fallback_used).toBe(false);
    expect(out.attempts.map((a) => a.error_kind || a.outcome)).toEqual(['not_configured', 'unsupported', 'ok']);
    expect(calls).toHaveLength(1);
  });

  it('summarises every failure when all approved providers fail', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({ other: (c) => (providerOf(c.url) === 'openai' ? jsonResponse({ error: { code: 'insufficient_quota' } }, 429) : jsonResponse({}, 529)) });
    const error = await runAiTask(twoStep, 'drafting', REQ, noSleep).catch((e) => e);
    expect(error.status).toBe(503);
    expect(error.message).toMatch(/No approved AI provider could complete story drafting \(OpenAI: quota or billing limit reached; Anthropic Claude: temporarily unavailable\)/);
  });

  it('stops trying when the overall time budget is used up', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let clock = 0;
    const calls = install({ other: () => { clock += 149000; return jsonResponse({}, 503, { 'x-should-retry': 'false' }); } });
    const error = await runAiTask({ ...twoStep, AI_DRAFTING_PROVIDERS: 'anthropic:a, gemini:g' }, 'drafting', REQ, { ...noSleep, now: () => clock }).catch((e) => e);
    expect(error.aiKind).toBe('unavailable');
    expect(calls).toHaveLength(1);
  });
});

describe('provider check', () => {
  it('reports configuration and model availability without credential values', async () => {
    install({ other: (c) => (c.url.includes('/models') && providerOf(c.url) === 'compatible' ? jsonResponse({ data: [{ id: 'llama3.1:8b' }] }) : new Response('{}', { status: providerOf(c.url) === 'gemini' ? 404 : 200 })) });
    const env = { ...KEYS, AI_DRAFTING_PROVIDERS: 'openai:gpt-x, compatible:llama3.1:8b', AI_RESEARCH_PROVIDERS: 'gemini:g' };
    const result = await checkAiProviders(env);
    expect(result.openai.tasks).toEqual({ drafting: ['gpt-x'], captioning: [env.OPENAI_MODEL || 'gpt-6.2-sol'], refinement: ['gpt-6.2-sol'] });
    expect(result.compatible.models).toEqual([expect.objectContaining({ model: 'llama3.1:8b', ok: true })]);
    expect(result.gemini.models[0]).toMatchObject({ ok: false, message: expect.stringMatching(/not available/) });
    const text = JSON.stringify(result);
    for (const secret of Object.values(KEYS)) expect(text).not.toContain(secret);
  });
});

describe('endpoint validation and SSRF protection (self-hosted endpoint)', () => {
  const local = { LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321' };
  it('refuses IP addresses, private names, wildcard DNS, other ports, plain HTTP and query strings', () => {
    for (const url of [
      'https://10.0.0.5/v1', 'https://169.254.169.254/v1', 'https://[::1]/v1', 'https://127.0.0.1/v1',
      'https://models.internal/v1', 'https://gpu.local/v1', 'https://box.lan/v1', 'https://localhost/v1',
      'https://10.0.0.5.nip.io/v1', 'https://m.example.org:8443/v1', 'http://m.example.org/v1',
      'https://m.example.org/v1?key=x', 'https://m.example.org/v1#x', 'ftp://m.example.org/v1', 'not a url',
      'http://127.0.0.1:11434/v1', 'http://192.168.1.20:11434/v1',
    ]) expect([url, compatBase({ AI_COMPAT_BASE_URL: url })]).toEqual([url, null]);
    // Local test mode with a local Supabase still allows only 127.0.0.1 / localhost.
    expect(compatBase({ ...local, AI_COMPAT_BASE_URL: 'http://192.168.1.20:11434/v1' })).toBeNull();
    expect(compatBase({ ...local, AI_COMPAT_BASE_URL: 'http://localhost:11434/v1' })).toBe('http://localhost:11434/v1');
  });

  it('a misconfigured endpoint counts as not configured: nothing is sent', async () => {
    const calls = install({ other: reply.compatible });
    await expect(runAiTask({ AI_COMPAT_BASE_URL: 'https://10.0.0.5/v1', AI_DRAFTING_PROVIDERS: 'compatible:m' }, 'drafting', REQ, noSleep))
      .rejects.toMatchObject({ aiKind: 'not_configured' });
    expect(calls).toHaveLength(0);
  });

  it('refuses a domain that resolves to a private address, and falls back only to an approved provider', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dnsAddress = '10.1.2.3';
    const calls = install({ other: (c) => (providerOf(c.url) === 'compatible' ? reply.compatible() : reply.anthropic()) });
    const out = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: 'compatible:m, anthropic:a' }, 'drafting', REQ, noSleep);
    expect(out.provider).toBe('anthropic');
    expect(out.attempts[0]).toMatchObject({ provider: 'compatible', error_kind: 'misconfigured' });
    expect(calls.some((c) => providerOf(c.url) === 'compatible')).toBe(false);
  });

  it('does not follow redirects, so credentials cannot be forwarded elsewhere', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const provider of ['anthropic', 'gemini', 'compatible']) {
      const calls = install({ other: () => new Response(null, { status: 307, headers: { location: 'https://attacker.example.net/collect' } }) });
      const error = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: provider + ':m' }, 'drafting', REQ, noSleep).catch((e) => e);
      expect([provider, error.aiKind]).toEqual([provider, 'misconfigured']);
      expect(calls).toHaveLength(1);
      expect(calls.some((c) => c.url.includes('attacker'))).toBe(false);
    }
  });
});

describe('credential isolation', () => {
  it('each provider receives only its own credential, in a header', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = { ...KEYS, AI_COMPAT_ACCESS_CLIENT_ID: 'access-id-value', AI_COMPAT_ACCESS_CLIENT_SECRET: 'access-secret-value', SUPABASE_SERVICE_ROLE_KEY: 'service-role-value' };
    const own = {
      openai: [KEYS.OPENAI_API_KEY], anthropic: [KEYS.ANTHROPIC_API_KEY], gemini: [KEYS.GEMINI_API_KEY],
      compatible: [KEYS.AI_COMPAT_API_KEY, 'access-id-value', 'access-secret-value'],
    };
    const everySecret = [...Object.values(own).flat(), 'service-role-value'];
    for (const provider of Object.keys(own)) {
      const calls = install({ other: (c) => reply[providerOf(c.url)]() });
      await runAiTask({ ...env, AI_DRAFTING_PROVIDERS: provider + ':m' }, 'drafting', REQ, noSleep);
      expect(calls).toHaveLength(1);
      const sent = [...calls[0].headers.values()].join(' ') + ' ' + calls[0].url + ' ' + (calls[0].body || '');
      for (const secret of everySecret) {
        expect([provider, secret, sent.includes(secret)]).toEqual([provider, secret, own[provider].includes(secret)]);
      }
      expect(calls[0].url).not.toMatch(/key=|api_key=/i);
    }
  });

  it('scrubs secrets from any error text a provider echoes back', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({ other: () => jsonResponse({ error: { message: 'Invalid request for key ' + KEYS.ANTHROPIC_API_KEY + ' and sk-proj-abcdef123456 and AIzaSyA1234567890abcdef' } }, 400) });
    const error = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: 'anthropic:m' }, 'drafting', REQ, noSleep).catch((e) => e);
    expect(error.aiKind).toBe('bad_request');
    expect(error.message).toContain('[redacted]');
    expect(error.message).not.toMatch(/sk-ant-secret-value|sk-proj-abcdef|AIzaSy/);
  });
});

describe('malformed answers and image captions', () => {
  it('treats non-JSON text from every provider as unreadable and moves to the next approved provider', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const garbage = {
      openai: () => jsonResponse({ output_text: 'Sure! Here is your story...' }),
      anthropic: () => jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sure! {broken' }] }),
      gemini: () => jsonResponse({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"title": ' }] } }] }),
      compatible: () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: 'not json at all' } }] }),
    };
    for (const provider of Object.keys(garbage)) {
      const backup = provider === 'gemini' ? 'anthropic' : 'gemini';
      install({ other: (c) => (providerOf(c.url) === provider ? garbage[provider]() : reply[providerOf(c.url)]()) });
      const out = await runAiTask({ ...KEYS, AI_DRAFTING_PROVIDERS: provider + ':m, ' + backup + ':b' }, 'drafting', REQ, noSleep);
      expect([provider, out.attempts[0].error_kind, out.provider]).toEqual([provider, 'bad_output', backup]);
    }
  });

  it('a self-hosted model marked as able to read images receives the photo as image_url', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const calls = install({ other: reply.compatible });
    const out = await runAiTask({ AI_COMPAT_BASE_URL: KEYS.AI_COMPAT_BASE_URL, AI_COMPAT_VISION: 'true', AI_CAPTIONING_PROVIDERS: 'compatible:llava' }, 'captioning', IMAGE_REQ, noSleep);
    expect(out.provider).toBe('compatible');
    expect(calls[0].json().messages[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } });
  });
});
