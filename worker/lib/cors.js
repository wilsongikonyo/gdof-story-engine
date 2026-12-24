// Public routes may be called from any website (CORS_ORIGIN, default "*").
// Admin and editor routes only send CORS headers for origins in ALLOWED_ORIGIN;
// without it they work only from the same origin. Auth is by bearer token or
// header (never cookies), so cross-site request forgery does not apply.

export const EDITOR_MEDIA_ROUTES = [
  '/api/v1/media/upload',
  '/api/v1/media/suggest',
  '/api/v1/media/preview-url',
  '/api/v1/media/remove',
];

export function isPublicRoute(pathname) {
  return pathname === '/api/v1/health'
    || pathname === '/api/v1/stories'
    || (pathname.startsWith('/api/v1/media/') && !EDITOR_MEDIA_ROUTES.includes(pathname));
}

export function originList(value) {
  return String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
}

export function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const pathname = new URL(request.url).pathname;
  const common = {
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
  if (isPublicRoute(pathname)) {
    const allowed = originList(env.CORS_ORIGIN || '*');
    const allowOrigin = allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0] || 'null');
    return {
      ...common,
      'access-control-allow-origin': allowOrigin,
      'access-control-allow-headers': 'content-type, x-api-key, range',
      'access-control-expose-headers': 'content-range, accept-ranges, content-length',
    };
  }
  if (origin && originList(env.ALLOWED_ORIGIN).includes(origin)) {
    return {
      ...common,
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'content-type, x-admin-secret, authorization',
    };
  }
  return { vary: 'Origin' };
}

export function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
