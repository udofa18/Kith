/**
 * Room-time policy for live event rooms.
 *
 * - Free hosts get one hour per room. Once that hour is (nearly) up, the host
 *   or a co-host can buy another 15 minutes for 200 XP, as many times as the
 *   caller can pay.
 * - Kith Premium hosts get unlimited minutes: instant rooms have no countdown
 *   at all, and scheduled rooms can be extended for free.
 *
 * The policy is always derived on the server from the event document, the
 * session document and the host's user document. Clients only render what the
 * API returns; they never decide how long a room lasts.
 */
import { toMillis } from './liveEventInfo.js';

export const FREE_ROOM_MINUTES = 60;
export const ROOM_EXTENSION_MINUTES = 15;
export const ROOM_EXTENSION_XP_COST = 200;
export const XP_EXTENSION_KIND = 'live_room_extension';
export const XP_EXTENSION_LABEL = 'Extended a live room (+15 min)';

export type HostPlan = 'free' | 'premium';

export interface RoomPolicy {
  hostPlan: HostPlan;
  /** True when the room has no countdown or cap (Premium instant rooms). */
  unlimited: boolean;
  extensionMinutes: number;
  /** XP charged to the caller for the next extension. Zero for Premium hosts. */
  extensionXpCost: number;
  /** Extensions bought so far for this room. */
  extensionCount: number;
  /** ISO deadline the room closes at, or null when there is no countdown. */
  deadline: string | null;
  deadlineMs: number | null;
}

/** Accepts numbers, ISO strings and Firestore Timestamps; returns finite ms or null. */
function timeMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value == null) return null;
  const ms = toMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * When the user's Premium period ends, in milliseconds, or null when no end is
 * recorded (lifetime / legacy grant). The largest readable mirror wins so a
 * stale field cannot cut a paid period short.
 */
export function premiumUntilMs(user: Record<string, any> | null | undefined): number | null {
  if (!user) return null;
  const values = [timeMs(user.premiumUntilMs), timeMs(user.premiumUntil)].filter(
    (value): value is number => value !== null,
  );
  return values.length ? Math.max(...values) : null;
}

/** Premium requires the flag plus an unexpired (or open-ended) paid period. */
export function isPremiumActive(user: Record<string, any> | null | undefined, now = Date.now()): boolean {
  if (!user || user.isPremium !== true) return false;
  const until = premiumUntilMs(user);
  return until === null || until > now;
}

/** The room's stored deadline: the earlier of `expiresAt` and `endDate` when both exist. */
export function rawRoomDeadlineMs(event: Record<string, any> | null | undefined): number | null {
  if (!event) return null;
  const values = [timeMs(event.expiresAt), timeMs(event.endDate)].filter(
    (value): value is number => value !== null,
  );
  return values.length ? Math.min(...values) : null;
}

export function isInstantRoom(event: Record<string, any> | null | undefined): boolean {
  return event?.type === 'instant' || event?.isInstant === true;
}

function extensionCountOf(session: Record<string, any> | null | undefined): number {
  const raw = Number(session?.extensionCount);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

export function resolveRoomPolicy(
  event: Record<string, any> | null | undefined,
  session: Record<string, any> | null | undefined,
  hostUser: Record<string, any> | null | undefined,
  now = Date.now(),
): RoomPolicy {
  const safeEvent = event ?? {};
  const premium = isPremiumActive(hostUser, now);
  const extensionCount = extensionCountOf(session);

  const base = {
    hostPlan: (premium ? 'premium' : 'free') as HostPlan,
    extensionMinutes: ROOM_EXTENSION_MINUTES,
    extensionXpCost: premium ? 0 : ROOM_EXTENSION_XP_COST,
    extensionCount,
  };

  // Premium instant rooms are unlimited: no countdown and nothing to extend.
  // This also frees older 30-minute instant rooms once their host is Premium.
  if (premium && isInstantRoom(safeEvent)) {
    return { ...base, unlimited: true, deadline: null, deadlineMs: null };
  }

  const raw = rawRoomDeadlineMs(safeEvent);
  let deadlineMs = raw;

  if (!premium) {
    const start = timeMs(safeEvent.startDate);
    if (start !== null) {
      // The free allowance grows only through extensions the server recorded.
      const cap = start + (FREE_ROOM_MINUTES + extensionCount * ROOM_EXTENSION_MINUTES) * 60_000;
      deadlineMs = raw === null ? cap : Math.min(raw, cap);
    }
  }

  return {
    ...base,
    unlimited: deadlineMs === null,
    deadline: deadlineMs === null ? null : new Date(deadlineMs).toISOString(),
    deadlineMs,
  };
}

/** True once the policy deadline has passed. Unlimited/no-countdown rooms never expire. */
export function isRoomDeadlinePassed(policy: RoomPolicy, now = Date.now()): boolean {
  return policy.deadlineMs !== null && now > policy.deadlineMs;
}
