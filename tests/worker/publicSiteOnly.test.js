import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../worker/index.js';
import { TEST_ENV, fakeJwt, installFetch, request } from '../helpers/fakeFetch.js';

// The read-only preview Worker (wrangler.preview.toml sets PUBLIC_SITE_ONLY).
afterEach(() => vi.unstubAllGlobals());

const env = { ...TEST_ENV, PUBLIC_SITE_ONLY: 'true' };
const call = (req, e = env) => worker.fetch(req, e, { waitUntil: () => {} });
const auth = { authorization: 'Bearer ' + fakeJwt() };

describe('PUBLIC_SITE_ONLY preview mode', () => {
  it('still answers health and reports the mode', async () => {
    installFetch();
    const res = await call(request('/api/v1/health'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, mode: 'public-site-only' });
  });

  it('refuses every write, admin, generation and delivery route without any outside call', async () => {
    const calls = installFetch();
    const routes = [
      ['/api/v1/manage', { action: 'deliver_websites' }],
      ['/api/v1/manage', { action: 'publish_due' }],
      ['/api/v1/generate', {}],
      ['/api/v1/deliver', {}],
      ['/api/v1/media/upload', {}],
      ['/api/v1/media/suggest', {}],
      ['/api/v1/media/remove', {}],
      ['/api/v1/media/preview-url', {}],
    ];
    for (const [path, json] of routes) {
      const res = await call(request(path, { method: 'POST', headers: auth, json }));
      expect(res.status, path).toBe(503);
    }
    expect(calls.length).toBe(0);
  });

  it('makes the scheduled handler do nothing', async () => {
    const calls = installFetch();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await worker.scheduled({}, env, { waitUntil: () => {} });
    expect(calls.length).toBe(0);
  });

  it('leaves the normal Worker unchanged when the flag is absent', async () => {
    installFetch();
    const res = await call(request('/api/v1/health'), { ...TEST_ENV });
    expect((await res.json()).mode).toBeUndefined();
    expect((await call(request('/api/v1/manage', { method: 'POST', json: { action: 'list_keys' } }), { ...TEST_ENV })).status).toBe(401);
  });
});
