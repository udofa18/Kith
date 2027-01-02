/**
 * Collectible gift catalog and gifting limits.
 *
 * The database (`gift_catalog` + `live_gift_xp`) is the source of truth for
 * prices and enforcement; this module mirrors the same items for the picker
 * and for client-side validation/preview. Assets live in `public/gifts/`:
 *   - `<slug>.webp`      512px transparent still (picker, reduced-motion)
 *   - `<slug>.anim.webp` animated WebP loop (gift moment)
 */
import { isPremiumUserActive } from './liveRoomLimits';

export const FREE_DAILY_GIFT_XP = 1_000;
export const PREMIUM_DAILY_GIFT_XP = 10_000;
export const MAX_FREE_GIFT_XP = 1_000;
export const MAX_PREMIUM_GIFT_XP = 10_000;
/** Legends start at 1,500 XP and are reserved for active Premium senders. */
export const LEGEND_MIN_XP = 1_500;
/** Legacy emoji charms (Charms collection) cap at 20 XP. */
export const CHARM_MAX_XP = 20;
/** Backward-compatible ceiling for slug-less live gifts in the SQL RPC. */
export const LEGACY_RPC_MAX_GIFT_XP = 100;
export const LEGEND_PREMIUM_ERROR = 'Kith Legends are available to Premium members only';

export type GiftCollectionId = 'heirlooms' | 'legends';
export type GiftTabId = 'charms' | GiftCollectionId;

export interface GiftCollectionMeta {
  id: GiftTabId;
  label: string;
  tagline: string;
  minXp: number;
  maxXp: number;
  premiumOnly: boolean;
}

export const GIFT_COLLECTIONS: GiftCollectionMeta[] = [
  {
    id: 'charms',
    label: 'Charms',
    tagline: 'Classic charms · 5–20 XP',
    minXp: 5,
    maxXp: 20,
    premiumOnly: false,
  },
  {
    id: 'heirlooms',
    label: 'Heirlooms',
    tagline: 'Collectible heirlooms · 200–1,000 XP',
    minXp: 200,
    maxXp: 1_000,
    premiumOnly: false,
  },
  {
    id: 'legends',
    label: 'Legends',
    tagline: 'Premium legends · 1,500–10,000 XP',
    minXp: 1_500,
    maxXp: 10_000,
    premiumOnly: true,
  },
];

export interface CollectibleGift {
  slug: string;
  name: string;
  xp: number;
  collection: GiftCollectionId;
  tier: 'heirloom' | 'legend';
  still: string;
  animated: string;
  /** Playback length of the animated asset. */
  durationMs: number;
  /** False for one-shot clips that settle to the still instead of looping. */
  loop: boolean;
  premiumOnly: boolean;
  blurb: string;
}

function defineGift(
  slug: string,
  name: string,
  xp: number,
  collection: GiftCollectionId,
  durationMs: number,
  blurb: string,
  options: { loop?: boolean } = {},
): CollectibleGift {
  const tier = collection === 'legends' ? 'legend' : 'heirloom';
  return {
    slug,
    name,
    xp,
    collection,
    tier,
    still: `/gifts/${slug}.webp`,
    animated: `/gifts/${slug}.anim.webp`,
    durationMs,
    loop: options.loop ?? true,
    premiumOnly: collection === 'legends',
    blurb,
  };
}

export const COLLECTIBLE_GIFTS: CollectibleGift[] = [
  // Kith Heirlooms — 200–1,000 XP (free ceiling)
  defineGift('kith-crown', 'Kith Crown', 200, 'heirlooms', 2880, 'Velvet-cushioned crown'),
  defineGift('prism-heart', 'Prism Heart', 260, 'heirlooms', 2160, 'Iridescent heart trophy'),
  defineGift('guardian-lion', 'Guardian Lion', 350, 'heirlooms', 2160, 'Radiant golden protector'),
  defineGift('astral-globe', 'Astral Globe', 450, 'heirlooms', 2880, 'Ornate cosmic astrolabe'),
  defineGift('ember-phoenix', 'Ember Phoenix', 600, 'heirlooms', 2880, 'Crystalline phoenix rising'),
  defineGift('fortune-dragon', 'Fortune Dragon', 800, 'heirlooms', 3200, 'Teal dragon and glowing pearl'),
  defineGift('tree-of-kin', 'Tree of Kin', 1000, 'heirlooms', 2880, 'Jeweled crystal tree'),

  // Kith Legends — 1,500–10,000 XP (Premium senders)
  defineGift('sky-citadel', 'Sky Citadel', 1500, 'legends', 2880, 'Radiant floating castle'),
  defineGift(
    'coral-heirloom',
    'Coral Heirloom',
    2000,
    'legends',
    2880,
    'Luxurious coral necklace',
    // One-shot clip: beads assemble into a necklace, then settle to the still.
    { loop: false },
  ),
  defineGift('aurora-whale', 'Aurora Whale', 3000, 'legends', 2880, 'Ascending glass whale'),
  defineGift('kith-sun', 'Kith Sun', 4000, 'legends', 2880, 'Ornate celestial sun emblem'),
  defineGift('hall-of-kin', 'Hall of Kin', 5000, 'legends', 3200, 'Golden arch of the community'),
  defineGift('celestial-crown', 'Celestial Crown', 7500, 'legends', 2880, 'Crown among orbiting planets'),
  defineGift('kith-world', 'Kith World', 10000, 'legends', 3200, 'Rotating aurora world globe'),
];

export function collectibleBySlug(slug: string | null | undefined): CollectibleGift | null {
  if (!slug) return null;
  return COLLECTIBLE_GIFTS.find(gift => gift.slug === slug) ?? null;
}

export function collectiblesInCollection(collection: GiftCollectionId): CollectibleGift[] {
  return COLLECTIBLE_GIFTS.filter(gift => gift.collection === collection);
}

export function dailyGiftAllowance(isPremium: boolean): number {
  return isPremium ? PREMIUM_DAILY_GIFT_XP : FREE_DAILY_GIFT_XP;
}

export function maxGiftAmount(isPremium: boolean): number {
  return isPremium ? MAX_PREMIUM_GIFT_XP : MAX_FREE_GIFT_XP;
}

/** Why a collectible cannot be sent by this sender, or null when it can. */
export function giftLockedReason(
  gift: Pick<CollectibleGift, 'premiumOnly' | 'xp'>,
  isPremium: boolean,
): string | null {
  if ((gift.premiumOnly || gift.xp >= LEGEND_MIN_XP) && !isPremium) {
    return LEGEND_PREMIUM_ERROR;
  }
  if (gift.xp > maxGiftAmount(isPremium)) {
    return isPremium ? 'Gift amount is too high' : 'Gifts above 1,000 XP require Kith Premium';
  }
  return null;
}

function timeMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  const maybe = value as { toDate?: () => Date; toMillis?: () => number; seconds?: number } | null;
  if (maybe && typeof maybe.toMillis === 'function') {
    const ms = maybe.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (maybe && typeof maybe.toDate === 'function') {
    const ms = maybe.toDate().getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (maybe && typeof maybe.seconds === 'number') return maybe.seconds * 1000;
  return null;
}

/** UTC calendar day key (`YYYY-MM-DD`), matching the SQL daily reset. */
export function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Remaining daily gifting allowance as of `nowMs`.
 *
 * Mirrors `live_gift_xp`: the allowance resets on the UTC calendar day, is
 * 1,000 XP for free members and 10,000 XP for active Premium members, and a
 * downgrade clamps any stored remainder to the new allowance.
 */
export function effectiveDailyRemaining(
  user: Record<string, any> | null | undefined,
  nowMs = Date.now(),
): number {
  const premium = isPremiumUserActive(user, nowMs);
  const allowance = dailyGiftAllowance(premium);
  if (!user) return allowance;

  const lastReset = timeMs(user.lastGiftingReset ?? user.last_gifting_reset);
  if (lastReset === null || utcDayKey(lastReset) !== utcDayKey(nowMs)) return allowance;

  const raw = user.dailyGiftingRemaining ?? user.daily_gifting_remaining;
  const stored = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : allowance;
  return Math.max(0, Math.min(stored, allowance));
}
