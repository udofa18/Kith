/**
 * Shared rules for Kith's "help me draft a post" helper.
 *
 * Free accounts get a fixed number of AI drafts per UTC calendar month.
 * Premium accounts are unlimited. The server reserves and refunds trials
 * atomically; the client only mirrors what the server reports.
 */

export const AI_DRAFT_MONTHLY_TRIALS = 7;

/** The three feed post kinds the helper can write for. */
export type AiDraftKind = 'post' | 'shiplog' | 'feedback';

export type AiDraftResultType = 'draft' | 'clarify' | 'refusal';

/** What the client and API exchange to describe a user's allowance. */
export interface AiDraftUsage {
  unlimited: boolean;
  limit: number | null;
  used: number;
  remaining: number | null;
  /** UTC calendar month, `YYYY-MM`. */
  period: string;
  /** ISO timestamp of the next monthly reset, or null for unlimited plans. */
  resetsAt: string | null;
}

/** The shape stored at `aiDraftUsage/{uid}` (server-written). */
export interface AiDraftStoredUsage {
  period: string;
  used: number;
}

/** UTC calendar month key, e.g. `2027-01`. */
export function aiDraftPeriod(now = Date.now()): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** First moment of the next UTC month after `now`, as an ISO string. */
export function aiDraftResetsAt(now = Date.now()): string {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString();
}

/**
 * Trials already spent in the current month. A stored period from an earlier
 * month (or a missing/corrupt document) counts as zero, so the allowance
 * resets on the first request after the month turns over.
 */
export function aiDraftUsedInPeriod(
  stored: unknown,
  now = Date.now(),
  limit = AI_DRAFT_MONTHLY_TRIALS,
): number {
  const data = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null;
  if (!data || data.period !== aiDraftPeriod(now)) return 0;
  const raw = typeof data.used === 'number' && Number.isFinite(data.used) ? Math.floor(data.used) : 0;
  return Math.min(limit, Math.max(0, raw));
}

/** Build the allowance view for a free account that has used `used` drafts. */
export function freeAiDraftUsage(
  used: number,
  now = Date.now(),
  limit = AI_DRAFT_MONTHLY_TRIALS,
): AiDraftUsage {
  const clamped = Math.min(limit, Math.max(0, Math.floor(Number.isFinite(used) ? used : 0)));
  return {
    unlimited: false,
    limit,
    used: clamped,
    remaining: limit - clamped,
    period: aiDraftPeriod(now),
    resetsAt: aiDraftResetsAt(now),
  };
}

/** Unlimited allowance for Premium members. */
export function premiumAiDraftUsage(now = Date.now()): AiDraftUsage {
  return {
    unlimited: true,
    limit: null,
    used: 0,
    remaining: null,
    period: aiDraftPeriod(now),
    resetsAt: null,
  };
}

/** Turn a stored usage document into the allowance view for the current month. */
export function normalizeAiDraftUsage(
  stored: unknown,
  now = Date.now(),
  limit = AI_DRAFT_MONTHLY_TRIALS,
): AiDraftUsage {
  return freeAiDraftUsage(aiDraftUsedInPeriod(stored, now, limit), now, limit);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short, locale-independent reset label such as `1 Mar`. */
export function formatAiDraftReset(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}
