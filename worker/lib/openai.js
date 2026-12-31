import { HttpError, requiredEnv } from './http.js';
import { MAX_AI_RESPONSE_BYTES, providerBase } from './ai/transport.js';
import { readCapped } from './ssrf.js';

// Official address; OPENAI_BASE_URL is honoured only for a local test server.
export const openaiBase = (env) => providerBase(env, 'OPENAI_BASE_URL', 'https://api.openai.com/v1');

// Tags an error with the kind the multi-provider runner uses to decide
// whether another approved provider may be tried (see ai/errors.js).
const tagged = (error, aiKind) => Object.assign(error, { aiKind });

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const DEFAULT_MODEL = 'gpt-6.2-sol';

// Seconds from a Retry-After header, capped so a request never hangs.
function retryAfterMs(response, attempt) {
  const header = Number(response?.headers?.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 20000);
  return Math.min(1500 * 2 ** attempt, 8000);
}

// POST /responses with timeouts and retries for rate limits, server errors
// and network failures. Errors are turned into messages an editor can act on;
// the API key never appears in them.
export async function createResponse(env, body, { retries = 2, timeoutMs = 90000, sleepFn = sleep } = {}) {
  requiredEnv(env, ['OPENAI_API_KEY']);
  const base = openaiBase(env);
  let lastStatus = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    let response;
    try {
      response = await fetch(base + '/responses', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.OPENAI_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model: env.OPENAI_MODEL || DEFAULT_MODEL, store: false, ...body }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'manual',
      });
    } catch (error) {
      lastStatus = error?.name === 'TimeoutError' ? 'timeout' : 'network';
      console.warn('OpenAI request failed (' + lastStatus + '), attempt ' + (attempt + 1));
      if (attempt < retries) { await sleepFn(retryAfterMs(null, attempt)); continue; }
      break;
    }

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw tagged(new HttpError(502, 'The AI service redirected the request (' + response.status + '); redirects are not followed.'), 'misconfigured');
    }
    const raw = await readCapped(response, MAX_AI_RESPONSE_BYTES).catch(() => '');
    if (raw === null) throw tagged(new HttpError(502, 'The AI service sent a response larger than the Worker accepts.'), 'bad_output');
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = {}; }
    if (response.ok) {
      if (data.status === 'incomplete') {
        throw tagged(new HttpError(502, 'The AI response was cut off before it finished. Try a shorter brief or try again.'), 'incomplete');
      }
      return data;
    }

    lastStatus = response.status;
    console.warn('OpenAI responded ' + response.status + ', attempt ' + (attempt + 1) + ':', data?.error?.code || data?.error?.type || '');
    if (response.status === 401 || response.status === 403) {
      throw tagged(new HttpError(502, 'The AI service refused the server credentials. An administrator must check OPENAI_API_KEY.'), 'auth');
    }
    if (response.status === 429 && data?.error?.code === 'insufficient_quota') {
      throw tagged(new HttpError(503, 'The AI service quota is used up. An administrator must check the OpenAI account billing.'), 'quota');
    }
    if (!RETRYABLE.has(response.status)) {
      throw tagged(new HttpError(502, 'The AI service rejected the request: ' + String(data?.error?.message || response.status).slice(0, 300)),
        response.status === 404 ? 'not_found' : 'bad_request');
    }
    if (attempt < retries) await sleepFn(retryAfterMs(response, attempt));
  }

  if (lastStatus === 429) {
    throw tagged(new HttpError(503, 'The AI service is busy (rate limited). Wait a few minutes and try again.', { 'retry-after': '60' }), 'rate_limited');
  }
  throw tagged(new HttpError(503, 'The AI service is temporarily unavailable (' + lastStatus + '). Try again in a few minutes.', { 'retry-after': '60' }), 'unavailable');
}

export function extractOutputText(response) {
  if (typeof response.output_text === 'string' && response.output_text) return response.output_text;
  for (const item of response.output || []) {
    if (item.type !== 'message') continue;
    for (const content of item.content || []) {
      if (content.type === 'output_text' && content.text) return content.text;
      if (content.type === 'refusal') throw tagged(new HttpError(422, 'The AI model declined this request. Review the material and try again.'), 'refusal');
    }
  }
  throw tagged(new HttpError(502, 'The AI service returned no text.'), 'bad_output');
}

export function parseJsonOutput(response) {
  try {
    return JSON.parse(extractOutputText(response));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw tagged(new HttpError(502, 'The AI service returned output that could not be read. Try again.'), 'bad_output');
  }
}
