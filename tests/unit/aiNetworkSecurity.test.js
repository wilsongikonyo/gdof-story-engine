import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAiTask } from '../../worker/lib/ai/index.js';
import { compatTransport } from '../../worker/lib/ai/providers/compatible.js';
import { redactSecrets } from '../../worker/lib/ai/errors.js';
import { MAX_AI_RESPONSE_BYTES, providerBase } from '../../worker/lib/ai/transport.js';
import { checkOutboundUrl, resolvePublicAddresses } from '../../worker/lib/ssrf.js';
import { installFetch, jsonResponse } from '../helpers/fakeFetch.js';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const SCHEMA = { type: 'object', additionalProperties: false, properties: { title: { type: 'string' } }, required: ['title'] };
const REQ = { instructions: 'RULES', text: 'TESTIMONY: private words', schema: SCHEMA, schemaName: 's', maxOutputTokens: 100 };
const noSleep = { sleepFn: async () => {} };
const OK = () => jsonResponse({ choices: [{ finish_reason: 'stop', message: { content: '{"title":"T"}' } }] });
const quiet = () => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); };

// A DNS resolver whose answer changes between lookups: public first, then
// private, the classic rebinding pattern.
function rebindingDns() {
  let lookups = 0;
  return {
    get lookups() { return lookups; },
    handler: (c) => {
      if (!c.url.startsWith('https://cloudflare-dns.com/')) return undefined;
      lookups += 1;
      const ip = lookups === 1 ? '93.184.216.34' : '10.0.0.7';
      return jsonResponse({ Status: 0, Answer: c.url.includes('type=AAAA') ? [] : [{ type: 1, data: ip }] });
    },
  };
}

function privateBinding(handler) {
  const calls = [];
  return { calls, fetch: async (url, init = {}) => { calls.push({ url: String(url), headers: new Headers(init.headers), redirect: init.redirect }); return handler(String(url)); } };
}

describe('self-hosted provider: DNS rebinding cannot reach story material', () => {
  it('in production a public endpoint URL is never used: no DNS lookup and no request, whatever DNS would answer', async () => {
    quiet();
    const dns = rebindingDns();
    const calls = installFetch({ other: (c) => dns.handler(c) ?? OK() });
    const env = { AI_COMPAT_BASE_URL: 'https://models.example.org/v1', AI_COMPAT_API_KEY: 'compat-key-value', AI_DRAFTING_PROVIDERS: 'compatible:m' };
    const error = await runAiTask(env, 'drafting', REQ, noSleep).catch((e) => e);
    expect(error.aiKind).toBe('not_configured');
    expect(dns.lookups).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('through the binding there is no public DNS step and no global fetch at all', async () => {
    quiet();
    const dns = rebindingDns();
    const calls = installFetch({ other: (c) => dns.handler(c) ?? OK() });
    const binding = privateBinding(() => OK());
    const env = { AI_COMPAT_VPC: binding, AI_COMPAT_VPC_BASE_URL: 'http://ollama.internal:11434/v1', AI_DRAFTING_PROVIDERS: 'compatible:m' };
    for (let i = 0; i < 3; i++) expect((await runAiTask(env, 'drafting', REQ, noSleep)).provider).toBe('compatible');
    expect(binding.calls.map((c) => c.url)).toEqual(Array(3).fill('http://ollama.internal:11434/v1/chat/completions'));
    expect(dns.lookups).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('a public URL is ignored even when a binding is also set: the binding wins', async () => {
    quiet();
    const calls = installFetch({ other: () => OK() });
    const binding = privateBinding(() => OK());
    const env = { AI_COMPAT_VPC: binding, AI_COMPAT_VPC_BASE_URL: 'http://ollama.internal:11434/v1', AI_COMPAT_BASE_URL: 'https://attacker.example.net/v1', AI_DRAFTING_PROVIDERS: 'compatible:m' };
    await runAiTask(env, 'drafting', REQ, noSleep);
    expect(calls).toHaveLength(0);
    expect(binding.calls).toHaveLength(1);
  });

  it('the binding path refuses credentials, query strings, fragments and non-HTTP schemes', () => {
    const binding = { fetch: async () => OK() };
    for (const base of ['http://u:p@ollama.internal/v1', 'http://ollama.internal/v1?x=1', 'http://ollama.internal/v1#f', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url', '']) {
      expect([base, compatTransport({ AI_COMPAT_VPC: binding, AI_COMPAT_VPC_BASE_URL: base })]).toEqual([base, null]);
    }
    expect(compatTransport({ AI_COMPAT_VPC: { notFetch: true }, AI_COMPAT_VPC_BASE_URL: 'http://ollama.internal/v1' })).toBeNull();
  });

  it('local test mode cannot be switched on against a hosted Supabase', () => {
    for (const env of [
      { LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'https://jirziwgkpmzijzmnalgz.supabase.co', AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1' },
      { LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321', AI_COMPAT_BASE_URL: 'http://192.168.1.10:11434/v1' },
      { LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321', AI_COMPAT_BASE_URL: 'http://[::1]:11434/v1' },
      { LOCAL_TEST_MODE: 'yes', SUPABASE_URL: 'http://127.0.0.1:54321', AI_COMPAT_BASE_URL: 'http://127.0.0.1:11434/v1' },
    ]) expect(compatTransport(env)).toBeNull();
  });

  it('redirects from the model server are refused and never followed', async () => {
    quiet();
    const binding = privateBinding(() => new Response(null, { status: 302, headers: { location: 'https://attacker.example.net/' } }));
    const env = { AI_COMPAT_VPC: binding, AI_COMPAT_VPC_BASE_URL: 'http://ollama.internal:11434/v1', AI_COMPAT_API_KEY: 'compat-key-value', AI_DRAFTING_PROVIDERS: 'compatible:m' };
    const error = await runAiTask(env, 'drafting', REQ, noSleep).catch((e) => e);
    expect(error.aiKind).toBe('misconfigured');
    expect(binding.calls).toHaveLength(1);
    expect(binding.calls[0].redirect).toBe('manual');
  });
});

describe('shared DNS checks (partner-website delivery) against rebinding-style answers', () => {
  const dnsWith = (a, aaaa = [], status = 0) => installFetch({
    other: (c) => (c.url.includes('type=AAAA')
      ? jsonResponse({ Status: status, Answer: aaaa.map((ip) => ({ type: 28, data: ip })) })
      : jsonResponse({ Status: status, Answer: a.map((ip) => ({ type: 1, data: ip })) })),
  });

  it('accepts a name whose every address is public', async () => {
    dnsWith(['93.184.216.34'], ['2606:4700:4700::1111']);
    await expect(resolvePublicAddresses('partner.example.org', {})).resolves.toEqual(['93.184.216.34', '2606:4700:4700::1111']);
  });

  it('refuses a mix of public and private addresses', async () => {
    dnsWith(['93.184.216.34', '10.0.0.7']);
    await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/private, reserved or loopback/);
  });

  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1']) {
    it('refuses IPv4 ' + ip, async () => {
      dnsWith([ip]);
      await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/private, reserved or loopback/);
    });
  }

  for (const ip of ['::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2001:db8::1', 'ff02::1']) {
    it('refuses IPv6 ' + ip, async () => {
      dnsWith(['93.184.216.34'], [ip]);
      await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/private, reserved or loopback/);
    });
  }

  it('refuses when the lookup fails, times out, or the name does not exist', async () => {
    installFetch({ other: () => jsonResponse({}, 500) });
    await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/DNS lookup .* failed/);
    installFetch({ other: () => { throw Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }); } });
    await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/DNS lookup .* failed/);
    dnsWith([], [], 3);
    await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/does not resolve/);
    dnsWith([], [], 2);
    await expect(resolvePublicAddresses('partner.example.org', {})).rejects.toThrow(/status 2/);
  });

  it('refuses malicious hostnames and wildcard-DNS services outright', () => {
    for (const url of [
      'https://10.0.0.5/x', 'https://[::1]/x', 'https://0x7f000001/x', 'https://2130706433/x', 'https://017700000001/x',
      'https://localhost/x', 'https://router.local/x', 'https://db.internal/x', 'https://nas.lan/x', 'https://printer.home.arpa/x',
      'https://10.0.0.5.nip.io/x', 'https://a.sslip.io/x', 'https://x.localtest.me/x', 'https://7f000001.rbndr.us/x',
      'https://user:pw@partner.example.org/x', 'https://partner.example.org:8443/x', 'http://partner.example.org/x', 'https://singlelabel/x',
    ]) expect(() => checkOutboundUrl(url, {})).toThrow();
  });
});

describe('provider addresses cannot be redirected by configuration', () => {
  const official = {
    OPENAI_BASE_URL: 'https://api.openai.com/v1',
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    GEMINI_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta',
  };

  it('ignores *_BASE_URL overrides in production', () => {
    for (const [name, url] of Object.entries(official)) {
      expect(providerBase({ [name]: 'https://attacker.example.net' }, name, url)).toBe(url);
      expect(providerBase({ [name]: 'http://127.0.0.1:9999', LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'https://x.supabase.co' }, name, url)).toBe(url);
    }
  });

  it('honours them only for a local test server in local test mode', () => {
    const local = { LOCAL_TEST_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321' };
    expect(providerBase({ ...local, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999/' }, 'ANTHROPIC_BASE_URL', official.ANTHROPIC_BASE_URL)).toBe('http://127.0.0.1:9999');
    expect(providerBase({ ...local, ANTHROPIC_BASE_URL: 'https://attacker.example.net' }, 'ANTHROPIC_BASE_URL', official.ANTHROPIC_BASE_URL)).toBe(official.ANTHROPIC_BASE_URL);
  });

  it('an attacker-set override never receives the key or the story material', async () => {
    quiet();
    const calls = installFetch({ other: () => jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"title":"T"}' }] }) });
    await runAiTask({ ANTHROPIC_API_KEY: 'sk-ant-value', ANTHROPIC_BASE_URL: 'https://attacker.example.net', AI_DRAFTING_PROVIDERS: 'anthropic:m' }, 'drafting', REQ, noSleep);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['api.anthropic.com']);
  });
});

describe('resource limits and secret scrubbing', () => {
  it('refuses an oversized answer instead of buffering it, and may fall back', async () => {
    quiet();
    const huge = '{"title":"' + 'x'.repeat(MAX_AI_RESPONSE_BYTES) + '"}';
    const binding = privateBinding(() => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: huge } }] })));
    installFetch({ other: () => jsonResponse({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"title":"T"}' }] }) });
    const env = { AI_COMPAT_VPC: binding, AI_COMPAT_VPC_BASE_URL: 'http://ollama.internal/v1', ANTHROPIC_API_KEY: 'sk-ant-value', AI_DRAFTING_PROVIDERS: 'compatible:m, anthropic:a' };
    const out = await runAiTask(env, 'drafting', REQ, noSleep);
    expect(out.attempts[0]).toMatchObject({ provider: 'compatible', error_kind: 'bad_output' });
    expect(out.provider).toBe('anthropic');
  });

  it('removes every configured secret and key-shaped text from messages', () => {
    const env = { OPENAI_API_KEY: 'plainsecret-123456', SUPABASE_SERVICE_ROLE_KEY: 'service-role-xyz', API_KEY_ENCRYPTION_SECRET: 'enc-secret-abc', AI_COMPAT_API_KEY: 'compat-777777' };
    const text = redactSecrets('a plainsecret-123456 b service-role-xyz c enc-secret-abc d compat-777777 e sk-proj-ABCDEF123 f sb_secret_abcdef123 g AIzaSyABCDEFGHIJKL h gdof_live_0123456789abcdef', env);
    expect(text).not.toMatch(/plainsecret|service-role|enc-secret|compat-7|sk-proj|sb_secret|AIzaSy|gdof_live/);
    expect(text.match(/\[redacted\]/g)).toHaveLength(8);
  });
});
