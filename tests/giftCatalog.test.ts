import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COLLECTIBLE_GIFTS,
  FREE_DAILY_GIFT_XP,
  GIFT_COLLECTIONS,
  LEGEND_PREMIUM_ERROR,
  PREMIUM_DAILY_GIFT_XP,
  collectibleBySlug,
  collectiblesInCollection,
  dailyGiftAllowance,
  effectiveDailyRemaining,
  giftLockedReason,
  maxGiftAmount,
} from '../src/lib/giftCatalog';

const NOW = Date.parse('2027-01-02T12:00:00.000Z');
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const EXPECTED = [
  ['kith-crown', 'Kith Crown', 200, 'heirlooms'],
  ['prism-heart', 'Prism Heart', 260, 'heirlooms'],
  ['guardian-lion', 'Guardian Lion', 350, 'heirlooms'],
  ['astral-globe', 'Astral Globe', 450, 'heirlooms'],
  ['ember-phoenix', 'Ember Phoenix', 600, 'heirlooms'],
  ['fortune-dragon', 'Fortune Dragon', 800, 'heirlooms'],
  ['tree-of-kin', 'Tree of Kin', 1000, 'heirlooms'],
  ['sky-citadel', 'Sky Citadel', 1500, 'legends'],
  ['coral-heirloom', 'Coral Heirloom', 2000, 'legends'],
  ['aurora-whale', 'Aurora Whale', 3000, 'legends'],
  ['kith-sun', 'Kith Sun', 4000, 'legends'],
  ['hall-of-kin', 'Hall of Kin', 5000, 'legends'],
  ['celestial-crown', 'Celestial Crown', 7500, 'legends'],
  ['kith-world', 'Kith World', 10000, 'legends'],
] as const;

describe('collectible gift catalog', () => {
  it('matches the shipped Heirlooms + Legends price list', () => {
    expect(COLLECTIBLE_GIFTS).toHaveLength(14);
    expect(COLLECTIBLE_GIFTS.map(g => [g.slug, g.name, g.xp, g.collection])).toEqual(
      EXPECTED.map(row => [...row]),
    );
  });

  it('keeps Heirlooms at the free ceiling and Legends Premium-only up to 10,000 XP', () => {
    const heirlooms = collectiblesInCollection('heirlooms');
    const legends = collectiblesInCollection('legends');
    expect(heirlooms).toHaveLength(7);
    expect(legends).toHaveLength(7);
    expect(Math.min(...heirlooms.map(g => g.xp))).toBe(200);
    expect(Math.max(...heirlooms.map(g => g.xp))).toBe(1000);
    expect(Math.min(...legends.map(g => g.xp))).toBe(1500);
    expect(Math.max(...legends.map(g => g.xp))).toBe(10000);
    for (const gift of heirlooms) {
      expect(gift.premiumOnly).toBe(false);
      expect(gift.tier).toBe('heirloom');
    }
    for (const gift of legends) {
      expect(gift.premiumOnly).toBe(true);
      expect(gift.tier).toBe('legend');
    }
  });

  it('points every gift at its still and animated asset and ships both files', () => {
    for (const gift of COLLECTIBLE_GIFTS) {
      expect(gift.still).toBe(`/gifts/${gift.slug}.webp`);
      expect(gift.animated).toBe(`/gifts/${gift.slug}.anim.webp`);
      expect(gift.durationMs).toBeGreaterThan(1500);
      expect(fs.existsSync(path.join(process.cwd(), 'public', gift.still))).toBe(true);
      expect(fs.existsSync(path.join(process.cwd(), 'public', gift.animated))).toBe(true);
    }
  });

  it('marks coral-heirloom as a one-shot clip and everything else as looping', () => {
    for (const gift of COLLECTIBLE_GIFTS) {
      expect(gift.loop).toBe(gift.slug !== 'coral-heirloom');
    }
  });

  it('lists the collection tabs in Charms / Heirlooms / Legends order', () => {
    expect(GIFT_COLLECTIONS.map(c => c.id)).toEqual(['charms', 'heirlooms', 'legends']);
  });

  it('resolves slugs safely', () => {
    expect(collectibleBySlug('kith-world')?.xp).toBe(10000);
    expect(collectibleBySlug('nope')).toBeNull();
    expect(collectibleBySlug(null)).toBeNull();
  });
});

describe('gifting limits', () => {
  it('gives free members 1,000 XP/day and Premium members 10,000 XP/day', () => {
    expect(FREE_DAILY_GIFT_XP).toBe(1000);
    expect(PREMIUM_DAILY_GIFT_XP).toBe(10000);
    expect(dailyGiftAllowance(false)).toBe(1000);
    expect(dailyGiftAllowance(true)).toBe(10000);
    expect(maxGiftAmount(false)).toBe(1000);
    expect(maxGiftAmount(true)).toBe(10000);
  });

  it('locks Legends for free members and unlocks them for active Premium', () => {
    const legend = collectibleBySlug('sky-citadel')!;
    const heirloom = collectibleBySlug('kith-crown')!;
    expect(giftLockedReason(legend, false)).toBe(LEGEND_PREMIUM_ERROR);
    expect(giftLockedReason(legend, true)).toBeNull();
    expect(giftLockedReason(heirloom, false)).toBeNull();
    expect(giftLockedReason(heirloom, true)).toBeNull();
  });

  it('computes remaining allowance with a UTC-day reset', () => {
    const sameDay = iso(NOW - 3 * 60 * 60 * 1000);
    const yesterday = iso(NOW - DAY);
    expect(
      effectiveDailyRemaining({ lastGiftingReset: sameDay, dailyGiftingRemaining: 400 }, NOW),
    ).toBe(400);
    expect(
      effectiveDailyRemaining({ lastGiftingReset: yesterday, dailyGiftingRemaining: 0 }, NOW),
    ).toBe(1000);
    // A stored remainder above the current allowance (e.g. expired Premium) is clamped.
    expect(
      effectiveDailyRemaining({ lastGiftingReset: sameDay, dailyGiftingRemaining: 5000 }, NOW),
    ).toBe(1000);
    // Snake-case Supabase row fields work too.
    expect(
      effectiveDailyRemaining(
        { last_gifting_reset: yesterday, daily_gifting_remaining: 10 },
        NOW,
      ),
    ).toBe(1000);
  });

  it('resets at UTC midnight, not local midnight', () => {
    const beforeUtcMidnight = Date.parse('2027-01-01T23:59:59.000Z');
    const afterUtcMidnight = Date.parse('2027-01-02T00:00:01.000Z');
    expect(
      effectiveDailyRemaining(
        { lastGiftingReset: iso(beforeUtcMidnight), dailyGiftingRemaining: 0 },
        afterUtcMidnight,
      ),
    ).toBe(1000);
  });

  it('uses the 10,000 allowance for active Premium and falls back when it expires', () => {
    const sameDay = iso(NOW - 60_000);
    expect(
      effectiveDailyRemaining(
        {
          isPremium: true,
          premiumUntilMs: NOW + DAY,
          lastGiftingReset: sameDay,
          dailyGiftingRemaining: 7200,
        },
        NOW,
      ),
    ).toBe(7200);
    expect(
      effectiveDailyRemaining(
        {
          isPremium: true,
          premiumUntilMs: NOW - 1,
          lastGiftingReset: sameDay,
          dailyGiftingRemaining: 7200,
        },
        NOW,
      ),
    ).toBe(1000);
    // Open-ended legacy grant has no expiry.
    expect(
      effectiveDailyRemaining(
        { isPremium: true, lastGiftingReset: sameDay, dailyGiftingRemaining: 9000 },
        NOW,
      ),
    ).toBe(9000);
    // Reset day grants the full Premium allowance.
    expect(
      effectiveDailyRemaining(
        {
          isPremium: true,
          premiumUntilMs: NOW + DAY,
          lastGiftingReset: iso(NOW - DAY),
          dailyGiftingRemaining: 0,
        },
        NOW,
      ),
    ).toBe(10000);
  });
});
