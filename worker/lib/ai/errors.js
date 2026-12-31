import { HttpError } from '../http.js';

// Every provider failure is reduced to one of these kinds. The kind decides
// whether the runner may move on to the next provider the administrator
// approved for the same task.
export const AI_ERROR = {
  auth: { status: 502, fallback: true, label: 'refused the server credentials' },
  quota: { status: 503, fallback: true, label: 'quota or billing limit reached' },
  rate_limited: { status: 503, fallback: true, label: 'busy (rate limited)' },
  unavailable: { status: 503, fallback: true, label: 'temporarily unavailable' },
  not_found: { status: 502, fallback: true, label: 'model not available' },
  incomplete: { status: 502, fallback: true, label: 'response cut off' },
  bad_output: { status: 502, fallback: true, label: 'unreadable response' },
  not_configured: { status: 503, fallback: true, label: 'not configured' },
  misconfigured: { status: 502, fallback: true, label: 'endpoint misconfigured' },
  unsupported: { status: 503, fallback: true, label: 'cannot handle this kind of input' },
  // A refusal or a rejected request is about the material itself: another
  // provider must not be used to get around it.
  refusal: { status: 422, fallback: false, label: 'declined the request' },
  bad_request: { status: 502, fallback: false, label: 'rejected the request' },
};

export function aiError(kind, message, headers = {}) {
  const info = AI_ERROR[kind] || AI_ERROR.unavailable;
  return Object.assign(new HttpError(info.status, message, headers), { aiKind: AI_ERROR[kind] ? kind : 'unavailable' });
}

export function errorKind(error) {
  if (error?.aiKind && AI_ERROR[error.aiKind]) return error.aiKind;
  if (error?.name === 'TimeoutError') return 'unavailable';
  return null;
}

// Every secret the Worker holds. Error messages shown to editors are scrubbed
// of these values (and of anything shaped like a provider key) as a second
// line of defence: no adapter should ever put one there in the first place.
const SECRET_NAMES = [
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'AI_COMPAT_API_KEY', 'AI_COMPAT_BASE_URL',
  'AI_COMPAT_ACCESS_CLIENT_ID', 'AI_COMPAT_ACCESS_CLIENT_SECRET', 'SUPABASE_SERVICE_ROLE_KEY',
  'API_KEY_ENCRYPTION_SECRET', 'ADMIN_SECRET',
];
const KEY_SHAPES = /\b(?:sk-[A-Za-z0-9_-]{6,}|sk_[A-Za-z0-9_]{6,}|sb_secret_[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{10,}|gdof_live_[0-9a-f]{8,})/g;

export function redactSecrets(message, env = {}) {
  let out = String(message ?? '');
  for (const name of SECRET_NAMES) {
    const value = env[name];
    if (typeof value === 'string' && value.length >= 6) out = out.split(value).join('[redacted]');
  }
  return out.replace(KEY_SHAPES, '[redacted]');
}

export const allowsFallback = (kind) => Boolean(AI_ERROR[kind]?.fallback);
export const RETRYABLE_KINDS = new Set(['rate_limited', 'unavailable']);
