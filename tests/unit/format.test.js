import { describe, expect, it } from 'vitest';
import { PUBLIC_LOAD_ERROR, isStoryId } from '../../src/lib/format.js';

describe('public page helpers', () => {
  it('accepts only well-formed story ids', () => {
    expect(isStoryId('de000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isStoryId('DE000000-0000-4000-8000-000000000001')).toBe(true);
    for (const bad of ['', null, undefined, 'not-a-uuid', 'de000000-0000-4000-8000-00000000000', 'de000000-0000-4000-8000-0000000000011', "1' or '1'='1"]) {
      expect(isStoryId(bad)).toBe(false);
    }
  });

  it('has a plain public error message without technical details', () => {
    expect(PUBLIC_LOAD_ERROR).not.toMatch(/sql|uuid|postgres|supabase|syntax/i);
  });
});
