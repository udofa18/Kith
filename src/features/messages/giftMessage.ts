/**
 * Pure copy helpers for XP/collectible gift messages in direct chats.
 * Kept free of Firestore imports so tests and UI can share the same wording.
 */

export interface GiftMessageSelection {
  /** Legacy charm cost or collectible catalog price (the server is authoritative). */
  amount: number;
  /** Collectible slug; omitted for legacy emoji charms. */
  giftSlug?: string;
  giftName: string;
  /** Present for legacy emoji charms. */
  giftEmoji?: string;
}

export interface GiftMessageFields {
  amount: number;
  giftSlug?: string;
  giftName?: string;
  giftEmoji?: string;
}

/** Body stored on the Firestore message document. */
export function giftMessageContent(gift: GiftMessageFields): string {
  const name = gift.giftName?.trim() || `${gift.amount} XP`;
  return gift.giftEmoji ? `sent you ${gift.giftEmoji} ${name}` : `sent you ${name}`;
}

/** Conversation list preview / `lastMessage` for a gift message. */
export function giftConversationPreview(gift: GiftMessageFields): string {
  const icon = gift.giftEmoji?.trim() || '🎁';
  const name = gift.giftName?.trim() || `${gift.amount} XP`;
  return `${icon} ${name}`;
}

/** Notification preview written to the recipient's inbox. */
export function giftNotificationCopy(gift: GiftMessageFields, recipientNet: number): string {
  const icon = gift.giftEmoji ? `${gift.giftEmoji} ` : '';
  const name = gift.giftName?.trim() || 'a gift';
  return `sent you ${icon}${name} in a chat (+${recipientNet} XP)`;
}
