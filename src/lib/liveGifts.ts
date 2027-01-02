import { collection, doc, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import { getSupabase } from '../supabase';
import { shouldWriteToFirestore, shouldWriteToSupabase } from './database-config';
import {
  CHARM_MAX_XP,
  LEGEND_PREMIUM_ERROR,
  MAX_FREE_GIFT_XP,
  collectibleBySlug,
  effectiveDailyRemaining,
  type CollectibleGift,
} from './giftCatalog';

/**
 * XP/collectible gifting across live rooms, direct chats and posts.
 *
 * A gift is a single debit for the sender: the recipient receives most of it
 * and, in a live room when the recipient is not the host, the host earns a 10%
 * cut of the same amount. The split lives in `live_gift_xp` on Supabase so it
 * posts atomically; the Firestore path mirrors it for legacy emoji charms.
 *
 * Collectible gifts (Kith Heirlooms + Kith Legends) are sent through the
 * Supabase RPC only: it reads the price from `gift_catalog`, enforces the
 * Premium gate, the daily allowance and records a `gift_sends` row with the
 * gifting context.
 */

/** Where a gift was sent. Host share applies only to live rooms. */
export type GiftContext = 'live' | 'chat' | 'post';

/** Legacy emoji charms (the "Charms" tab) cap at 20 XP. */
export const MAX_GIFT_XP = CHARM_MAX_XP;
export const HOST_SHARE_RATE = 0.1;
const MIN_HOST_SHARE_XP = 5;

export interface LiveGift {
  id: string;
  emoji: string;
  name: string;
  cost: number;
}

export const LIVE_GIFTS: LiveGift[] = [
  { id: 'rose', emoji: '🌹', name: 'Rose', cost: 5 },
  { id: 'heart', emoji: '💜', name: 'Heart', cost: 6 },
  { id: 'clap', emoji: '👏', name: 'Applause', cost: 8 },
  { id: 'fire', emoji: '🔥', name: 'On fire', cost: 10 },
  { id: 'star', emoji: '⭐', name: 'Star', cost: 12 },
  { id: 'coffee', emoji: '☕', name: 'Coffee', cost: 15 },
  { id: 'gift', emoji: '🎁', name: 'Gift box', cost: 18 },
  { id: 'trophy', emoji: '🏆', name: 'Trophy', cost: 20 },
];

/** The host's cut of a gift, or 0 when there is no separate host to pay. */
export function hostShareFor(
  amount: number,
  hostId?: string | null,
  senderId?: string,
  recipientId?: string,
  context: GiftContext = 'live',
) {
  if (context !== 'live') return 0;
  if (!hostId || hostId === senderId || hostId === recipientId) return 0;
  if (amount < MIN_HOST_SHARE_XP) return 0;
  return Math.max(1, Math.floor(amount * HOST_SHARE_RATE));
}

export interface SendLiveGiftInput {
  senderId: string;
  recipientId: string;
  hostId?: string | null;
  amount: number;
  eventId?: string;
  /** Collectible catalog slug. Omit for a legacy emoji charm. */
  giftSlug?: string;
  senderName?: string;
  recipientName?: string;
  /** Where the gift is sent; defaults to a live room. */
  context?: GiftContext;
  /** Used only for an early client-side Premium check; the server is authoritative. */
  isPremium?: boolean;
}

export interface SendLiveGiftResult {
  amount: number;
  recipientNet: number;
  hostShare: number;
  giftSendId?: string;
  giftSlug?: string;
  giftName?: string;
  /** Server-reported allowance left after this gift, when available. */
  dailyRemaining?: number;
  context?: GiftContext;
}

/** Broadcast payload shared by the sender and everyone receiving the gift. */
export interface LiveGiftAnnouncement {
  /** Present for legacy emoji charms; absent for collectibles. */
  emoji?: string;
  /** Present for collectibles; absent for legacy charms. */
  giftSlug?: string;
  giftName: string;
  amount: number;
  recipientName: string;
  recipientIdentity: string;
  senderName: string;
  senderPhoto: string;
}

/** Notification/banner copy shared by local and remote gift events. */
export function liveGiftHeadline(gift: LiveGiftAnnouncement): string {
  const icon = gift.emoji ? `${gift.emoji} ` : '';
  return `${gift.senderName} sent ${icon}${gift.giftName} to ${gift.recipientName} · +${gift.amount} XP`;
}

function resolveGift(input: SendLiveGiftInput): {
  amount: number;
  collectible: CollectibleGift | null;
} {
  if (!input.senderId) throw new Error('You need to be signed in to send a gift');
  if (!input.recipientId) throw new Error('Choose someone to gift');
  if (input.senderId === input.recipientId) throw new Error("You can't gift XP to yourself");

  if (input.giftSlug) {
    const collectible = collectibleBySlug(input.giftSlug);
    if (!collectible) throw new Error('This gift is not available');
    if (collectible.premiumOnly && input.isPremium === false) {
      throw new Error(LEGEND_PREMIUM_ERROR);
    }
    if (input.isPremium === false && collectible.xp > MAX_FREE_GIFT_XP) {
      throw new Error('Gifts above 1,000 XP require Kith Premium');
    }
    // The catalog price wins over any caller-supplied amount; the RPC derives
    // the same value from `gift_catalog`.
    return { amount: collectible.xp, collectible };
  }

  if (!Number.isInteger(input.amount) || input.amount <= 0 || input.amount > CHARM_MAX_XP) {
    throw new Error(`Gifts must be between 1 and ${CHARM_MAX_XP} XP`);
  }
  return { amount: input.amount, collectible: null };
}

async function giftViaFirestore(input: SendLiveGiftInput, amount: number): Promise<SendLiveGiftResult> {
  return runTransaction(db, async (transaction) => {
    const senderRef = doc(db, 'users', input.senderId);
    const receiverRef = doc(db, 'users', input.recipientId);
    const hostRef =
      input.hostId && input.hostId !== input.recipientId ? doc(db, 'users', input.hostId) : null;

    const senderSnap = await transaction.get(senderRef);
    const receiverSnap = await transaction.get(receiverRef);
    const hostSnap = hostRef ? await transaction.get(hostRef) : null;

    if (!senderSnap.exists()) throw new Error('Your profile could not be loaded');
    if (!receiverSnap.exists()) throw new Error('Recipient not found');

    const sender = senderSnap.data();
    const now = new Date();
    const dailyRemaining = effectiveDailyRemaining(sender, now.getTime());

    if (dailyRemaining < amount) {
      throw new Error(`Daily gifting limit reached. ${dailyRemaining} XP remaining`);
    }
    if (((sender.xp as number) || 0) < amount) {
      throw new Error('Insufficient XP balance');
    }

    // Only pay the host when their profile actually exists; otherwise the whole
    // gift goes to the recipient instead of vanishing into a missing document.
    const context = input.context ?? 'live';
    const hostMissing = !!input.hostId && input.hostId !== input.recipientId && !hostSnap?.exists();
    const hostShare = hostMissing
      ? 0
      : hostShareFor(amount, input.hostId, input.senderId, input.recipientId, context);
    const recipientNet = amount - hostShare;
    const remainingAfter = dailyRemaining - amount;

    transaction.update(senderRef, {
      xp: ((sender.xp as number) || 0) - amount,
      dailyGiftingRemaining: remainingAfter,
      lastGiftingReset: now.toISOString(),
    });

    transaction.update(receiverRef, {
      xp: ((receiverSnap.data().xp as number) || 0) + recipientNet,
    });

    const timestamp = now.toISOString();

    if (hostShare > 0 && hostRef) {
      transaction.update(hostRef, {
        xp: ((hostSnap?.data().xp as number) || 0) + hostShare,
      });
      transaction.set(doc(collection(db, 'xpTransactions')), {
        senderId: input.senderId,
        receiverId: input.hostId,
        amount: hostShare,
        kind: 'live_gift_host_bonus',
        context,
        eventId: input.eventId || null,
        timestamp,
      });
    }

    transaction.set(doc(collection(db, 'xpTransactions')), {
      senderId: input.senderId,
      receiverId: input.recipientId,
      amount: recipientNet,
      kind: 'live_gift',
      context,
      eventId: input.eventId || null,
      timestamp,
    });

    return { amount, recipientNet, hostShare, dailyRemaining: remainingAfter, context };
  });
}

function isMissingFunction(error: { code?: string; message?: string }) {
  return (
    error.code === 'PGRST202' ||
    /could not find the function|schema cache/i.test(error.message || '')
  );
}

async function giftViaSupabase(
  input: SendLiveGiftInput,
  amount: number,
  collectible: CollectibleGift | null,
): Promise<SendLiveGiftResult> {
  const supabase = getSupabase();
  const context = input.context ?? 'live';

  // `p_context` only exists after the Phase 2 migration. Omitting it for live
  // gifts keeps a Phase 1 deployment working for live rooms, while chat/post
  // calls require the context-aware function (and fail closed for collectibles).
  const rpcArgs: Record<string, unknown> = {
    p_receiver_id: input.recipientId,
    p_amount: amount,
    p_host_id: input.hostId ?? undefined,
    p_gift_slug: input.giftSlug ?? undefined,
    p_sender_name: input.senderName ?? undefined,
    p_recipient_name: input.recipientName ?? undefined,
    p_event_id: input.eventId ?? undefined,
  };
  if (context !== 'live') rpcArgs.p_context = context;

  const { data, error } = await supabase.rpc('live_gift_xp', rpcArgs as never);

  if (!error) {
    const result = (data || {}) as {
      amount?: number;
      recipientNet?: number;
      hostShare?: number;
      giftSendId?: string | null;
      giftSlug?: string | null;
      giftName?: string | null;
      dailyRemaining?: number;
    };
    return {
      amount: typeof result.amount === 'number' ? result.amount : amount,
      recipientNet: result.recipientNet ?? amount,
      hostShare: result.hostShare ?? 0,
      giftSendId: result.giftSendId ?? undefined,
      giftSlug: result.giftSlug ?? collectible?.slug,
      giftName: result.giftName ?? collectible?.name,
      dailyRemaining:
        typeof result.dailyRemaining === 'number' ? result.dailyRemaining : undefined,
      context,
    };
  }

  // Older deployments may not have the atomic function yet. Legacy emoji
  // charms fall back to two validated `gift_xp` calls, but collectibles must
  // never degrade: they rely on the catalog, premium gate and gift_sends row.
  if (!isMissingFunction(error)) throw new Error(error.message);
  if (collectible || input.giftSlug) {
    throw new Error('Collectible gifting is not available yet. Please try again shortly.');
  }

  const hostShare = hostShareFor(amount, input.hostId, input.senderId, input.recipientId, context);
  const recipientNet = amount - hostShare;

  const primary = await supabase.rpc('gift_xp', {
    p_receiver_id: input.recipientId,
    p_amount: recipientNet,
  });
  if (primary.error) throw new Error(primary.error.message);

  if (hostShare > 0 && input.hostId) {
    const bonus = await supabase.rpc('gift_xp', {
      p_receiver_id: input.hostId,
      p_amount: hostShare,
    });
    if (bonus.error) {
      // The gift itself landed; do not fail the sender because the host bonus
      // could not post.
      console.warn('Live gift host bonus failed', bonus.error.message);
      return { amount, recipientNet, hostShare: 0, context };
    }
  }

  return { amount, recipientNet, hostShare, context };
}

export async function sendLiveGift(input: SendLiveGiftInput): Promise<SendLiveGiftResult> {
  const { amount, collectible } = resolveGift(input);
  const normalized: SendLiveGiftInput = { ...input, amount };

  if (collectible) {
    if (!shouldWriteToSupabase()) {
      throw new Error('Collectible gifts are not available on this deployment yet');
    }
    return giftViaSupabase(normalized, amount, collectible);
  }

  const writeFs = shouldWriteToFirestore();
  const writeSb = shouldWriteToSupabase();

  if (writeFs && writeSb) {
    // Firestore is the source of truth during the migration, and the Supabase
    // function is independently validated. Run both and surface the first
    // failure rather than silently dropping one side.
    const [firestore] = await Promise.all([
      giftViaFirestore(normalized, amount),
      giftViaSupabase(normalized, amount, null),
    ]);
    // Firestore is the source of truth during the migration; Supabase is the
    // mirror that the server-side function validates independently.
    return firestore;
  }

  if (writeSb) return giftViaSupabase(normalized, amount, null);
  return giftViaFirestore(normalized, amount);
}
