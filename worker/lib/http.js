export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An error that carries the HTTP status the client should receive. Its
// message is shown to the caller, so it must never contain secrets.
export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', ...headers },
  });
}

export function errorResponse(error, fallbackStatus = 500) {
  if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers);
  console.error('Unexpected error:', error && error.message);
  return json({ error: fallbackStatus >= 500 ? 'Internal server error' : String(error?.message || 'Request failed') }, fallbackStatus);
}

export async function readJson(request, maxBytes = 256 * 1024) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new HttpError(413, 'The request body is too large.');
  try {
    const text = await request.text();
    if (text.length > maxBytes) throw new HttpError(413, 'The request body is too large.');
    return text ? JSON.parse(text) : null;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }
}

export function requiredEnv(env, names) {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) {
    console.error('Missing Worker configuration:', missing.join(', '));
    throw new HttpError(503, 'The service is not fully configured (' + missing.join(', ') + '). Ask an administrator.');
  }
}

export function bearerToken(request) {
  const match = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'unknown';
}

export function text(value, max) {
  return String(value ?? '').trim().slice(0, max);
}
