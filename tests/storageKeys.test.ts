import { describe, expect, it } from 'vitest';
import { safeStorageKey, safeStorageSegment } from '../src/lib/storageKey';

describe('storage keys', () => {
  it('turns a design-export filename into a valid Supabase key', () => {
    expect(safeStorageSegment('—Pngtree—a golden question mark in_16321609.png')).toBe(
      'Pngtree-a-golden-question-mark-in_16321609.png',
    );
  });

  it('keeps readable ASCII and strips accents, emoji and runs of unsafe characters', () => {
    expect(safeStorageSegment('Café  🎉 menu (final).pdf')).toBe('Cafe-menu-final.pdf');
  });

  it('sanitises every segment but keeps the folder structure', () => {
    expect(safeStorageKey('uid-123/1796287967754_—Pngtree—a golden question mark in_16321609.png')).toBe(
      'uid-123/1796287967754_-Pngtree-a-golden-question-mark-in_16321609.png',
    );
  });

  it('preserves already-safe names and extensions', () => {
    expect(safeStorageSegment('cover_2026-12-03.png')).toBe('cover_2026-12-03.png');
  });

  it('caps a segment so a very long filename cannot overflow the key limit', () => {
    expect(safeStorageSegment('a'.repeat(400) + '.png')).toHaveLength(120);
  });
});
