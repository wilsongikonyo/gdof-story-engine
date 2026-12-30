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

export const allowsFallback = (kind) => Boolean(AI_ERROR[kind]?.fallback);
export const RETRYABLE_KINDS = new Set(['rate_limited', 'unavailable']);
