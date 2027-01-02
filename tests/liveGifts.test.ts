import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('../src/firebase', () => ({ db: {} }));
vi.mock('../src/supabase', () => ({ getSupabase: () => ({ rpc: mocks.rpc }) }));

import {
  HOST_SHARE_RATE,
  hostShareFor,
  liveGiftHeadline,
  sendLiveGift,
} from '../src/lib/liveGifts';

describe('live gift host share', () => {
  it('uses a 10% host cut with a 1 XP floor for gifts of 5+ XP', () => {
    expect(HOST_SHARE_RATE).toBe(0.1);
    expect(hostShareFor(200, 'host', 'sender', 'recipient')).toBe(20);
    expect(hostShareFor(1500, 'host', 'sender', 'recipient')).toBe(150);
    expect(hostShareFor(10000, 'host', 'sender', 'recipient')).toBe(1000);
    expect(hostShareFor(5, 'host', 'sender', 'recipient')).toBe(1);
    expect(hostShareFor(4, 'host', 'sender', 'recipient')).toBe(0);
  });

  it('pays nothing when there is no separate host', () => {
    expect(hostShareFor(500, null, 'sender', 'recipient')).toBe(0);
    expect(hostShareFor(500, 'sender', 'sender', 'recipient')).toBe(0);
    expect(hostShareFor(500, 'recipient', 'sender', 'recipient')).toBe(0);
  });
});

describe('sendLiveGift validation', () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
  });

  it('rejects unknown gifts and self-gifts before touching the backend', async () => {
    await expect(
      sendLiveGift({
        senderId: 'a',
        recipientId: 'b',
        amount: 5,
        giftSlug: 'not-a-gift',
      }),
    ).rejects.toThrow(/not available/);

    await expect(
      sendLiveGift({
        senderId: 'a',
        recipientId: 'a',
        amount: 5,
        giftSlug: 'kith-crown',
      }),
    ).rejects.toThrow(/yourself/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('locks Legends for non-Premium senders', async () => {
    await expect(
      sendLiveGift({
        senderId: 'a',
        recipientId: 'b',
        amount: 1500,
        giftSlug: 'sky-citadel',
        isPremium: false,
      }),
    ).rejects.toThrow(/Premium members only/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('caps legacy charms at 20 XP', async () => {
    await expect(
      sendLiveGift({ senderId: 'a', recipientId: 'b', amount: 25 }),
    ).rejects.toThrow(/between 1 and 20 XP/);
    await expect(
      sendLiveGift({ senderId: 'a', recipientId: 'b', amount: 0 }),
    ).rejects.toThrow(/between 1 and 20 XP/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('derives a collectible amount from the catalog and forwards the new RPC args', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        amount: 200,
        recipientNet: 180,
        hostShare: 20,
        giftSendId: 'send-1',
        giftSlug: 'kith-crown',
        giftName: 'Kith Crown',
        dailyRemaining: 800,
      },
      error: null,
    });

    const result = await sendLiveGift({
      senderId: 'a',
      recipientId: 'b',
      hostId: 'host-1',
      // Stale/tampered client amount: the catalog price (200) must win.
      amount: 5,
      giftSlug: 'kith-crown',
      senderName: 'Ada',
      recipientName: 'Ben',
      eventId: 'event-1',
      isPremium: false,
    });

    expect(mocks.rpc).toHaveBeenCalledWith('live_gift_xp', {
      p_receiver_id: 'b',
      p_amount: 200,
      p_host_id: 'host-1',
      p_gift_slug: 'kith-crown',
      p_sender_name: 'Ada',
      p_recipient_name: 'Ben',
      p_event_id: 'event-1',
    });
    expect(result).toEqual({
      amount: 200,
      recipientNet: 180,
      hostShare: 20,
      giftSendId: 'send-1',
      giftSlug: 'kith-crown',
      giftName: 'Kith Crown',
      dailyRemaining: 800,
    });
  });

  it('does not silently degrade collectibles when the RPC is missing', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.live_gift_xp' },
    });

    await expect(
      sendLiveGift({
        senderId: 'a',
        recipientId: 'b',
        amount: 200,
        giftSlug: 'kith-crown',
      }),
    ).rejects.toThrow(/Collectible gifting is not available/);
    // It must not fall back to the legacy `gift_xp` RPC.
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

describe('gift announcement copy', () => {
  it('omits the emoji slot for collectibles', () => {
    expect(
      liveGiftHeadline({
        giftSlug: 'kith-crown',
        giftName: 'Kith Crown',
        amount: 200,
        recipientName: 'Ben',
        recipientIdentity: 'b',
        senderName: 'Ada',
        senderPhoto: '',
      }),
    ).toBe('Ada sent Kith Crown to Ben · +200 XP');

    expect(
      liveGiftHeadline({
        emoji: '🌹',
        giftName: 'Rose',
        amount: 5,
        recipientName: 'Ben',
        recipientIdentity: 'b',
        senderName: 'Ada',
        senderPhoto: '',
      }),
    ).toBe('Ada sent 🌹 Rose to Ben · +5 XP');
  });
});
