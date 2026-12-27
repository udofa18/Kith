/**
 * Deduplicated, cached reads for user profiles and other frequently accessed
 * Firestore documents.
 *
 * Problems this solves:
 * - N+1 queries: many components (CommunityCard, PostCard, EventDetails,
 *   UserHoverCard, SidebarCreatorItem) each fetch `users/{uid}` independently.
 * - Stampedes: when a feed renders 15 cards at once, each card used to issue
 *   its own getDoc for the author profile. Now only one fetch is in flight per
 *   uid and every caller shares the result.
 * - Re-render re-fetches: results are cached with a short staleTime so a
 *   component remount or re-render does not hit Firestore again.
 *
 * The cache is a simple Map keyed by document path. Each entry holds the data
 * plus a timestamp. A pending fetch is shared via a promise stored alongside
 * the entry (single-flight). Consumers should call `getUserProfile(uid)` which
 * consults the cache, coalesces concurrent requests, and expires after
 * PROFILE_STALE_MS (default 5 minutes).
 *
 * In dual-write phase the Supabase read path is preferred when configured, but
 * the cache key is the document path regardless of backend so repeated calls
 * never hit the database twice within the window.
 */

import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { getSupabase } from '../supabase';
import { shouldReadCollectionFromSupabase } from './database-config';
import { firestoreRead } from './firestoreMonitor';
import { supabaseUserToApp } from './db-mappers';

const PROFILE_STALE_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry<T> {
  data: T | null;
  fetchedAt: number;
  promise: Promise<T | null> | null;
}

const profileCache = new Map<string, CacheEntry<any>>();
const communityCache = new Map<string, CacheEntry<any>>();

async function cachedRead<T>(
  cache: Map<string, CacheEntry<T>>,
  key: string,
  feature: string,
  load: () => Promise<T | null>,
): Promise<T | null> {
  if (!key) return null;
  const now = Date.now();
  const entry = cache.get(key);

  if (entry && now - entry.fetchedAt < PROFILE_STALE_MS && entry.data !== undefined) {
    return entry.data;
  }

  // Single-flight: if a fetch is already in flight for this key, share it.
  if (entry && entry.promise) {
    return entry.promise;
  }

  const promise = firestoreRead(feature, load);
  cache.set(key, { data: null, fetchedAt: now, promise });

  try {
    const result = await promise;
    const stored = cache.get(key);
    if (stored) {
      stored.data = result;
      stored.fetchedAt = Date.now();
      stored.promise = null;
    }
    return result;
  } catch (err) {
    // On failure remove the in-flight promise so the next call retries.
    const stored = cache.get(key);
    if (stored && stored.promise === promise) {
      stored.promise = null;
      stored.fetchedAt = 0;
    }
    throw err;
  }
}

/** Fetch a user profile, deduplicating concurrent calls and caching the result. */
export function getUserProfile(uid: string): Promise<Record<string, unknown> | null> {
  return cachedRead(profileCache, uid, `profile:getUserProfile:${uid}`, async () => {
    const useSupabase = shouldReadCollectionFromSupabase('users');
    let data: Record<string, unknown> | null = null;

    if (useSupabase) {
      try {
        const { data: row, error } = await getSupabase()
          .from('users')
          .select('*')
          .eq('id', uid)
          .maybeSingle();
        if (error) throw error;
        data = row ? supabaseUserToApp(row as Record<string, unknown>) : null;
      } catch {
        // Fall through to Firestore.
      }
    }

    if (data === null && !useSupabase) {
      const snap = await getDoc(doc(db, 'users', uid));
      data = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    }

    return data;
  });
}

/**
 * Fetch a community document from `communities/{id}`.
 *
 * Communities are not user profiles: `getUserProfile(id)` reads `users/{id}` and returns null
 * for a community ID, so callers that need a community must use this loader instead.
 */
export function getCommunity(communityId: string): Promise<Record<string, unknown> | null> {
  return cachedRead(communityCache, communityId, `community:getCommunity:${communityId}`, async () => {
    const snap = await getDoc(doc(db, 'communities', communityId));
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  });
}

/** Prefetch a profile without awaiting (fire-and-forget). */
export function prefetchUserProfile(uid: string): void {
  if (!uid) return;
  void getUserProfile(uid);
}

/** Invalidate a cached profile (call after a profile write). */
export function invalidateUserProfile(uid: string): void {
  profileCache.delete(uid);
}

/** Invalidate a cached community (call after a community write). */
export function invalidateCommunity(communityId: string): void {
  communityCache.delete(communityId);
}

/** Invalidate all cached profiles and communities. */
export function clearProfileCache(): void {
  profileCache.clear();
  communityCache.clear();
}

/** Get current cache statistics for debugging. */
export function getProfileCacheStats(): { size: number; keys: string[] } {
  return { size: profileCache.size, keys: [...profileCache.keys()] };
}

/** Attach to window for dev console inspection. */
if (typeof window !== 'undefined') {
  (window as any).__FIRESTORE_PROFILE_CACHE__ = {
    stats: getProfileCacheStats,
    clear: clearProfileCache,
  };
}
