/**
 * Shop handle rules, shared by the studio form, the profile resolver and tests.
 *
 * A handle is a public URL segment (`/creators/<handle>`), so it is deliberately narrow: lowercase
 * ASCII, no leading or trailing separator, 3–30 characters. Reserved words are app routes that would
 * otherwise be shadowed by a shop.
 */

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/;

export const RESERVED_HANDLES = new Set([
  'admin',
  'api',
  'app',
  'articles',
  'billing',
  'creators',
  'dashboard',
  'events',
  'feed',
  'help',
  'library',
  'login',
  'marketplace',
  'onboarding',
  'payouts',
  'products',
  'profile',
  'settings',
  'studio',
  'support',
  'write',
]);

/** Lowercases and strips characters a handle cannot contain. Never returns more than 30 chars. */
export function normalizeHandle(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 30);
}

/**
 * Returns a human-readable problem with the handle, or null when it is well-formed.
 * Availability (taken/reserved) is checked separately against the database.
 */
export function handleFormatError(handle: string): string | null {
  const clean = handle.trim().toLowerCase();
  if (!HANDLE_RE.test(clean)) {
    return 'Use 3–30 lowercase letters, numbers, hyphens or underscores.';
  }
  if (RESERVED_HANDLES.has(clean)) {
    return 'That handle is reserved. Try another one.';
  }
  return null;
}

/** A stable fallback handle for a member with no usable username. */
export function fallbackHandle(uid: string): string {
  const clean = uid.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  return `creator-${clean.slice(0, 10) || 'member'}`;
}
