import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Extending a live room is server-authoritative and paid in XP for free hosts:
 * the room clock, the caller's XP balance and the ledger entry are written in
 * one transaction. Premium hosts (or rooms they own) extend for free, and their
 * instant rooms are unlimited already.
 */
const fake = vi.hoisted(() => {
  const store = new Map<string, Record<string, any>>();
  let autoId = 0;

  const makeRef = (path: string): any => ({
    path,
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    collection: (name: string) => makeCollection(`${path}/${name}`),
  });

  const makeCollection = (path: string): any => ({
    doc: (id?: string) => makeRef(`${path}/${id ?? `auto_${++autoId}`}`),
  });

  const db = {
    collection: (name: string) => makeCollection(name),
    runTransaction: async (run: (tx: any) => Promise<any>) => {
      const tx = {
        get: async (ref: any) => ({ exists: store.has(ref.path), data: () => store.get(ref.path) }),
        update: (ref: any, patch: Record<string, any>) => {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch });
        },
        set: (ref: any, patch: Record<string, any>, options?: { merge?: boolean }) => {
          const previous = options?.merge ? store.get(ref.path) || {} : {};
          store.set(ref.path, { ...previous, ...patch });
        },
      };
      return run(tx);
    },
  };

  return { store, db };
});

vi.mock('../api/_lib/firebaseApp', () => ({
  firestoreAdmin: () => fake.db,
  uidFromAuthHeader: async (authorization?: string) => {
    if (authorization === 'Bearer host-token') return 'host-1';
    if (authorization === 'Bearer cohost-token') return 'co-1';
    if (authorization === 'Bearer attendee-token') return 'attendee-2';
    if (authorization === 'Bearer unmapped-token') return 'nobody-9';
    return null;
  },
}));

import { extendLiveSession } from '../api/_lib/liveSessionExtension';

const HOST = 'host-1';
const COHOST = 'co-1';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

function seedEvent(overrides: Record<string, any> = {}) {
  fake.store.set('events/e1', {
    title: 'Friday hangout',
    hostId: HOST,
    coHostIds: [COHOST],
    visibility: 'public',
    status: 'live',
    startDate: iso(now - 10 * MINUTE),
    endDate: iso(now + 50 * MINUTE),
    expiresAt: iso(now + 50 * MINUTE),
    ...overrides,
  });
}

function seedSession(overrides: Record<string, any> = {}) {
  fake.store.set('eventSessions/e1', { status: 'live', ...overrides });
}

function seedUser(uid: string, overrides: Record<string, any> = {}) {
  fake.store.set(`users/${uid}`, { xp: 500, ...overrides });
}

function ledger(uid: string): Record<string, any>[] {
  return [...fake.store.entries()]
    .filter(([key]) => key.startsWith(`users/${uid}/xpEvents/`))
    .map(([, value]) => value);
}

beforeEach(() => {
  fake.store.clear();
});

describe('extend live session', () => {
  it('requires a signed-in caller', async () => {
    seedEvent();
    seedUser(HOST);
    await expect(extendLiveSession({ eventId: 'e1' })).resolves.toMatchObject({
      status: 401,
      body: { error: 'Sign in required' },
    });
  });

  it('rejects a missing or invalid event id', async () => {
    await expect(extendLiveSession({ eventId: 'not a room' }, 'Bearer host-token')).resolves.toMatchObject({ status: 400 });
    await expect(extendLiveSession({}, 'Bearer host-token')).resolves.toMatchObject({ status: 400 });
  });

  it('reports a missing room', async () => {
    await expect(extendLiveSession({ eventId: 'gone' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 404,
      body: { error: 'This room does not exist' },
    });
  });

  it('refuses anyone who is not the host or a co-host', async () => {
    seedEvent();
    seedUser(HOST);
    seedUser('attendee-2');

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer attendee-token')).resolves.toMatchObject({
      status: 403,
      body: { error: 'Only the host or a co-host can extend this session' },
    });
    expect(fake.store.get('users/attendee-2')?.xp).toBe(500);
    expect(fake.store.get('eventSessions/e1')?.extensionCount).toBeUndefined();
  });

  it('caps a legacy two-hour free event at one hour and sells +15 minutes for 200 XP', async () => {
    const start = now - 50 * MINUTE;
    seedEvent({
      startDate: iso(start),
      endDate: iso(start + 2 * HOUR),
      expiresAt: iso(start + 2 * HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500 });
    seedUser(COHOST, { xp: 500 });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    // The free hour ended at start + 60m; the extension adds 15m on top of the
    // policy deadline (not on top of the scheduled 2-hour end, and not from now).
    const nextDeadline = iso(start + 75 * MINUTE);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      eventId: 'e1',
      unlimited: false,
      chargedXp: 200,
      xpRemaining: 300,
      extensionMinutes: 15,
      extensionCount: 1,
      expiresAt: nextDeadline,
      roomPolicy: {
        hostPlan: 'free',
        unlimited: false,
        extensionMinutes: 15,
        extensionXpCost: 200,
        extensionCount: 1,
        deadline: nextDeadline,
        deadlineMs: start + 75 * MINUTE,
      },
    });

    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(300);
    expect(fake.store.get('events/e1')).toMatchObject({ expiresAt: nextDeadline, endDate: nextDeadline });

    const session = fake.store.get('eventSessions/e1');
    expect(session).toMatchObject({
      status: 'live',
      expiresAt: nextDeadline,
      extensionCount: 1,
    });
    expect(typeof session?.extendedAt).toBe('string');
    expect(session?.updatedAt).toBe(session?.extendedAt);

    const entries = ledger(HOST);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      amount: -200,
      kind: 'live_room_extension',
      relatedId: 'e1',
      label: 'Extended a live room (+15 min)',
    });
    expect(entries[0].detail).toContain('Friday hangout');
    expect(entries[0].createdAt).toBeInstanceOf(Date);
    expect(ledger(COHOST)).toHaveLength(0);
  });

  it('extends a free instant room from its one-hour deadline', async () => {
    const start = now - 10 * MINUTE;
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(start + HOUR),
      expiresAt: iso(start + HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500 });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    const nextDeadline = iso(start + 75 * MINUTE);
    expect(result).toMatchObject({
      status: 200,
      body: {
        chargedXp: 200,
        xpRemaining: 300,
        extensionCount: 1,
        expiresAt: nextDeadline,
        roomPolicy: { deadlineMs: start + 75 * MINUTE, extensionCount: 1 },
      },
    });
    expect(fake.store.get('events/e1')).toMatchObject({ expiresAt: nextDeadline, endDate: nextDeadline });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(300);
  });

  it('allows repeated extensions while the caller can pay, then refuses with 402', async () => {
    const start = now - 10 * MINUTE;
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(start + HOUR),
      expiresAt: iso(start + HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500 });

    const first = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(first.body).toMatchObject({ extensionCount: 1, xpRemaining: 300, expiresAt: iso(start + 75 * MINUTE) });

    const second = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(second.body).toMatchObject({
      extensionCount: 2,
      chargedXp: 200,
      xpRemaining: 100,
      expiresAt: iso(start + 90 * MINUTE),
      roomPolicy: { extensionCount: 2, deadlineMs: start + 90 * MINUTE },
    });
    expect(fake.store.get('eventSessions/e1')).toMatchObject({
      extensionCount: 2,
      expiresAt: iso(start + 90 * MINUTE),
    });

    // Only 100 XP left: a third extension is refused and nothing is written.
    const third = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(third).toMatchObject({
      status: 402,
      body: { error: 'You need 200 XP to extend this room', code: 'INSUFFICIENT_XP', xpCost: 200, xp: 100 },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(100);
    expect(fake.store.get('events/e1')).toMatchObject({ expiresAt: iso(start + 90 * MINUTE) });
    expect(fake.store.get('eventSessions/e1')?.extensionCount).toBe(2);
    expect(ledger(HOST)).toHaveLength(2);
    expect(ledger(HOST).map((entry) => entry.amount)).toEqual([-200, -200]);
  });

  it('refuses a caller without enough XP and writes nothing', async () => {
    seedEvent();
    seedSession();
    seedUser(HOST, { xp: 150 });
    const eventBefore = { ...fake.store.get('events/e1') };

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    expect(result).toMatchObject({
      status: 402,
      body: { error: 'You need 200 XP to extend this room', code: 'INSUFFICIENT_XP', xpCost: 200, xp: 150 },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(150);
    expect(fake.store.get('events/e1')).toEqual(eventBefore);
    expect(fake.store.get('eventSessions/e1')).toEqual({ status: 'live' });
    expect(ledger(HOST)).toHaveLength(0);
  });

  it('treats a caller with no user document as having no XP', async () => {
    seedEvent({ coHostIds: [COHOST, 'nobody-9'] });
    seedSession();

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer unmapped-token')).resolves.toMatchObject({
      status: 402,
      body: { code: 'INSUFFICIENT_XP', xp: 0 },
    });
  });

  it('charges the co-host who extends, not the host', async () => {
    seedEvent();
    seedSession();
    seedUser(HOST, { xp: 500 });
    seedUser(COHOST, { xp: 640 });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer cohost-token');

    expect(result).toMatchObject({
      status: 200,
      body: { ok: true, chargedXp: 200, xpRemaining: 440, extensionCount: 1 },
    });
    expect(fake.store.get(`users/${COHOST}`)?.xp).toBe(440);
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(COHOST)).toHaveLength(1);
    expect(ledger(COHOST)[0]).toMatchObject({ amount: -200, kind: 'live_room_extension', relatedId: 'e1' });
    expect(ledger(HOST)).toHaveLength(0);
  });

  it('lets a Premium host extend a scheduled event for free, including via a co-host', async () => {
    const start = now - 10 * MINUTE;
    const scheduledEnd = start + 2 * HOUR;
    seedEvent({
      startDate: iso(start),
      endDate: iso(scheduledEnd),
      expiresAt: iso(scheduledEnd),
    });
    seedSession();
    seedUser(HOST, { xp: 500, isPremium: true, premiumUntilMs: now + 30 * DAY });
    seedUser(COHOST, { xp: 500 });

    const first = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(first).toMatchObject({
      status: 200,
      body: {
        chargedXp: 0,
        xpRemaining: 500,
        extensionCount: 1,
        expiresAt: iso(scheduledEnd + 15 * MINUTE),
        roomPolicy: {
          hostPlan: 'premium',
          unlimited: false,
          extensionXpCost: 0,
          extensionMinutes: 15,
          extensionCount: 1,
          deadlineMs: scheduledEnd + 15 * MINUTE,
        },
      },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(HOST)).toHaveLength(0);

    // The host's Premium plan follows the room, so a free co-host extends free too.
    const second = await extendLiveSession({ eventId: 'e1' }, 'Bearer cohost-token');
    expect(second).toMatchObject({
      status: 200,
      body: {
        chargedXp: 0,
        xpRemaining: 500,
        extensionCount: 2,
        expiresAt: iso(scheduledEnd + 30 * MINUTE),
        roomPolicy: { hostPlan: 'premium', deadlineMs: scheduledEnd + 30 * MINUTE },
      },
    });
    expect(fake.store.get(`users/${COHOST}`)?.xp).toBe(500);
    expect(ledger(COHOST)).toHaveLength(0);
    expect(fake.store.get('events/e1')).toMatchObject({
      expiresAt: iso(scheduledEnd + 30 * MINUTE),
      endDate: iso(scheduledEnd + 30 * MINUTE),
    });
  });

  it('treats an open-ended Premium grant (no end date) as Premium', async () => {
    seedEvent();
    seedSession();
    seedUser(HOST, { xp: 0, isPremium: true });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(result).toMatchObject({
      status: 200,
      body: { chargedXp: 0, xpRemaining: 0, roomPolicy: { hostPlan: 'premium', extensionXpCost: 0 } },
    });
  });

  it('treats a lapsed Premium subscription as free', async () => {
    const start = now - 10 * MINUTE;
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(now + 5 * HOUR),
      expiresAt: iso(now + 5 * HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500, isPremium: true, premiumUntilMs: now - 1 });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    expect(result).toMatchObject({
      status: 200,
      body: {
        chargedXp: 200,
        xpRemaining: 300,
        expiresAt: iso(start + 75 * MINUTE),
        roomPolicy: { hostPlan: 'free', extensionXpCost: 200, deadlineMs: start + 75 * MINUTE },
      },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(300);
    expect(ledger(HOST)).toHaveLength(1);
  });

  it('treats a lapsed Premium host without XP as free and refuses with 402', async () => {
    seedEvent();
    seedSession();
    seedUser(HOST, { xp: 50, isPremium: true, premiumUntilMs: now - 1 });

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 402,
      body: { code: 'INSUFFICIENT_XP', xp: 50 },
    });
  });

  it('has nothing to sell in a Premium instant room with unlimited minutes', async () => {
    const start = now - 5 * HOUR;
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(now + 100 * 365 * DAY),
    });
    seedSession();
    seedUser(HOST, { xp: 500, isPremium: true, premiumUntilMs: now + 30 * DAY });
    const eventBefore = { ...fake.store.get('events/e1') };

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    expect(result).toMatchObject({
      status: 200,
      body: {
        ok: true,
        unlimited: true,
        chargedXp: 0,
        xpRemaining: 500,
        extensionCount: 0,
        expiresAt: null,
        roomPolicy: {
          hostPlan: 'premium',
          unlimited: true,
          extensionXpCost: 0,
          deadline: null,
          deadlineMs: null,
        },
      },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(fake.store.get('events/e1')).toEqual(eventBefore);
    expect(fake.store.get('eventSessions/e1')).toEqual({ status: 'live' });
    expect(ledger(HOST)).toHaveLength(0);
  });

  it('frees an older Premium instant room that still carries a 30-minute expiry', async () => {
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(now - 40 * MINUTE),
      endDate: iso(now - 10 * MINUTE),
      expiresAt: iso(now - 10 * MINUTE),
    });
    seedSession();
    seedUser(HOST, { xp: 500, isPremium: true, premiumUntilMs: now + 30 * DAY });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');
    expect(result).toMatchObject({
      status: 200,
      body: { unlimited: true, chargedXp: 0, roomPolicy: { unlimited: true, deadlineMs: null } },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
  });

  it('refuses an ended room without charging', async () => {
    seedEvent({ status: 'ended' });
    seedSession();
    seedUser(HOST, { xp: 500 });

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 409,
      body: { error: 'This session has ended' },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(HOST)).toHaveLength(0);
    expect(fake.store.get('eventSessions/e1')?.extensionCount).toBeUndefined();
  });

  it('refuses a room whose session has already ended', async () => {
    seedEvent();
    seedSession({ status: 'ended' });
    seedUser(HOST, { xp: 500 });

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 409,
      body: { error: 'This session has ended' },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(HOST)).toHaveLength(0);
  });

  it('refuses an instant room whose hour has passed', async () => {
    const start = now - 61 * MINUTE;
    seedEvent({
      type: 'instant',
      isInstant: true,
      startDate: iso(start),
      endDate: iso(start + HOUR),
      expiresAt: iso(start + HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500 });
    const eventBefore = { ...fake.store.get('events/e1') };

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 409,
      body: { error: 'This session has ended' },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(HOST)).toHaveLength(0);
    expect(fake.store.get('events/e1')).toEqual(eventBefore);
    expect(fake.store.get('eventSessions/e1')).toEqual({ status: 'live' });
  });

  it('refuses a legacy scheduled room after its free hour even though the scheduled end is later', async () => {
    const start = now - 61 * MINUTE;
    seedEvent({
      startDate: iso(start),
      endDate: iso(start + 2 * HOUR),
      expiresAt: iso(start + 2 * HOUR),
    });
    seedSession();
    seedUser(HOST, { xp: 500 });

    await expect(extendLiveSession({ eventId: 'e1' }, 'Bearer host-token')).resolves.toMatchObject({
      status: 409,
      body: { error: 'This session has ended' },
    });
    expect(fake.store.get(`users/${HOST}`)?.xp).toBe(500);
    expect(ledger(HOST)).toHaveLength(0);
  });

  it('keeps a previously extended legacy room open past its original free hour', async () => {
    const start = now - 61 * MINUTE;
    const previousDeadline = iso(start + 75 * MINUTE);
    seedEvent({
      startDate: iso(start),
      endDate: previousDeadline,
      expiresAt: previousDeadline,
    });
    seedSession({ extensionCount: 1, expiresAt: previousDeadline });
    seedUser(HOST, { xp: 500 });

    const result = await extendLiveSession({ eventId: 'e1' }, 'Bearer host-token');

    expect(result).toMatchObject({
      status: 200,
      body: {
        chargedXp: 200,
        xpRemaining: 300,
        extensionCount: 2,
        expiresAt: iso(start + 90 * MINUTE),
        roomPolicy: { deadlineMs: start + 90 * MINUTE, extensionCount: 2 },
      },
    });
    expect(fake.store.get('events/e1')).toMatchObject({
      expiresAt: iso(start + 90 * MINUTE),
      endDate: iso(start + 90 * MINUTE),
    });
    expect(ledger(HOST)).toHaveLength(1);
  });
});
