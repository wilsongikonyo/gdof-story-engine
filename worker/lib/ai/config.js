import { DEFAULT_MODEL } from '../openai.js';
import { anthropicProvider } from './providers/anthropic.js';
import { compatibleProvider } from './providers/compatible.js';
import { geminiProvider } from './providers/gemini.js';
import { openaiProvider } from './providers/openai.js';

export const PROVIDERS = {
  openai: openaiProvider,
  anthropic: anthropicProvider,
  gemini: geminiProvider,
  compatible: compatibleProvider,
};

// The four tasks an administrator approves providers for, separately.
// drafting:   manual briefs, which can contain testimonies and personal details
// research:   ReliefWeb research and document analysis
// captioning: story photographs, which can show identifiable people
// refinement: editorial rewriting of an existing draft
export const AI_TASKS = {
  drafting: { label: 'story drafting', env: 'AI_DRAFTING_PROVIDERS' },
  research: { label: 'research and document analysis', env: 'AI_RESEARCH_PROVIDERS' },
  captioning: { label: 'image captioning', env: 'AI_CAPTIONING_PROVIDERS' },
  refinement: { label: 'editorial refinement', env: 'AI_REFINEMENT_PROVIDERS' },
};

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;
const MAX_CHAIN = 4;

// The ordered list of providers approved for a task: the first is the
// primary, the rest are the only fallbacks that task may ever use.
//
// Phase 1 reads it from a Worker variable such as
//   AI_DRAFTING_PROVIDERS = "openai:gpt-6.2-sol, anthropic:claude-sonnet-5-6"
// ("provider:model", split at the first colon, so Ollama tags like
// "compatible:llama3.1:8b" work). An unset variable keeps today's behaviour:
// OpenAI with OPENAI_MODEL. An empty value turns AI off for that task.
// Phase 2 passes the administrator's saved settings as `override`.
export function resolveTaskChain(env, task, override) {
  const spec = AI_TASKS[task];
  if (!spec) throw new Error('Unknown AI task: ' + task);
  const raw = override !== undefined ? override : env[spec.env];
  if (raw === undefined || raw === null) return [{ provider: 'openai', model: env.OPENAI_MODEL || DEFAULT_MODEL }];

  const entries = Array.isArray(raw) ? raw : String(raw).split(',');
  const chain = [];
  for (const item of entries) {
    const text = typeof item === 'string' ? item.trim() : '';
    const pair = typeof item === 'object' && item
      ? { provider: String(item.provider || ''), model: String(item.model || '') }
      : { provider: text.split(':')[0], model: text.includes(':') ? text.slice(text.indexOf(':') + 1) : '' };
    const provider = pair.provider.trim().toLowerCase();
    let model = pair.model.trim();
    if (!text && typeof item !== 'object') continue;
    if (!PROVIDERS[provider]) { console.warn('AI config: unknown provider ignored for ' + task); continue; }
    if (!model && provider === 'openai') model = env.OPENAI_MODEL || DEFAULT_MODEL;
    if (!MODEL_RE.test(model)) { console.warn('AI config: invalid model ignored for ' + task + ' (' + provider + ')'); continue; }
    if (chain.some((entry) => entry.provider === provider && entry.model === model)) continue;
    chain.push({ provider, model });
    if (chain.length === MAX_CHAIN) break;
  }
  return chain;
}
