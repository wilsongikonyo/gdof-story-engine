import { aiError } from '../errors.js';
import { parseModelJson, providerBase, requestJson } from '../transport.js';

const LABEL = 'Google Gemini';
const base = (env) => providerBase(env, 'GEMINI_BASE_URL', 'https://generativelanguage.googleapis.com/v1beta');
// The key goes in a header, never in the URL, so it cannot end up in request logs.
const headers = (env) => ({ 'x-goog-api-key': env.GEMINI_API_KEY });
const modelPath = (model) => '/models/' + encodeURIComponent(String(model).replace(/^models\//, ''));

const BLOCKED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'LANGUAGE']);

function classify(status, data) {
  const err = data?.error || {};
  const detail = JSON.stringify(err).toLowerCase();
  if (status === 401 || status === 403 || detail.includes('api_key_invalid')) return { kind: 'auth', message: LABEL + ' refused the server credentials. An administrator must check GEMINI_API_KEY.' };
  if (status === 402 || (status === 429 && /quota_exceeded|exceeded your current quota/.test(detail))) return { kind: 'quota', message: LABEL + ' quota or prepaid credit is used up. An administrator must check the Google AI account.' };
  if (status === 404) return { kind: 'not_found', message: 'The configured ' + LABEL + ' model is not available to this account.' };
  if (status === 429) return { kind: 'rate_limited', message: LABEL + ' is busy (rate limited). Wait a few minutes and try again.' };
  if (status === 408 || status >= 500) return { kind: 'unavailable', message: LABEL + ' is temporarily unavailable (' + status + '). Try again in a few minutes.' };
  return { kind: 'bad_request', message: LABEL + ' rejected the request: ' + String(err.message || status).slice(0, 300) };
}

export const geminiProvider = {
  id: 'gemini',
  label: LABEL,
  secrets: ['GEMINI_API_KEY'],
  configured: (env) => Boolean(env.GEMINI_API_KEY),
  supportsImages: () => true,

  async generate(env, model, req, { timeoutMs, sleepFn, retries } = {}) {
    const parts = [{ text: req.text }];
    if (req.image) parts.push({ inlineData: { mimeType: req.image.mimeType, data: req.image.base64 } });
    const { data } = await requestJson({
      url: base(env) + modelPath(model) + ':generateContent',
      headers: headers(env),
      body: {
        systemInstruction: { parts: [{ text: req.instructions }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: req.schema, maxOutputTokens: req.maxOutputTokens },
      },
      label: LABEL, classify, timeoutMs, sleepFn, retries,
    });
    const candidate = data.candidates?.[0];
    if (data.promptFeedback?.blockReason || BLOCKED.has(candidate?.finishReason)) {
      throw aiError('refusal', 'The AI model declined this request. Review the material and try again.');
    }
    if (candidate?.finishReason === 'MAX_TOKENS') throw aiError('incomplete', 'The AI response was cut off before it finished. Try a shorter brief or try again.');
    const textOut = (candidate?.content?.parts || []).filter((part) => typeof part.text === 'string' && !part.thought).map((part) => part.text).join('');
    const usage = data.usageMetadata || {};
    return {
      data: parseModelJson(textOut, LABEL),
      usage: {
        input_tokens: usage.promptTokenCount ?? null,
        output_tokens: usage.candidatesTokenCount == null ? null : usage.candidatesTokenCount + (usage.thoughtsTokenCount || 0),
      },
    };
  },

  async checkModel(env, model) {
    const response = await fetch(base(env) + modelPath(model), { headers: headers(env), signal: AbortSignal.timeout(15000), redirect: 'manual' });
    await response.body?.cancel().catch(() => {});
    return response.status;
  },
};
