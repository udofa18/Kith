import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/firebase', () => ({ db: {} }));

import { normalizeXpHistory } from '../src/lib/xpHistory';

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'tx-1',
  senderId: 'a',
  receiverId: 'b',
  amount: 200,
  kind: 'live_gift',
  timestamp: '2027-01-02T12:00:00.000Z',
  ...overrides,
});

describe('gift history context', () => {
  it('labels chat gifts for both sides without a live-room label', () => {
    const received = normalizeXpHistory('b', [], [row({ context: 'chat' }) as any]);
    expect(received[0]).toMatchObject({
      amount: 200,
      kind: 'xp_gift_received',
      label: 'XP gift received',
      detail: 'From a chat',
    });

    const sent = normalizeXpHistory('a', [], [row({ context: 'chat' }) as any]);
    expect(sent[0]).toMatchObject({
      amount: -200,
      kind: 'xp_gift_sent',
      label: 'XP gift sent',
      detail: 'Sent in a chat',
    });
  });

  it('labels post gifts distinctly from chat gifts', () => {
    const received = normalizeXpHistory('b', [], [row({ id: 'tx-post', context: 'post' }) as any]);
    expect(received[0]).toMatchObject({
      amount: 200,
      kind: 'xp_gift_received',
      detail: 'From a post',
    });

    const sent = normalizeXpHistory('a', [], [row({ id: 'tx-post', context: 'post' }) as any]);
    expect(sent[0]).toMatchObject({
      amount: -200,
      kind: 'xp_gift_sent',
      detail: 'Sent on a post',
    });
  });

  it('keeps explicit live context and legacy context-less live_gift rows live', () => {
    const explicit = normalizeXpHistory('b', [], [row({ context: 'live' }) as any]);
    expect(explicit[0]).toMatchObject({
      kind: 'live_gift_received',
      label: 'Live gift received',
      detail: 'From a live room',
    });

    // Older live gift rows were written before `context` existed.
    const legacy = normalizeXpHistory('a', [], [row({ id: 'tx-old' }) as any]);
    expect(legacy[0]).toMatchObject({
      amount: -200,
      kind: 'live_gift_sent',
      label: 'Live gift sent',
      detail: 'Sent in a live room',
    });
  });

  it('keeps the sender debit inclusive of the live host share', () => {
    const entries = normalizeXpHistory(
      'a',
      [],
      [
        row({ id: 'gift', amount: 180, kind: 'live_gift', context: 'live', eventId: 'ev-1' }) as any,
        row({
          id: 'bonus',
          amount: 20,
          kind: 'live_gift_host_bonus',
          receiverId: 'host',
          eventId: 'ev-1',
        }) as any,
      ],
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      amount: -200,
      kind: 'live_gift_sent',
      detail: 'Sent in a live room · includes 20 XP host share',
    });
  });
});
