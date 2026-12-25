import { describe, expect, it } from 'vitest';
import {
  FREE_ROOM_MINUTES,
  ROOM_EXTENSION_MINUTES,
  ROOM_EXTENSION_XP_COST,
  isPremiumActive,
  resolveRoomPolicy,
} from '../api/_lib/liveRoomPolicy';
import {
  effectiveRoomDeadlineMs,
  extensionButtonLabel,
  freeScheduleError,
  instantRoomWindow,
  isPremiumUserActive,
} from '../src/lib/liveRoomLimits';

const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();

const premiumUser = { isPremium: true, premiumUntilMs: NOW + 30 * 24 * HOUR };
const expiredPremiumUser = { isPremium: true, premiumUntilMs: NOW - 1 };
const freeUser = { xp: 500 };

describe('premium status', () => {
  it('requires the premium flag and an unexpired paid period', () => {
    expect(isPremiumActive(null, NOW)).toBe(false);
    expect(isPremiumActive({ isPremium: false }, NOW)).toBe(false);
    expect(isPremiumActive(premiumUser, NOW)).toBe(true);
    expect(isPremiumActive(expiredPremiumUser, NOW)).toBe(false);
  });

  it('treats a missing or null end date as an open-ended premium grant', () => {
    expect(isPremiumActive({ isPremium: true }, NOW)).toBe(true);
    expect(isPremiumActive({ isPremium: true, premiumUntil: null, premiumUntilMs: null }, NOW)).toBe(true);
  });

  it('reads ISO strings and Firestore timestamp-like end dates', () => {
    expect(isPremiumActive({ isPremium: true, premiumUntil: iso(NOW + HOUR) }, NOW)).toBe(true);
    expect(isPremiumActive({ isPremium: true, premiumUntil: iso(NOW - HOUR) }, NOW)).toBe(false);
    expect(isPremiumActive({ isPremium: true, premiumUntil: { toMillis: () => NOW + HOUR } }, NOW)).toBe(true);
    expect(isPremiumActive({ isPremium: true, premiumUntil: { seconds: Math.floor((NOW + HOUR) / 1000) } }, NOW)).toBe(true);
  });

  it('matches the client mirror', () => {
    for (const user of [null, freeUser, premiumUser, expiredPremiumUser, { isPremium: true }]) {
      expect(isPremiumUserActive(user, NOW)).toBe(isPremiumActive(user, NOW));
    }
  });
});

describe('room-time policy', () => {
  it('gives a free host one hour, then 15 minutes per recorded extension', () => {
    const start = NOW - 10 * MINUTE;
    const event = { type: 'instant', startDate: iso(start), endDate: iso(start + HOUR), expiresAt: iso(start + HOUR) };
    const policy = resolveRoomPolicy(event, {}, freeUser, NOW);
    expect(policy).toMatchObject({
      hostPlan: 'free',
      unlimited: false,
      extensionMinutes: ROOM_EXTENSION_MINUTES,
      extensionXpCost: ROOM_EXTENSION_XP_COST,
      extensionCount: 0,
      deadlineMs: start + FREE_ROOM_MINUTES * MINUTE,
      deadline: iso(start + FREE_ROOM_MINUTES * MINUTE),
    });
  });

  it('caps a legacy free event whose scheduled end is longer than an hour', () => {
    const start = NOW - 10 * MINUTE;
    const event = { startDate: iso(start), endDate: iso(start + 2 * HOUR) };
    const policy = resolveRoomPolicy(event, {}, freeUser, NOW);
    expect(policy.deadlineMs).toBe(start + HOUR);
  });

  it('raises the free cap by 15 minutes for each server-recorded extension', () => {
    const start = NOW - 80 * MINUTE;
    const event = { startDate: iso(start), endDate: iso(start + 2 * HOUR) };
    const before = resolveRoomPolicy(event, { extensionCount: 0 }, freeUser, NOW);
    expect(before.deadlineMs).toBe(start + HOUR);

    const after = resolveRoomPolicy(event, { extensionCount: 1 }, freeUser, NOW);
    expect(after.extensionCount).toBe(1);
    expect(after.deadlineMs).toBe(start + HOUR + 15 * MINUTE);
  });

  it('keeps an earlier scheduled end as the deadline when it is shorter than the free hour', () => {
    const start = NOW - 10 * MINUTE;
    const event = { startDate: iso(start), endDate: iso(start + 30 * MINUTE) };
    const policy = resolveRoomPolicy(event, {}, freeUser, NOW);
    expect(policy.deadlineMs).toBe(start + 30 * MINUTE);
  });

  it('gives premium hosts unlimited instant rooms with no countdown and no XP cost', () => {
    const start = NOW - 5 * HOUR;
    const event = {
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(NOW + 100 * 365 * 24 * HOUR),
    };
    const policy = resolveRoomPolicy(event, {}, premiumUser, NOW);
    expect(policy).toMatchObject({
      hostPlan: 'premium',
      unlimited: true,
      extensionXpCost: 0,
      extensionCount: 0,
      deadline: null,
      deadlineMs: null,
    });
  });

  it('frees older premium instant rooms that still carry a 30-minute expiry', () => {
    const event = {
      type: 'instant',
      startDate: iso(NOW - 40 * MINUTE),
      endDate: iso(NOW - 10 * MINUTE),
      expiresAt: iso(NOW - 10 * MINUTE),
    };
    const policy = resolveRoomPolicy(event, {}, premiumUser, NOW);
    expect(policy.unlimited).toBe(true);
    expect(policy.deadlineMs).toBeNull();
  });

  it('keeps a premium scheduled event on its scheduled end, extendable for free', () => {
    const event = {
      startDate: iso(NOW - 10 * MINUTE),
      endDate: iso(NOW + 2 * HOUR),
      expiresAt: iso(NOW + 2 * HOUR),
    };
    const policy = resolveRoomPolicy(event, {}, premiumUser, NOW);
    expect(policy).toMatchObject({
      hostPlan: 'premium',
      unlimited: false,
      extensionXpCost: 0,
      deadlineMs: NOW + 2 * HOUR,
    });
  });

  it('treats a lapsed premium host as free (hour cap and 200 XP extensions)', () => {
    const start = NOW - 10 * MINUTE;
    const event = {
      type: 'instant',
      startDate: iso(start),
      endDate: iso(start + 2 * HOUR),
      expiresAt: iso(start + 2 * HOUR),
    };
    const policy = resolveRoomPolicy(event, {}, expiredPremiumUser, NOW);
    expect(policy).toMatchObject({
      hostPlan: 'free',
      unlimited: false,
      extensionXpCost: ROOM_EXTENSION_XP_COST,
      deadlineMs: start + HOUR,
    });
  });
});

describe('client room countdown', () => {
  const start = NOW - 10 * MINUTE;

  it('mirrors the server deadline for free, extended, and premium rooms', () => {
    const longEvent = { startDate: iso(start), endDate: iso(start + 2 * HOUR) };
    const freePolicy = resolveRoomPolicy(longEvent, {}, freeUser, NOW);

    // Before the session snapshot arrives, the policy's extension count is the fallback.
    expect(effectiveRoomDeadlineMs(longEvent, null, freePolicy)).toBe(freePolicy.deadlineMs);
    expect(effectiveRoomDeadlineMs(longEvent, { extensionCount: 1 }, { ...freePolicy, extensionCount: 1 }))
      .toBe(start + HOUR + 15 * MINUTE);

    // Once the server moves the stored deadline to the new cap, the live event agrees.
    const extendedEvent = { startDate: iso(start), endDate: iso(start + HOUR + 15 * MINUTE), expiresAt: iso(start + HOUR + 15 * MINUTE) };
    expect(effectiveRoomDeadlineMs(extendedEvent, { extensionCount: 1 }, freePolicy)).toBe(start + HOUR + 15 * MINUTE);

    const instantEvent = { type: 'instant', startDate: iso(NOW - 5 * HOUR), endDate: iso(NOW + 100 * 365 * 24 * HOUR) };
    const premiumPolicy = resolveRoomPolicy(instantEvent, {}, premiumUser, NOW);
    expect(effectiveRoomDeadlineMs(instantEvent, { extensionCount: 0 }, premiumPolicy)).toBeNull();

    const scheduledEvent = { startDate: iso(start), endDate: iso(start + 2 * HOUR) };
    const premiumScheduled = resolveRoomPolicy(scheduledEvent, {}, premiumUser, NOW);
    expect(effectiveRoomDeadlineMs(scheduledEvent, { extensionCount: 0 }, premiumScheduled)).toBe(start + 2 * HOUR);
  });

  it('builds instant-room dates for free and premium hosts', () => {
    const free = instantRoomWindow(false, NOW);
    expect(free).toMatchObject({ isPremium: false, startDate: iso(NOW), endDate: iso(NOW + HOUR), expiresAt: iso(NOW + HOUR) });

    const premium = instantRoomWindow(true, NOW);
    expect(premium.isPremium).toBe(true);
    expect(premium.expiresAt).toBeNull();
    expect(Date.parse(premium.endDate) - NOW).toBeGreaterThan(50 * 365 * 24 * HOUR);
  });

  it('describes the extension price for free and premium hosts', () => {
    expect(extensionButtonLabel({ extensionXpCost: ROOM_EXTENSION_XP_COST })).toBe('+15 min · 200 XP');
    expect(extensionButtonLabel({ extensionXpCost: 0 })).toBe('+15 min · Free');
  });
});

describe('free scheduled event duration', () => {
  const start = '2026-12-26T18:00:00';
  // Mirrors the modal's local `YYYY-MM-DDTHH:mm:00` strings (no timezone suffix).
  const plus = (minutes: number) => {
    const d = new Date(Date.parse(start) + minutes * MINUTE);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  it('rejects a free event longer than an hour', () => {
    const error = freeScheduleError(start, plus(61), false);
    expect(error).toMatch(/up to 60 minutes/);
    expect(error).toMatch(/200 XP/);
    expect(freeScheduleError(start, plus(60), false)).toBeNull();
  });

  it('lets premium hosts schedule any length', () => {
    expect(freeScheduleError(start, plus(4 * 60), true)).toBeNull();
  });

  it('allows editing an already-extended event without moving its dates', () => {
    const extendedEnd = plus(90);
    const original = { startDate: start, endDate: extendedEnd };
    expect(freeScheduleError(start, extendedEnd, false, original)).toBeNull();
    // Moving the dates back into a >60 minute window is rejected again.
    expect(freeScheduleError(start, plus(120), false, original)).toMatch(/up to 60 minutes/);
  });
});
