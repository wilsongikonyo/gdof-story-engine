import { HttpError, bearerToken, clientIp, json, requiredEnv } from './http.js';
import { safeEqual, sha256 } from './crypto.js';
import { jwtClaims, serviceRpc, userRpc } from './supabase.js';

// Admin access: a signed-in Supabase admin whose session is still active
// (role and session checked by PostgreSQL), or the shared ADMIN_SECRET (kept
// for scripts; throttled after repeated failures). Returns { response } on
// refusal or { actor } on success.
export async function authenticateAdmin(request, env) {
  const token = bearerToken(request);
  const client = clientIp(request);
  if (token) {
    let status;
    try {
      status = await userRpc(env, token, 'admin_session_status');
    } catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
        console.warn('Admin sign-in refused: invalid token from', client);
        return { response: json({ error: 'Unauthorized' }, 401) };
      }
      console.error('Admin check unavailable:', error.message);
      return { response: json({ error: 'The admin check is temporarily unavailable. Try again shortly.' }, 503) };
    }
    if (status === 'no_session') {
      console.warn('Admin sign-in refused: session ended, from', client);
      return { response: json({ error: 'Your session has ended. Sign in again.' }, 401) };
    }
    if (status !== 'ok') {
      console.warn('Admin sign-in refused: not an admin, from', client);
      return { response: json({ error: 'Only admins can use this action.' }, 403) };
    }
    // The token was verified by PostgREST in the call above.
    const claims = jwtClaims(token);
    return { actor: { actor_type: 'admin_user', actor_id: claims.sub || null, actor_email: claims.email || null } };
  }

  const supplied = request.headers.get('x-admin-secret') || '';
  if (!supplied) return { response: json({ error: 'Unauthorized' }, 401) };
  try { requiredEnv(env, ['ADMIN_SECRET']); } catch { return { response: json({ error: 'Unauthorized' }, 401) }; }
  const clientKey = await sha256(client);
  let allowed;
  try {
    allowed = await serviceRpc(env, 'admin_secret_allowed', { p_client_key: clientKey });
  } catch (error) {
    console.error('Admin secret throttle unavailable:', error.message);
    return { response: json({ error: 'The admin check is temporarily unavailable. Try again shortly.' }, 503) };
  }
  // When throttled, the secret is not even compared, so guesses learn nothing.
  if (allowed !== true) {
    console.warn('Admin secret throttled for', client);
    return { response: json({ error: 'Too many failed attempts. Try again later.' }, 429, { 'retry-after': '900' }) };
  }
  if (!(await safeEqual(supplied, env.ADMIN_SECRET))) {
    console.warn('Admin secret rejected from', client);
    try { await serviceRpc(env, 'admin_secret_failed', { p_client_key: clientKey }); } catch (error) {
      console.error('Could not record failed admin secret attempt:', error.message);
    }
    return { response: json({ error: 'Unauthorized' }, 401) };
  }
  return { actor: { actor_type: 'admin_secret', actor_id: null, actor_email: null } };
}

// Editor routes: the database decides whether the token belongs to an editor.
export async function requireEditor(env, token) {
  if (!token) throw new HttpError(401, 'Sign in as an editor first.');
  const isEditor = await userRpc(env, token, 'is_story_editor');
  if (isEditor !== true) throw new HttpError(403, 'Only editors and admins can manage story media.');
  return jwtClaims(token).sub || null;
}

// Audit rows for actions that are not key/integration changes (those are
// written by the same PostgreSQL function that makes the change).
export async function recordAdminAction(env, actor, action, targetId, detail = {}) {
  await serviceRpc(env, 'admin_record_action', {
    p_actor: actor,
    p_action: action,
    p_target: targetId ? String(targetId) : null,
    p_detail: detail,
  });
}
