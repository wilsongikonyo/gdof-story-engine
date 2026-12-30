import { createResponse, parseJsonOutput } from '../../openai.js';
import { dataUrl } from '../transport.js';

const base = (env) => (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

// OpenAI through the existing, tested Responses API client.
export const openaiProvider = {
  id: 'openai',
  label: 'OpenAI',
  secrets: ['OPENAI_API_KEY'],
  configured: (env) => Boolean(env.OPENAI_API_KEY),
  supportsImages: () => true,

  async generate(env, model, req, { timeoutMs, sleepFn, retries } = {}) {
    const input = req.image
      ? [{ role: 'user', content: [
        { type: 'input_text', text: req.text },
        { type: 'input_image', image_url: dataUrl(req.image) },
      ] }]
      : req.text;
    const data = await createResponse(env, {
      model,
      instructions: req.instructions,
      input,
      max_output_tokens: req.maxOutputTokens,
      text: { format: { type: 'json_schema', name: req.schemaName, strict: true, schema: req.schema } },
    }, { timeoutMs, sleepFn, retries });
    return {
      data: parseJsonOutput(data),
      usage: { input_tokens: data.usage?.input_tokens ?? null, output_tokens: data.usage?.output_tokens ?? null },
    };
  },

  async checkModel(env, model) {
    const response = await fetch(base(env) + '/models/' + encodeURIComponent(model), {
      headers: { authorization: 'Bearer ' + env.OPENAI_API_KEY }, signal: AbortSignal.timeout(15000), redirect: 'manual',
    });
    await response.body?.cancel().catch(() => {});
    return response.status;
  },
};
