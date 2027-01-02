import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/firebase', () => ({ db: {} }));
vi.mock('../src/supabase', () => ({ getSupabase: () => ({ rpc: vi.fn() }) }));

import {
  LEGEND_PREMIUM_ERROR,
  charmPick,
  collectiblePick,
  pickBelongsToTab,
  pickForTab,
  pickForTabChange,
  resolveGiftPick,
} from '../src/lib/giftPicker';
import { LIVE_GIFTS } from '../src/lib/liveGifts';

describe('gift picker model', () => {
  it('defaults each tab to its first item', () => {
    expect(pickForTab('charms')).toEqual(charmPick(LIVE_GIFTS[0]));
    expect(pickForTab('heirlooms')).toEqual(collectiblePick('kith-crown'));
    expect(pickForTab('legends')).toEqual(collectiblePick('sky-citadel'));
  });

  it('knows which picks belong to which tab', () => {
    expect(pickBelongsToTab(charmPick('rose'), 'charms')).toBe(true);
    expect(pickBelongsToTab(collectiblePick('kith-crown'), 'charms')).toBe(false);
    expect(pickBelongsToTab(collectiblePick('kith-crown'), 'heirlooms')).toBe(true);
    expect(pickBelongsToTab(collectiblePick('kith-crown'), 'legends')).toBe(false);
    expect(pickBelongsToTab(collectiblePick('sky-citadel'), 'legends')).toBe(true);
    expect(pickBelongsToTab(collectiblePick('not-real'), 'heirlooms')).toBe(false);
    expect(pickBelongsToTab(null, 'charms')).toBe(false);
  });

  it('keeps the current pick when switching to a tab it belongs to, otherwise picks its first item', () => {
    const crown = collectiblePick('kith-crown');
    expect(pickForTabChange(crown, 'heirlooms')).toBe(crown);
    expect(pickForTabChange(charmPick('rose'), 'charms')).toEqual(charmPick('rose'));
    expect(pickForTabChange(crown, 'legends')).toEqual(collectiblePick('sky-citadel'));
    expect(pickForTabChange(collectiblePick('sky-citadel'), 'heirlooms')).toEqual(
      collectiblePick('kith-crown'),
    );
    expect(pickForTabChange(crown, 'charms')).toEqual(charmPick(LIVE_GIFTS[0]));
    expect(pickForTabChange(null, 'legends')).toEqual(collectiblePick('sky-citadel'));
  });

  it('resolves charm picks with their emoji and cost', () => {
    const resolved = resolveGiftPick(charmPick('rose'), false);
    expect(resolved).toMatchObject({
      kind: 'charm',
      id: 'rose',
      name: 'Rose',
      xp: 5,
      emoji: '🌹',
      collection: 'charms',
      lockReason: null,
    });
  });

  it('locks Legends for free senders and unlocks them for Premium', () => {
    const locked = resolveGiftPick(collectiblePick('sky-citadel'), false);
    expect(locked).toMatchObject({
      kind: 'collectible',
      id: 'sky-citadel',
      name: 'Sky Citadel',
      xp: 1500,
      slug: 'sky-citadel',
      collection: 'legends',
      lockReason: LEGEND_PREMIUM_ERROR,
    });
    expect(resolveGiftPick(collectiblePick('sky-citadel'), true)?.lockReason).toBeNull();

    const heirloom = resolveGiftPick(collectiblePick('kith-crown'), false);
    expect(heirloom).toMatchObject({
      name: 'Kith Crown',
      xp: 200,
      collection: 'heirlooms',
      lockReason: null,
    });
    expect(heirloom?.collectible?.still).toBe('/gifts/kith-crown.webp');
  });

  it('returns null for empty or unknown picks', () => {
    expect(resolveGiftPick(null, true)).toBeNull();
    expect(resolveGiftPick(charmPick('nope'), true)).toBeNull();
    expect(resolveGiftPick(collectiblePick('nope'), true)).toBeNull();
  });
});
