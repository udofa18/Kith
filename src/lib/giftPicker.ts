/**
 * Shared selection model for gift pickers across live rooms, chats and posts.
 *
 * A `GiftPick` points at either a legacy emoji charm (`LIVE_GIFTS`) or a
 * collectible catalog item (`COLLECTIBLE_GIFTS`). `resolveGiftPick` joins it
 * to the display name, XP cost and Premium lock reason so every surface shows
 * and sends the same thing.
 */
import {
  COLLECTIBLE_GIFTS,
  LEGEND_PREMIUM_ERROR,
  collectibleBySlug,
  collectiblesInCollection,
  giftLockedReason,
  type CollectibleGift,
  type GiftTabId,
} from './giftCatalog';
import { LIVE_GIFTS, type LiveGift } from './liveGifts';

export type GiftPick =
  | { kind: 'charm'; id: string }
  | { kind: 'collectible'; slug: string };

export interface ResolvedGiftPick {
  pick: GiftPick;
  kind: 'charm' | 'collectible';
  /** Charm id or collectible slug. */
  id: string;
  name: string;
  xp: number;
  /** Present for legacy emoji charms. */
  emoji?: string;
  /** Present for collectibles. */
  slug?: string;
  collection: GiftTabId;
  collectible?: CollectibleGift;
  lockReason: string | null;
}

export function charmPick(charm: Pick<LiveGift, 'id'> | string): GiftPick {
  return { kind: 'charm', id: typeof charm === 'string' ? charm : charm.id };
}

export function collectiblePick(gift: Pick<CollectibleGift, 'slug'> | string): GiftPick {
  return { kind: 'collectible', slug: typeof gift === 'string' ? gift : gift.slug };
}

/** The item a picker should select first when opening a collection tab. */
export function pickForTab(tab: GiftTabId): GiftPick {
  if (tab === 'charms') return charmPick(LIVE_GIFTS[0]);
  const first = collectiblesInCollection(tab)[0] ?? COLLECTIBLE_GIFTS[0];
  return collectiblePick(first);
}

/** True when `pick` belongs to the given tab. */
export function pickBelongsToTab(pick: GiftPick | null | undefined, tab: GiftTabId): boolean {
  if (!pick) return false;
  if (tab === 'charms') return pick.kind === 'charm';
  if (pick.kind !== 'collectible') return false;
  const gift = collectibleBySlug(pick.slug);
  return gift?.collection === tab;
}

/**
 * Keeps the current pick when it is still in the new tab, otherwise selects
 * the first item in that tab (e.g. switching from Charms to Legends).
 */
export function pickForTabChange(current: GiftPick | null | undefined, tab: GiftTabId): GiftPick {
  if (pickBelongsToTab(current, tab)) return current as GiftPick;
  return pickForTab(tab);
}

export function resolveGiftPick(
  pick: GiftPick | null | undefined,
  isPremium: boolean,
): ResolvedGiftPick | null {
  if (!pick) return null;

  if (pick.kind === 'charm') {
    const charm = LIVE_GIFTS.find(item => item.id === pick.id);
    if (!charm) return null;
    return {
      pick,
      kind: 'charm',
      id: charm.id,
      name: charm.name,
      xp: charm.cost,
      emoji: charm.emoji,
      collection: 'charms',
      lockReason: null,
    };
  }

  const collectible = collectibleBySlug(pick.slug);
  if (!collectible) return null;
  return {
    pick,
    kind: 'collectible',
    id: collectible.slug,
    name: collectible.name,
    xp: collectible.xp,
    slug: collectible.slug,
    collection: collectible.collection,
    collectible,
    lockReason: giftLockedReason(collectible, isPremium),
  };
}

export { LEGEND_PREMIUM_ERROR };
