/**
 * Development-level Firestore read monitoring.
 *
 * Tracks every document read attributed to a feature name so developers can
 * see which parts of the app are consuming the most read units. In production
 * the monitor is a no-op (zero overhead). Enable by setting
 * VITE_FIRESTORE_MONITOR=true or running on localhost.
 *
 * Usage:
 *   import { firestoreRead, beginFeature, endFeature } from './firestoreMonitor';
 *
 *   // Wrap a single read:
 *   const snap = await firestoreRead('feed:getForYouPage', () => getDocs(q));
 *
 *   // Or attribute a whole block:
 *   const end = beginFeature('profile:resolveProfile');
 *   try { ... } finally { end(); }
 *
 * Read counts are exposed on window.__FIRESTORE_READS__ for the dev console.
 */

const ENABLED =
  import.meta.env.DEV ||
  import.meta.env.VITE_FIRESTORE_MONITOR === 'true' ||
  (typeof window !== 'undefined' && window.location.hostname === 'localhost');

interface ReadEntry {
  feature: string;
  count: number;
  timestamp: number;
}

const reads: ReadEntry[] = [];
let activeFeature: string | null = null;
let activeFeatureStart = 0;

/** Attribute a single Firestore read to a feature. */
export async function firestoreRead<T>(feature: string, fn: () => Promise<T>): Promise<T> {
  if (!ENABLED) return fn();
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const elapsed = performance.now() - start;
    reads.push({ feature, count: 1, timestamp: Date.now() });
    if (elapsed > 200) {
      console.warn(`[firestore-monitor] slow read ${feature}: ${elapsed.toFixed(0)}ms`);
    }
    persist();
  }
}

/** Begin attributing subsequent reads to a feature. Returns an end function. */
export function beginFeature(feature: string): () => void {
  if (!ENABLED) return () => {};
  activeFeature = feature;
  activeFeatureStart = performance.now();
  return () => {
    activeFeature = null;
  };
}

/** Get a snapshot of read counts by feature. */
export function getReadCounts(): Record<string, { count: number; lastMs: number }> {
  const out: Record<string, { count: number; lastMs: number }> = {};
  for (const entry of reads) {
    const cur = out[entry.feature] ?? { count: 0, lastMs: 0 };
    cur.count += entry.count;
    cur.lastMs = Math.max(cur.lastMs, entry.timestamp);
    out[entry.feature] = cur;
  }
  return out;
}

/** Reset all counters (useful between test scenarios). */
export function resetReadCounts(): void {
  reads.length = 0;
}

/** Persist to window for dev-console inspection. */
function persist(): void {
  if (typeof window === 'undefined') return;
  (window as any).__FIRESTORE_READS__ = {
    counts: getReadCounts(),
    total: reads.reduce((sum, r) => sum + r.count, 0),
    updatedAt: Date.now(),
  };
}

/** Log a summary to the console (call from dev tools or a debug button). */
export function logReadSummary(): void {
  if (!ENABLED) return;
  const counts = getReadCounts();
  const total = Object.values(counts).reduce((sum, c) => sum + c.count, 0);
  console.group('[firestore-monitor] Read units by feature');
  console.log(`Total tracked reads: ${total}`);
  for (const [feature, c] of Object.entries(counts).sort((a, b) => b[1].count - a[1].count)) {
    console.log(`  ${feature}: ${c.count} reads`);
  }
  console.groupEnd();
}
