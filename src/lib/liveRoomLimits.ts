/**
 * Client-side mirror of the server room-time policy.
 *
 * Free rooms get one hour; hosts/co-hosts can buy +15 minutes for 200 XP.
 * Kith Premium hosts get unlimited minutes. The server is authoritative — the
 * client only uses these helpers to render the countdown and validate the
 * create-event form before saving.
 */

export const FREE_ROOM_MINUTES = 60;
export const ROOM_EXTENSION_MINUTES = 15;
export const ROOM_EXTENSION_XP_COST = 200;
/** Instant rooms for Premium hosts use a far-future `endDate` so the event schema stays valid. */
export const PREMIUM_UNLIMITED_PLACEHOLDER_YEARS = 100;

export type HostPlan = 'free' | 'premium';

export interface LiveRoomPolicy {
  hostPlan: HostPlan;
  unlimited: boolean;
  extensionMinutes: number;
  /** XP charged for the next extension: 200 for free hosts, 0 for Premium. */
  extensionXpCost: number;
  extensionCount: number;
  deadline: string | null;
  deadlineMs: number | null;
}

export interface InstantRoomWindow {
  isPremium: boolean;
  startDate: string;
  endDate: string;
  /** Absent for Premium instant rooms, which have no expiry. */
  expiresAt: string | null;
}

function timeMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  const maybe = value as { toMillis?: () => number; seconds?: number } | null;
  if (maybe && typeof maybe.toMillis === 'function') {
    const ms = maybe.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (maybe && typeof maybe.seconds === 'number') return maybe.seconds * 1000;
  return null;
}

/** Mirrors `isPremiumActive` on the server: flag true and period not expired. */
export function isPremiumUserActive(user: Record<string, any> | null | undefined, now = Date.now()): boolean {
  if (!user || user.isPremium !== true) return false;
  const until = [timeMs(user.premiumUntilMs), timeMs(user.premiumUntil)].filter(
    (value): value is number => value !== null,
  );
  // No readable end means an open-ended / legacy Premium grant.
  return until.length === 0 || Math.max(...until) > now;
}

/** Earlier of the event's `expiresAt` and `endDate`, in ms. */
export function rawRoomDeadlineMs(event: Record<string, any> | null | undefined): number | null {
  if (!event) return null;
  const values = [timeMs(event.expiresAt), timeMs(event.endDate)].filter(
    (value): value is number => value !== null,
  );
  return values.length ? Math.min(...values) : null;
}

/**
 * The live countdown deadline for a room, derived from the freshest event and
 * session snapshots plus the server-provided policy.
 *
 * - Premium instant rooms have no countdown (`null`).
 * - Free rooms are capped at `startDate + 60m + extensionCount * 15m`, even when
 *   the scheduled end date is later (legacy events), and each extension the
 *   server records raises both the stored deadline and the cap together.
 */
export function effectiveRoomDeadlineMs(
  event: Record<string, any> | null | undefined,
  session: { extensionCount?: number | null } | null | undefined,
  policy: Pick<LiveRoomPolicy, 'hostPlan' | 'unlimited' | 'extensionCount' | 'deadlineMs'> | null | undefined,
): number | null {
  if (!event) return policy?.deadlineMs ?? null;

  const isInstant = event.type === 'instant' || event.isInstant === true;
  // Premium instant rooms are unlimited, including older 30-minute instant
  // rooms whose host now has Premium.
  if (isInstant && policy?.hostPlan === 'premium') return null;
  if (isInstant && policy?.unlimited && policy.deadlineMs === null) return null;

  const raw = rawRoomDeadlineMs(event);
  if (policy?.hostPlan === 'premium') return raw;

  const start = timeMs(event.startDate);
  if (start === null) return raw;

  const sessionCount =
    typeof session?.extensionCount === 'number' && Number.isFinite(session.extensionCount)
      ? Math.max(0, Math.floor(session.extensionCount))
      : null;
  const count = sessionCount ?? Math.max(0, Math.floor(Number(policy?.extensionCount) || 0));
  const cap = start + (FREE_ROOM_MINUTES + count * ROOM_EXTENSION_MINUTES) * 60_000;
  return raw === null ? cap : Math.min(raw, cap);
}

/** Dates for a newly created instant room. Premium hosts get no expiry. */
export function instantRoomWindow(isPremium: boolean, nowMs = Date.now()): InstantRoomWindow {
  const startDate = new Date(nowMs).toISOString();
  if (isPremium) {
    const endDate = new Date(
      nowMs + PREMIUM_UNLIMITED_PLACEHOLDER_YEARS * 365.25 * 24 * 60 * 60 * 1000,
    ).toISOString();
    return { isPremium: true, startDate, endDate, expiresAt: null };
  }
  const endDate = new Date(nowMs + FREE_ROOM_MINUTES * 60_000).toISOString();
  return { isPremium: false, startDate, endDate, expiresAt: endDate };
}

/** Human label for an extension button, e.g. `+15 min · 200 XP` or `+15 min · Free`. */
export function extensionButtonLabel(policy: Pick<LiveRoomPolicy, 'extensionXpCost'> | null | undefined): string {
  const cost = policy?.extensionXpCost ?? ROOM_EXTENSION_XP_COST;
  return cost > 0 ? `+${ROOM_EXTENSION_MINUTES} min · ${cost} XP` : `+${ROOM_EXTENSION_MINUTES} min · Free`;
}

/**
 * Why a free host cannot schedule this event, or null when the dates are fine.
 * Editing an event without moving its dates is always allowed so an already
 * extended room can still have its title or description fixed.
 */
export function freeScheduleError(
  startIso: string,
  endIso: string,
  isPremiumHost: boolean,
  original?: { startDate?: unknown; endDate?: unknown } | null,
): string | null {
  if (isPremiumHost) return null;
  const start = timeMs(startIso);
  const end = timeMs(endIso);
  if (start === null || end === null) return null;
  if (original && sameInstant(original.startDate, startIso) && sameInstant(original.endDate, endIso)) return null;
  if (end - start > FREE_ROOM_MINUTES * 60_000) {
    return `Free rooms can run for up to ${FREE_ROOM_MINUTES} minutes. Upgrade to Premium for unlimited events, or extend while live for ${ROOM_EXTENSION_XP_COST} XP per ${ROOM_EXTENSION_MINUTES} minutes.`;
  }
  return null;
}

function sameInstant(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return a === b;
  if (a === b) return true;
  const am = timeMs(a);
  const bm = timeMs(b);
  return am !== null && bm !== null && am === bm;
}
