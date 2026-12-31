import { AI_ERROR, aiError, allowsFallback, errorKind, redactSecrets } from './errors.js';
import { AI_TASKS, PROVIDERS, resolveTaskChain } from './config.js';
import { checkAgainstSchema } from './schema.js';

export { AI_TASKS, PROVIDERS, resolveTaskChain };

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MIN_ATTEMPT_MS = 5000;

// One structured log line per provider attempt: task, provider, model,
// outcome, timing and token counts. Never prompts, story text, images or keys.
function logAttempt(entry) {
  console.log(JSON.stringify({ event: 'ai_call', ...entry }));
}

function notConfigured(task, chain) {
  const label = AI_TASKS[task].label;
  if (!chain.length) return aiError('not_configured', 'No AI provider is approved for ' + label + '. An administrator must approve one.');
  const secrets = [...new Set(chain.flatMap((entry) => PROVIDERS[entry.provider].secrets))];
  return aiError('not_configured', 'The AI service is not configured for ' + label + '. An administrator must set ' + secrets.join(' or ') + '.');
}

// Fails early (before research or uploads are fetched) when no provider
// approved for the task is configured.
export function assertTaskConfigured(env, task) {
  const chain = resolveTaskChain(env, task);
  if (!chain.some((entry) => PROVIDERS[entry.provider].configured(env))) throw notConfigured(task, chain);
}

// Runs one AI task with the providers approved for it, in order.
//   req: { instructions, text, image?: { mimeType, base64 }, schema, schemaName, maxOutputTokens }
// Moves to the next approved provider only for failures that allow it
// (credentials, quota, rate limit, outage, missing model, unreadable answer).
// A refusal or a rejected request stops at once. Providers not approved for
// the task are never contacted.
export async function runAiTask(env, task, req, { sleepFn = realSleep, now = Date.now, override } = {}) {
  const chain = resolveTaskChain(env, task, override);
  const deadline = now() + (Number(env.AI_TOTAL_TIMEOUT_MS) || 150000);
  const attempts = [];
  let lastError = null;
  let tried = 0;

  for (let index = 0; index < chain.length; index++) {
    const { provider: id, model } = chain[index];
    const provider = PROVIDERS[id];
    const base = { task, provider: id, model, position: index };

    if (!provider.configured(env)) {
      attempts.push({ ...base, outcome: 'skipped', error_kind: 'not_configured' });
      logAttempt(attempts.at(-1));
      continue;
    }
    if (req.image && !provider.supportsImages(env)) {
      attempts.push({ ...base, outcome: 'skipped', error_kind: 'unsupported' });
      logAttempt(attempts.at(-1));
      continue;
    }
    const remaining = deadline - now();
    if (remaining < MIN_ATTEMPT_MS) {
      attempts.push({ ...base, outcome: 'skipped', error_kind: 'unavailable', reason: 'time budget used' });
      logAttempt(attempts.at(-1));
      break;
    }

    tried += 1;
    const started = now();
    const isLast = index === chain.length - 1;
    try {
      const out = await provider.generate(env, model, req, {
        timeoutMs: Math.min(90000, remaining), sleepFn, retries: isLast ? 2 : 1,
      });
      const data = checkAgainstSchema(req.schema, out.data, provider.label);
      attempts.push({ ...base, outcome: 'ok', fallback: tried > 1, latency_ms: now() - started, ...out.usage });
      logAttempt(attempts.at(-1));
      return { data, provider: id, model, usage: out.usage, fallback_used: tried > 1, attempts };
    } catch (error) {
      const kind = errorKind(error);
      if (!kind) throw error;
      error.message = redactSecrets(error.message, env);
      attempts.push({ ...base, outcome: 'failed', error_kind: kind, latency_ms: now() - started });
      logAttempt(attempts.at(-1));
      if (!allowsFallback(kind)) throw error;
      lastError = error;
    }
  }

  if (!tried) {
    if (attempts.some((item) => item.error_kind === 'unsupported') && attempts.every((item) => ['unsupported', 'not_configured'].includes(item.error_kind))) {
      throw aiError('unsupported', 'None of the configured providers approved for ' + AI_TASKS[task].label + ' can read images. An administrator must approve one that can.');
    }
    throw notConfigured(task, chain);
  }
  if (tried === 1) throw lastError;
  const failed = attempts.filter((item) => item.outcome === 'failed');
  const summary = failed.map((item) => PROVIDERS[item.provider].label + ': ' + AI_ERROR[item.error_kind].label).join('; ');
  throw aiError(errorKind(lastError), 'No approved AI provider could complete ' + AI_TASKS[task].label + ' (' + summary + '). Try again later.',
    lastError?.headers?.['retry-after'] ? { 'retry-after': '60' } : {});
}

// Admin "Check AI services": which providers are configured, which tasks
// approve them, and whether each approved model is available. Never returns
// credential values.
export async function checkAiProviders(env) {
  const result = {};
  for (const [id, provider] of Object.entries(PROVIDERS)) {
    result[id] = { label: provider.label, configured: provider.configured(env), images: provider.supportsImages(env), tasks: {}, models: [] };
    const notice = provider.notice?.(env);
    if (notice) result[id].notice = notice;
  }
  const pairs = new Map();
  for (const task of Object.keys(AI_TASKS)) {
    for (const entry of resolveTaskChain(env, task)) {
      (result[entry.provider].tasks[task] ||= []).push(entry.model);
      pairs.set(entry.provider + '\u0000' + entry.model, entry);
    }
  }
  // Checked in parallel (each has a 15 s limit), so one click cannot hold the
  // request for minutes when many models are approved.
  await Promise.all([...pairs.values()].map(async ({ provider: id, model }) => {
    const item = { model, ok: false, message: '' };
    if (!result[id].configured) item.message = 'Not configured (' + PROVIDERS[id].secrets.join(', ') + ' not set).';
    else {
      try {
        const status = await PROVIDERS[id].checkModel(env, model);
        if (status >= 200 && status < 300) { item.ok = true; item.message = 'Credentials accepted and model ' + model + ' is available.'; }
        else if (status === 401 || status === 403) item.message = 'The provider refused the credentials (' + status + ').';
        else if (status === 404) item.message = 'The model ' + model + ' is not available to this account.';
        else item.message = 'The provider responded ' + status + '. Try again later.';
      } catch {
        item.message = 'The provider did not respond.';
      }
    }
    result[id].models.push(item);
  }));
  for (const entry of Object.values(result)) entry.models.sort((x, y) => x.model.localeCompare(y.model));
  return result;
}
