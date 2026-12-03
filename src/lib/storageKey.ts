/**
 * Supabase Storage only accepts a conservative character set in object keys. Phone cameras and
 * design exports routinely produce names with spaces, em dashes, emoji or accents, and the API
 * rejects the whole upload with "Invalid key". Keep each path segment readable, but safe.
 */
export function safeStorageSegment(segment: string): string {
  return segment
    .normalize('NFKD')
    // Strip combining accents after NFKD, so "Café" becomes "Cafe" rather than "Caf-".
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+\./g, '.')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/g, '');
}

export function safeStorageKey(key: string): string {
  return key
    .split('/')
    .map(safeStorageSegment)
    .filter(Boolean)
    .join('/');
}
