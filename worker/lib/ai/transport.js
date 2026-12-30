import { RETRYABLE_KINDS, aiError } from './errors.js';

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffMs(response, attempt) {
  const header = Number(response?.headers?.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 20000);
  return Math.min(1500 * 2 ** attempt, 8000);
}

// One JSON request to a provider, with a per-attempt timeout and retries for
// rate limits, server errors and network failures. `classify(status, data)`
// returns { kind, message } for an error response; messages must never
// contain credentials (they are shown to editors).
export async function requestJson({
  url, method = 'POST', headers = {}, body, label, classify,
  retries = 2, timeoutMs = 90000, sleepFn = realSleep,
}) {
  let last = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        // A redirect could forward the request, credentials included, to
        // another address: it is treated as a misconfigured endpoint.
        redirect: 'manual',
      });
    } catch (error) {
      const reason = error?.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      console.warn(label + ' request ' + reason + ', attempt ' + (attempt + 1));
      last = aiError('unavailable', label + ' ' + reason + '. Try again in a few minutes.', { 'retry-after': '60' });
      if (attempt < retries) { await sleepFn(backoffMs(null, attempt)); continue; }
      break;
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw aiError('misconfigured', label + ' redirected the request (' + response.status + '); redirects are not followed. An administrator must check the endpoint.');
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { data, response };

    const { kind, message } = classify(response.status, data);
    console.warn(label + ' responded ' + response.status + ' (' + kind + '), attempt ' + (attempt + 1));
    last = aiError(kind, message, RETRYABLE_KINDS.has(kind) ? { 'retry-after': '60' } : {});
    const mayRetry = RETRYABLE_KINDS.has(kind) && response.headers.get('x-should-retry') !== 'false';
    if (!mayRetry) break;
    if (attempt < retries) await sleepFn(backoffMs(response, attempt));
  }
  throw last;
}

// Parses model text as JSON. Some self-hosted models wrap JSON in a
// Markdown code fence even when asked not to.
export function parseModelJson(textValue, label) {
  const raw = String(textValue || '').trim();
  if (!raw) throw aiError('bad_output', label + ' returned no text.');
  const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(unfenced);
  } catch {
    throw aiError('bad_output', label + ' returned output that could not be read. Try again.');
  }
}

export const dataUrl = (image) => 'data:' + image.mimeType + ';base64,' + image.base64;
