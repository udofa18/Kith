import { describe, expect, it } from 'vitest';
import {
  HANDLE_RE,
  RESERVED_HANDLES,
  fallbackHandle,
  handleFormatError,
  normalizeHandle,
} from '../src/lib/storefrontHandle';

describe('shop handles', () => {
  it('accepts 3–30 lowercase letters, numbers, hyphens and underscores', () => {
    for (const handle of ['abc', 'kith-shop', 'maker_01', 'a1b', 'x'.repeat(30)]) {
      expect(HANDLE_RE.test(handle)).toBe(true);
      expect(handleFormatError(handle)).toBeNull();
    }
  });

  it('rejects separators at the edges, short handles and uppercase input before normalising', () => {
    for (const handle of ['ab', '-shop', 'shop-', '_shop', 'shop_', 'kith shop', 'kith.shop', 'x'.repeat(31)]) {
      expect(HANDLE_RE.test(handle)).toBe(false);
      expect(handleFormatError(handle)).not.toBeNull();
    }
    // Uppercase is normalised, not rejected: pasted handles should just work.
    expect(HANDLE_RE.test('KithShop')).toBe(false);
    expect(handleFormatError('KithShop')).toBeNull();
  });

  it('rejects app routes so a shop cannot shadow a page', () => {
    for (const handle of ['studio', 'admin', 'marketplace', 'creators']) {
      expect(RESERVED_HANDLES.has(handle)).toBe(true);
      expect(handleFormatError(handle)).toMatch(/reserved/i);
    }
  });

  it('normalizes pasted input into a valid handle', () => {
    expect(normalizeHandle('  Kith Shop!  ')).toBe('kithshop');
    expect(normalizeHandle('@maker-01')).toBe('maker-01');
    expect(normalizeHandle('émile')).toBe('mile');
    expect(normalizeHandle('a'.repeat(40))).toHaveLength(30);
  });

  it('derives a stable fallback handle from a uid', () => {
    expect(fallbackHandle('9f8e7d6c-5b4a-3210-fedc-ba9876543210')).toBe('creator-9f8e7d6c5b');
    expect(fallbackHandle('!!!')).toBe('creator-member');
  });
});
