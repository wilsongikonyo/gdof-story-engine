import { aiError } from './errors.js';

// Checks a model's JSON against the small schemas this app uses (objects of
// strings, optionally with enum). Not every provider enforces the schema
// strictly, so every answer is checked here whichever provider wrote it.
// Unknown keys are dropped rather than trusted.
export function checkAgainstSchema(schema, value, label) {
  const fail = (why) => aiError('bad_output', label + ' returned a response in the wrong shape (' + why + '). Try again.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('not an object');
  const clean = {};
  for (const [key, rule] of Object.entries(schema.properties || {})) {
    const present = Object.prototype.hasOwnProperty.call(value, key);
    if (!present) {
      if ((schema.required || []).includes(key)) throw fail('missing ' + key);
      continue;
    }
    const item = value[key];
    if (rule.type === 'string' && typeof item !== 'string') throw fail(key + ' is not text');
    if (rule.enum && !rule.enum.includes(item)) throw fail(key + ' has an unsupported value');
    clean[key] = item;
  }
  return clean;
}
