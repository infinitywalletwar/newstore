import { describe, expect, it } from 'vitest';
import { suggestSlug } from './channel';

describe('channel', () => {
  it('Suggests_a_slug_catalog_accepts', () => {
    expect(suggestSlug('Pottery Hour')).toBe('pottery-hour');
    expect(suggestSlug('  Café Über   Clay! ')).toBe('cafe-uber-clay');
    expect(suggestSlug('R2-D2 & Friends')).toBe('r2-d2-friends');
    expect(suggestSlug('!!!')).toBe('');
    // At most 40 characters, and never a hyphen at the end of what is kept.
    const long = suggestSlug('The Very Long Name of a Channel About Pottery');
    expect(long).toBe('the-very-long-name-of-a-channel-about-po');
    expect(suggestSlug(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    for (const name of ['Pottery Hour', 'Café Über Clay', 'The Very Long Name of a Channel About Pottery']) {
      expect(suggestSlug(name)).toMatch(/^[a-z0-9-]{3,40}$/);
    }
  });
});
