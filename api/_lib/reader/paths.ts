/** Pure helpers for private product storage paths (no env or client imports). */

export type PrivateStorageLocation =
  | { backend: 'supabase'; bucket: 'private_products'; key: string }
  | { backend: 'firebase'; path: string };

/** Accepts both current `supabase://private_products/<key>` and legacy `private_products/<key>`. */
export function parsePrivateStoragePath(storagePath: string): PrivateStorageLocation | null {
  if (!storagePath) return null;
  if (storagePath.startsWith('supabase://')) {
    const rest = storagePath.slice('supabase://'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return null;
    const bucket = rest.slice(0, slash);
    const key = rest.slice(slash + 1);
    if (bucket !== 'private_products' || !key) return null;
    return { backend: 'supabase', bucket, key };
  }
  if (storagePath.startsWith('private_products/')) {
    return { backend: 'firebase', path: storagePath };
  }
  return null;
}

/** Only files the creator uploaded into their own private folder may be read or rendered. */
export function isPrivatePathOwnedBy(storagePath: string, ownerUid: string): boolean {
  if (!ownerUid) return false;
  const location = parsePrivateStoragePath(storagePath);
  if (!location) return false;
  const key = location.backend === 'supabase' ? location.key : location.path.slice('private_products/'.length);
  if (key.includes('..')) return false;
  return key.startsWith(`${ownerUid}/`);
}
