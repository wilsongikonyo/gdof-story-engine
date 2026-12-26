import { describe, expect, it } from 'vitest';
import * as entry from '../../worker/index.js';

// The Workers runtime treats every named export of the entry module as an
// entrypoint; a plain value (string, helper function) stops the Worker from
// starting ("Incorrect type for map entry"). Only the default handler may be
// exported. wrangler's dry run and Node-based tests do not catch this.
describe('worker entry module', () => {
  it('exports only the default handler object', () => {
    expect(Object.keys(entry)).toEqual(['default']);
    expect(typeof entry.default.fetch).toBe('function');
    expect(typeof entry.default.scheduled).toBe('function');
  });
});
