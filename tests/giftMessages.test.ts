import { describe, expect, it } from 'vitest';
import {
  giftConversationPreview,
  giftMessageContent,
  giftNotificationCopy,
} from '../src/features/messages/giftMessage';

describe('gift message copy', () => {
  it('names collectibles without an emoji slot', () => {
    const gift = { amount: 200, giftSlug: 'kith-crown', giftName: 'Kith Crown' };
    expect(giftMessageContent(gift)).toBe('sent you Kith Crown');
    expect(giftConversationPreview(gift)).toBe('🎁 Kith Crown');
    expect(giftNotificationCopy(gift, 200)).toBe('sent you Kith Crown in a chat (+200 XP)');
  });

  it('keeps the emoji for legacy charms', () => {
    const gift = { amount: 5, giftName: 'Rose', giftEmoji: '🌹' };
    expect(giftMessageContent(gift)).toBe('sent you 🌹 Rose');
    expect(giftConversationPreview(gift)).toBe('🌹 Rose');
    expect(giftNotificationCopy(gift, 5)).toBe('sent you 🌹 Rose in a chat (+5 XP)');
  });

  it('falls back to the XP amount or a generic gift when no name is stored', () => {
    expect(giftMessageContent({ amount: 25 })).toBe('sent you 25 XP');
    expect(giftConversationPreview({ amount: 25 })).toBe('🎁 25 XP');
    expect(giftNotificationCopy({ amount: 25 }, 25)).toBe('sent you a gift in a chat (+25 XP)');
  });

  it('uses the server-credited amount for notifications', () => {
    // Live has a host cut, chat does not; the notification reflects recipientNet.
    expect(
      giftNotificationCopy({ amount: 200, giftName: 'Kith Crown' }, 180),
    ).toBe('sent you Kith Crown in a chat (+180 XP)');
  });
});
