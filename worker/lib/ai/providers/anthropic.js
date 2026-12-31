import { aiError } from '../errors.js';
import { parseModelJson, providerBase, requestJson } from '../transport.js';

const LABEL = 'Anthropic Claude';
const base = (env) => providerBase(env, 'ANTHROPIC_BASE_URL', 'https://api.anthropic.com');
const headers = (env) => ({ 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': env.ANTHROPIC_VERSION || '2026-10-21' });

// Claude API errors: https://platform.claude.com/docs/en/api/errors
function classify(status, data) {
  const code = data?.error?.details?.error_code;
  if (status === 401 || status === 403) return { kind: 'auth', message: LABEL + ' refused the server credentials. An administrator must check ANTHROPIC_API_KEY.' };
  if (status === 402 || code === 'enforced_spend_limit_reached') return { kind: 'quota', message: LABEL + ' has reached its billing or spend limit. An administrator must check the Anthropic account.' };
  if (status === 404) return { kind: 'not_found', message: 'The configured ' + LABEL + ' model is not available to this account.' };
  if (status === 429) return { kind: 'rate_limited', message: LABEL + ' is busy (rate limited). Wait a few minutes and try again.' };
  if (status === 408 || status === 409 || status >= 500) return { kind: 'unavailable', message: LABEL + ' is temporarily unavailable (' + status + '). Try again in a few minutes.' };
  return { kind: 'bad_request', message: LABEL + ' rejected the request: ' + String(data?.error?.message || status).slice(0, 300) };
}

export const anthropicProvider = {
  id: 'anthropic',
  label: LABEL,
  secrets: ['ANTHROPIC_API_KEY'],
  configured: (env) => Boolean(env.ANTHROPIC_API_KEY),
  supportsImages: () => true,

  async generate(env, model, req, { timeoutMs, sleepFn, retries } = {}) {
    const content = req.image
      ? [{ type: 'image', source: { type: 'base64', media_type: req.image.mimeType, data: req.image.base64 } }, { type: 'text', text: req.text }]
      : req.text;
    const { data } = await requestJson({
      url: base(env) + '/v1/messages',
      headers: headers(env),
      body: {
        model,
        max_tokens: req.maxOutputTokens,
        system: req.instructions,
        messages: [{ role: 'user', content }],
        output_config: { format: { type: 'json_schema', schema: req.schema } },
      },
      label: LABEL, classify, timeoutMs, sleepFn, retries,
    });
    if (data.stop_reason === 'refusal') throw aiError('refusal', 'The AI model declined this request. Review the material and try again.');
    if (data.stop_reason === 'max_tokens') throw aiError('incomplete', 'The AI response was cut off before it finished. Try a shorter brief or try again.');
    const textOut = (data.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('');
    return {
      data: parseModelJson(textOut, LABEL),
      usage: { input_tokens: data.usage?.input_tokens ?? null, output_tokens: data.usage?.output_tokens ?? null },
    };
  },

  async checkModel(env, model) {
    const response = await fetch(base(env) + '/v1/models/' + encodeURIComponent(model), { headers: headers(env), signal: AbortSignal.timeout(15000), redirect: 'manual' });
    await response.body?.cancel().catch(() => {});
    return response.status;
  },
};
