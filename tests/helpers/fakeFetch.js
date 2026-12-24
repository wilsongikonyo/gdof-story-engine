import { vi } from 'vitest';

export const TEST_ENV = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
  OPENAI_API_KEY: 'sk-test-not-real',
  API_KEY_ENCRYPTION_SECRET: 'unit-test-encryption-secret',
  ADMIN_SECRET: 'unit-test-admin-secret',
  RELIEFWEB_APPNAME: 'gdof-test',
  LOCAL_TEST_MODE: 'true',
  ALLOWED_ORIGIN: 'https://admin.example.org',
};

export const jsonResponse = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

// A fake JWT (the Worker only decodes it after PostgREST "accepted" it).
export function fakeJwt(claims = {}) {
  const enc = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return enc({ alg: 'HS256' }) + '.' + enc({ sub: '11111111-1111-4111-8111-111111111111', email: 'editor@example.org', ...claims }) + '.sig';
}

// Routes every outbound request to `handlers`:
//   rpc: { fn_name: (body, call) => Response | data }
//   rest: (call) => Response | undefined        (tables)
//   storage: (call) => Response | undefined
//   other: (call) => Response | undefined       (OpenAI, partners, DNS ...)
export function installFetch(handlers = {}) {
  const calls = [];
  const fake = vi.fn(async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const call = {
      url,
      method: (init.method || 'GET').toUpperCase(),
      headers: new Headers(init.headers || {}),
      body: init.body,
      json() { return typeof init.body === 'string' ? JSON.parse(init.body) : null; },
    };
    calls.push(call);
    const parsed = new URL(url);
    let result;
    if (parsed.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = parsed.pathname.slice('/rest/v1/rpc/'.length);
      const handler = handlers.rpc?.[fn];
      if (!handler) return jsonResponse({ message: 'unmocked rpc ' + fn }, 500);
      result = await handler(call.json() || {}, call);
    } else if (parsed.pathname.startsWith('/rest/v1/')) {
      result = await handlers.rest?.(call);
    } else if (parsed.pathname.startsWith('/storage/v1/')) {
      result = await handlers.storage?.(call);
    } else {
      result = await handlers.other?.(call);
    }
    if (result instanceof Response) return result;
    if (result === undefined) return jsonResponse({ message: 'unmocked ' + call.method + ' ' + url }, 500);
    return jsonResponse(result);
  });
  vi.stubGlobal('fetch', fake);
  return calls;
}

export function request(path, { method = 'GET', headers = {}, body, json: payload } = {}) {
  const init = { method, headers: { ...headers } };
  if (payload !== undefined) {
    init.body = JSON.stringify(payload);
    init.headers['content-type'] = 'application/json';
  } else if (body !== undefined) {
    init.body = body;
  }
  return new Request('https://api.example.org' + path, init);
}

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
export const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]);
