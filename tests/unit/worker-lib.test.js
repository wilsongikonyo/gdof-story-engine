import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkOutboundUrl, isPublicIPv4, isPublicIPv6, readCapped } from '../../worker/lib/ssrf.js';
import { sniffMediaType } from '../../worker/lib/media.js';
import { absolutizePayload, retryDelayMs } from '../../worker/lib/delivery.js';
import { createResponse, extractOutputText, parseJsonOutput } from '../../worker/lib/openai.js';
import { buildGenerationRequest } from '../../worker/lib/stories.js';
import { corsHeaders, isPublicRoute } from '../../worker/lib/cors.js';
import { HttpError } from '../../worker/lib/http.js';
import { CATEGORIES, CATEGORY_SLUGS } from '../../shared/categories.js';
import { TEST_ENV, installFetch, jsonResponse } from '../helpers/fakeFetch.js';

afterEach(() => vi.unstubAllGlobals());

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

describe('categories', () => {
  it('has the seven GDOF categories with unique slugs', () => {
    expect(CATEGORIES).toHaveLength(7);
    expect(new Set(CATEGORY_SLUGS).size).toBe(7);
  });
});

describe('SSRF protection', () => {
  const env = { SUPABASE_URL: 'https://project.supabase.co' };
  it.each([
    ['http://example.org/hook', /HTTPS/],
    ['https://127.0.0.1/hook', /IP address/],
    ['https://[::1]/hook', /IP address/],
    ['https://0x7f000001/hook', /IP address/],
    ['https://localhost/hook', /public domain/],
    ['https://printer.local/hook', /public domain/],
    ['https://example.org:8443/hook', /standard HTTPS port/],
    ['https://user:pw@example.org/hook', /username or password/],
    ['https://10.0.0.1.nip.io/hook', /wildcard DNS/],
  ])('refuses %s', (url, message) => {
    expect(() => checkOutboundUrl(url, env)).toThrow(message);
  });

  it('accepts a public HTTPS domain', () => {
    expect(checkOutboundUrl('https://partner.example.org/ingest', env).hostname).toBe('partner.example.org');
  });

  it('allows http://127.0.0.1 only in local test mode with a local Supabase', () => {
    expect(() => checkOutboundUrl('http://127.0.0.1:9999/x', { ...env, LOCAL_TEST_MODE: 'true' })).toThrow();
    expect(checkOutboundUrl('http://127.0.0.1:9999/x', TEST_ENV).port).toBe('9999');
  });

  it('classifies IPv4 and IPv6 addresses', () => {
    expect(isPublicIPv4('8.8.8.8')).toBe(true);
    for (const ip of ['10.1.2.3', '172.16.0.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0']) {
      expect(isPublicIPv4(ip)).toBe(false);
    }
    expect(isPublicIPv6('2606:4700:4700::1111')).toBe(true);
    for (const ip of ['::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '64:ff9b::a00:1']) {
      expect(isPublicIPv6(ip)).toBe(false);
    }
  });

  it('stops reading oversized responses', async () => {
    expect(await readCapped(new Response('x'.repeat(100)), 50)).toBeNull();
    expect(await readCapped(new Response('hello'), 50)).toBe('hello');
  });
});

describe('media type sniffing', () => {
  it('recognises allowed images and videos', () => {
    expect(sniffMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMediaType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(sniffMediaType(new Uint8Array([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBP')]))).toBe('image/webp');
    expect(sniffMediaType(new Uint8Array([0, 0, 0, 0x18, ...ascii('ftypisom'), 0, 0]))).toBe('video/mp4');
    expect(sniffMediaType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, ...ascii('webm')]))).toBe('video/webm');
  });

  it('refuses everything else', () => {
    expect(sniffMediaType(new Uint8Array(ascii('<svg xmlns="http://www.w3.org/2000/svg">')))).toBeNull();
    expect(sniffMediaType(new Uint8Array(ascii('GIF89a......')))).toBeNull();
    expect(sniffMediaType(new Uint8Array([0, 0, 0, 0x14, ...ascii('ftypqt  ')]))).toBeNull();
    expect(sniffMediaType(new Uint8Array([0, 0, 0, 0x14, ...ascii('ftypheic')]))).toBeNull();
    expect(sniffMediaType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...ascii('matroska')]))).toBeNull();
    expect(sniffMediaType(new Uint8Array(ascii('%PDF-1.7')))).toBeNull();
  });
});

describe('delivery helpers', () => {
  it('backs off exponentially and caps at six hours', () => {
    expect(retryDelayMs(1)).toBe(5 * 60 * 1000);
    expect(retryDelayMs(2)).toBe(10 * 60 * 1000);
    expect(retryDelayMs(3)).toBe(20 * 60 * 1000);
    expect(retryDelayMs(20)).toBe(6 * 60 * 60 * 1000);
  });

  it('makes media paths absolute only when PUBLIC_API_BASE_URL is set', () => {
    const payload = { cover_image_path: '/api/v1/media/abc', chapters: [{ media_path: '/api/v1/media/abc' }, { media_path: null }] };
    expect(absolutizePayload(payload, {})).toEqual(payload);
    const out = absolutizePayload(payload, { PUBLIC_API_BASE_URL: 'https://api.gdof.org/' });
    expect(out.cover_image_path).toBe('https://api.gdof.org/api/v1/media/abc');
    expect(out.chapters[0].media_path).toBe('https://api.gdof.org/api/v1/media/abc');
    expect(out.chapters[1].media_path).toBeNull();
  });
});

describe('OpenAI client', () => {
  const ok = { output_text: '{"caption":"c","alt_text":"a"}' };

  it('retries rate limits and server errors, then succeeds', async () => {
    const replies = [jsonResponse({ error: {} }, 429), jsonResponse({ error: {} }, 503), jsonResponse(ok)];
    const calls = installFetch({ other: () => replies.shift() });
    const sleeps = [];
    const data = await createResponse(TEST_ENV, { input: 'x' }, { sleepFn: async (ms) => sleeps.push(ms) });
    expect(data).toEqual(ok);
    expect(calls).toHaveLength(3);
    expect(sleeps).toHaveLength(2);
    expect(calls[0].headers.get('authorization')).toBe('Bearer ' + TEST_ENV.OPENAI_API_KEY);
    expect(calls[0].json().store).toBe(false);
  });

  it('gives a clear 503 when the service stays unavailable', async () => {
    installFetch({ other: () => jsonResponse({ error: {} }, 429) });
    await expect(createResponse(TEST_ENV, {}, { sleepFn: async () => {} })).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/busy/) });
  });

  it('does not retry credential errors and never echoes the key', async () => {
    const calls = installFetch({ other: () => jsonResponse({ error: { message: 'bad key sk-test-not-real' } }, 401) });
    const error = await createResponse(TEST_ENV, {}, { sleepFn: async () => {} }).catch((e) => e);
    expect(error.status).toBe(502);
    expect(error.message).not.toContain('sk-test');
    expect(calls).toHaveLength(1);
  });

  it('treats network failures as retryable', async () => {
    let n = 0;
    installFetch({ other: () => { n += 1; if (n < 3) throw new TypeError('fetch failed'); return jsonResponse(ok); } });
    expect(await createResponse(TEST_ENV, {}, { sleepFn: async () => {} })).toEqual(ok);
  });

  it('reports truncated and unreadable output', async () => {
    installFetch({ other: () => jsonResponse({ status: 'incomplete' }) });
    await expect(createResponse(TEST_ENV, {}, { sleepFn: async () => {} })).rejects.toMatchObject({ status: 502 });
    expect(() => parseJsonOutput({ output_text: 'not json' })).toThrow(HttpError);
    expect(() => extractOutputText({ output: [{ type: 'message', content: [{ type: 'refusal' }] }] })).toThrow(/declined/);
  });
});

describe('story generation prompts', () => {
  const base = { generation_mode: 'manual', brief: 'A verified community garden programme in Kisumu ran in 2026.', source_material: 'Programme report, March 2026.' };

  it('validates the manual brief', () => {
    expect(() => buildGenerationRequest({ ...base, brief: 'short' })).toThrow(/30 characters/);
    expect(() => buildGenerationRequest({ ...base, source_material: '' })).toThrow(/20 characters/);
    expect(() => buildGenerationRequest({ generation_mode: 'poem' })).toThrow(/generation_mode/);
  });

  it('forbids invented facts and quotes without testimonies', () => {
    const req = buildGenerationRequest(base);
    expect(req.instructions).toMatch(/Never invent beneficiaries, names, quotations, testimonials, statistics, impact figures/);
    expect(req.instructions).toMatch(/must not contain any quotation/);
    expect(req.instructions).toMatch(/Protect privacy/);
  });

  it('allows verbatim quotes only with recorded consent', () => {
    const without = buildGenerationRequest({ ...base, testimonies: '"The garden feeds us," said a member.' });
    expect(without.instructions).toMatch(/Do not quote them/);
    expect(without.input).toMatch(/no consent to quote/);
    const withConsent = buildGenerationRequest({ ...base, testimonies: 'x', testimony_consent: true });
    expect(withConsent.instructions).toMatch(/word for word/);
  });

  it('uses the research schema for AI mode', () => {
    const req = buildGenerationRequest({ generation_mode: 'ai' }, [{ title: 't', url: 'u', date: '', country: '', source: '', themes: [], body: 'b' }]);
    expect(req.schema.required).toContain('source_notes');
    expect(req.generationMode).toBe('ai');
  });
});

describe('CORS', () => {
  const req = (path, origin) => new Request('https://api.example.org' + path, { headers: origin ? { origin } : {} });
  it('opens public routes and closes admin routes to unknown origins', () => {
    expect(isPublicRoute('/api/v1/media/abc')).toBe(true);
    expect(isPublicRoute('/api/v1/media/upload')).toBe(false);
    expect(isPublicRoute('/api/v1/media/remove')).toBe(false);
    expect(corsHeaders(req('/api/v1/stories', 'https://evil.example'), {})['access-control-allow-origin']).toBe('*');
    expect(corsHeaders(req('/api/v1/manage', 'https://evil.example'), TEST_ENV)['access-control-allow-origin']).toBeUndefined();
    expect(corsHeaders(req('/api/v1/manage', 'https://admin.example.org'), TEST_ENV)['access-control-allow-origin']).toBe('https://admin.example.org');
  });
});
