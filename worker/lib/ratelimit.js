import { HttpError } from './http.js';
import { sha256 } from './crypto.js';
import { serviceRpc } from './supabase.js';

// Limits per route family: [hits, window in seconds].
export const RATE_LIMITS = {
  partner_api: [120, 60],      // per partner API key
  public_media: [600, 60],     // per client IP, cache misses only
  ai_caption: [20, 600],       // per editor
  media_upload: [60, 600],     // per editor
  generate: [30, 3600],        // per admin (or per IP for ADMIN_SECRET)
};

// Throws 429 when the caller is over the limit. If the counter itself is
// unavailable the request is allowed (and logged): rate limiting must not
// take the service down.
export async function enforceRateLimit(env, family, identity) {
  const [limit, windowSeconds] = RATE_LIMITS[family];
  const bucket = family + ':' + (await sha256(String(identity))).slice(0, 32);
  let allowed = true;
  try {
    allowed = await serviceRpc(env, 'rate_limit_hit', { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds });
  } catch (error) {
    console.error('Rate limiter unavailable for', family + ':', error.message);
    return;
  }
  if (allowed !== true) {
    throw new HttpError(429, 'Too many requests. Try again later.', { 'retry-after': String(windowSeconds) });
  }
}
