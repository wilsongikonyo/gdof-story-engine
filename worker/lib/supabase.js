import { HttpError, requiredEnv } from './http.js';

export function supabaseBase(env) {
  requiredEnv(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']);
  return env.SUPABASE_URL.replace(/\/$/, '');
}

function serviceHeaders(env, extra = {}) {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
    'content-type': 'application/json',
    ...extra,
  };
}

async function parse(response) {
  const body = await response.text();
  try { return body ? JSON.parse(body) : null; } catch { return body; }
}

function dbMessage(data) {
  return (data && typeof data === 'object' && (data.message || data.error || data.hint)) || null;
}

// Service-role REST request. Database failures become 502 with a generic
// message for the caller; the detail goes to the Worker log only.
export async function supabaseRequest(env, path, options = {}) {
  const response = await fetch(supabaseBase(env) + '/rest/v1/' + path, {
    ...options,
    headers: serviceHeaders(env, options.headers || {}),
  });
  const data = await parse(response);
  if (!response.ok) {
    console.error('Supabase ' + response.status + ' on ' + path.split('?')[0] + ':', dbMessage(data) || response.statusText);
    throw new HttpError(502, 'The database request failed.');
  }
  return data;
}

// Service-role RPC that keeps PostgREST's status (400, 404, 409 ...) so admin
// routes can return it. Functions raise SQLSTATE 'PTnnn' for HTTP status nnn,
// and check_violation (409) / invalid_parameter_value (400) map through.
export async function serviceRpc(env, fn, body = {}) {
  const response = await fetch(supabaseBase(env) + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: serviceHeaders(env),
    body: JSON.stringify(body),
  });
  const data = await parse(response);
  if (!response.ok) {
    const message = dbMessage(data) || 'Database request failed.';
    if ([400, 404, 409].includes(response.status)) throw new HttpError(response.status, message);
    console.error('RPC ' + fn + ' failed (' + response.status + '):', message);
    throw new HttpError(502, 'The database request failed.');
  }
  return data;
}

// Call a database function AS THE SIGNED-IN USER. PostgreSQL checks the role.
export async function userRpc(env, token, fn, body = {}) {
  const response = await fetch(supabaseBase(env) + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await parse(response);
  if (!response.ok) {
    const status = [401, 403, 404, 409].includes(response.status) ? response.status : (response.status >= 500 ? 502 : 400);
    const message = dbMessage(data) || 'Request was refused.';
    if (status === 502) {
      console.error('User RPC ' + fn + ' failed (' + response.status + '):', message);
      throw new HttpError(502, 'The database request failed.');
    }
    throw new HttpError(status, message);
  }
  return data;
}

export async function storageRequest(env, path, options = {}) {
  const response = await fetch(supabaseBase(env) + '/storage/v1/' + path, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY,
      ...(options.headers || {}),
    },
  });
  if (!response.ok && response.status !== 206) {
    const detail = await response.text().catch(() => '');
    console.error('Storage ' + response.status + ':', detail.slice(0, 300));
    throw new HttpError(502, 'The file storage request failed.');
  }
  return response;
}

// Decode (NOT verify) a JWT payload. Only used after PostgREST has accepted
// the token in a userRpc call.
export function jwtClaims(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part + '='.repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}
