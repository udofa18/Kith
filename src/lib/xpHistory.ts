/**
 * XP history reads and presentation helpers.
 *
 * New XP changes are recorded in `users/{uid}/xpEvents` (see `recordXpEvent` in lib/xp.ts).
 * Existing direct and live gifts live in the top-level `xpTransactions` collection, so the history
 * merges both sources and turns them into signed entries: credits are positive, debits negative.
 */
import { collection, getDocs, limit, orderBy, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { firestoreTimestampToIso } from './db-mappers';

export const XP_HISTORY_LIMIT = 250;

export interface XpHistoryEntry {
  id: string;
  /** Signed: positive for XP earned or received, negative for XP spent or sent. */
  amount: number;
  kind: string;
  label: string;
  detail: string | null;
  relatedId: string | null;
  /** ISO timestamp, or null when an older record had no readable timestamp. */
  createdAt: string | null;
  source: 'event' | 'gift';
}

export interface RawXpTransaction {
  id: string;
  senderId: string;
  receiverId: string;
  amount: number;
  kind?: string | null;
  /** Where the gift was sent: 'live' | 'chat' | 'post'. Older rows omit it. */
  context?: string | null;
  eventId?: string | null;
  timestamp?: unknown;
}

type GiftContextKey = 'live' | 'chat' | 'post';

const GIFT_CONTEXT_DETAIL: Record<GiftContextKey, { sent: string; received: string }> = {
  live: { sent: 'Sent in a live room', received: 'From a live room' },
  chat: { sent: 'Sent in a chat', received: 'From a chat' },
  post: { sent: 'Sent on a post', received: 'From a post' },
};

function giftContextOf(row: RawXpTransaction): GiftContextKey | null {
  if (row.context === 'live' || row.context === 'chat' || row.context === 'post') return row.context;
  // Rows written before context existed were live-room gifts when they carried
  // a live gift kind; anything else was a direct/post XP gift.
  if (row.kind === 'live_gift' || row.kind === 'live_gift_host_bonus') return 'live';
  return null;
}

const KIND_LABELS: Record<string, string> = {
  session_attendance: 'Attended a live session',
  ask_question: 'Asked a question in a live session',
  vote_poll: 'Voted in a live poll',
  post_create: 'Published a post',
  challenge_complete: 'Completed a challenge',
  comment_create: 'Commented on a post',
  helpful_feedback: 'Feedback marked helpful',
  ship_log: 'Shared a ship log',
  onboarding_bonus: 'Completed onboarding',
  xp_gift_received: 'XP gift received',
  xp_gift_sent: 'XP gift sent',
  live_gift_received: 'Live gift received',
  live_gift_sent: 'Live gift sent',
  live_gift_host_bonus: 'Live gift host bonus',
  live_gift_host_share: 'Live gift host share',
  live_room_extension: 'Extended a live room (+15 min)',
  community_fee: 'Community membership fee',
  community_fee_received: 'Community membership fee earned',
  invite_reward: 'Invite welcome reward',
  invite_referral: 'Invite referral reward',
  admin_adjustment: 'Admin XP adjustment',
};

export function xpKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'XP activity';
  return KIND_LABELS[kind] ?? 'XP activity';
}

/** Pure merge so the Studio history can be tested without a Firestore connection. */
export function normalizeXpHistory(
  uid: string,
  events: Array<{ id: string; data: Record<string, any> }>,
  transactions: RawXpTransaction[],
  limitCount = XP_HISTORY_LIMIT,
): XpHistoryEntry[] {
  const entries: XpHistoryEntry[] = [];

  for (const { id, data } of events) {
    const amount = Number(data.amount);
    if (!Number.isFinite(amount) || amount === 0) continue;
    const kind = typeof data.kind === 'string' && data.kind ? data.kind : 'xp_activity';
    const label =
      typeof data.label === 'string' && data.label.trim() ? data.label.trim() : xpKindLabel(kind);
    const detail =
      typeof data.detail === 'string' && data.detail.trim() ? data.detail.trim() : null;
    entries.push({
      id: `event-${id}`,
      amount,
      kind,
      label,
      detail,
      relatedId: typeof data.relatedId === 'string' ? data.relatedId : null,
      createdAt: firestoreTimestampToIso(data.createdAt),
      source: 'event',
    });
  }

  const giftRows = transactions.filter(row => Number(row.amount) > 0);
  const hostBonusByKey = new Map<string, RawXpTransaction>();
  for (const row of giftRows) {
    if (row.kind === 'live_gift_host_bonus' && row.senderId === uid && row.receiverId !== uid) {
      hostBonusByKey.set(`${String(row.timestamp ?? '')}|${row.eventId ?? ''}`, row);
    }
  }
  for (const row of giftRows) {
    const magnitude = Math.abs(Number(row.amount));
    const createdAt = firestoreTimestampToIso(row.timestamp);
    const isLiveHostBonus = row.kind === 'live_gift_host_bonus';
    const isLiveGift = row.kind === 'live_gift';
    const context = giftContextOf(row);
    const contextDetail = context ? GIFT_CONTEXT_DETAIL[context] : null;

    if (row.receiverId === uid && row.senderId !== uid) {
      const liveRoomGift = isLiveGift && context === 'live';
      const kind = isLiveHostBonus
        ? 'live_gift_host_bonus'
        : liveRoomGift
          ? 'live_gift_received'
          : 'xp_gift_received';
      entries.push({
        id: `gift-${row.id}`,
        amount: magnitude,
        kind,
        label: xpKindLabel(kind),
        detail:
          isLiveGift || isLiveHostBonus
            ? (contextDetail?.received ?? 'From another member')
            : 'From another member',
        relatedId: row.eventId ?? null,
        createdAt,
        source: 'gift',
      });
      continue;
    }

    if (row.senderId !== uid || row.receiverId === uid) continue;

    if (isLiveHostBonus) {
      // The sender's debit for a live gift includes this host cut on the live_gift row below.
      // Any bonus row without its matching gift row is shown on its own so totals still reconcile.
      const key = `${String(row.timestamp ?? '')}|${row.eventId ?? ''}`;
      if (hostBonusByKey.has(key)) continue;
      entries.push({
        id: `gift-${row.id}`,
        amount: -magnitude,
        kind: 'live_gift_host_share',
        label: xpKindLabel('live_gift_host_share'),
        detail: 'Host cut from a live gift',
        relatedId: row.eventId ?? null,
        createdAt,
        source: 'gift',
      });
      continue;
    }

    if (isLiveGift) {
      const key = `${String(row.timestamp ?? '')}|${row.eventId ?? ''}`;
      const bonus = hostBonusByKey.get(key);
      const bonusAmount = bonus ? Math.abs(Number(bonus.amount)) : 0;
      const total = magnitude + bonusAmount;
      const liveRoom = context === 'live';
      const kind = liveRoom ? 'live_gift_sent' : 'xp_gift_sent';
      entries.push({
        id: `gift-${row.id}`,
        amount: -total,
        kind,
        label: xpKindLabel(kind),
        detail:
          bonusAmount > 0
            ? `Sent in a live room · includes ${bonusAmount} XP host share`
            : (contextDetail?.sent ?? 'Sent to another member'),
        relatedId: row.eventId ?? null,
        createdAt,
        source: 'gift',
      });
      continue;
    }

    entries.push({
      id: `gift-${row.id}`,
      amount: -magnitude,
      kind: 'xp_gift_sent',
      label: xpKindLabel('xp_gift_sent'),
      detail: 'Sent to another member',
      relatedId: row.eventId ?? null,
      createdAt,
      source: 'gift',
    });
  }

  return entries
    .sort((a, b) => {
      const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return bt - at;
    })
    .slice(0, limitCount);
}

export async function fetchXpHistory(
  uid: string,
  limitCount = XP_HISTORY_LIMIT,
): Promise<XpHistoryEntry[]> {
  if (!uid) return [];

  const [eventsSnap, receivedGiftsSnap, sentGiftsSnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'users', uid, 'xpEvents'),
        orderBy('createdAt', 'desc'),
        limit(limitCount),
      ),
    ),
    getDocs(query(collection(db, 'xpTransactions'), where('receiverId', '==', uid), limit(limitCount))),
    getDocs(query(collection(db, 'xpTransactions'), where('senderId', '==', uid), limit(limitCount))),
  ]);

  const eventRows = eventsSnap.docs.map(docSnap => ({
    id: docSnap.id,
    data: docSnap.data() as Record<string, any>,
  }));

  // A gift row can appear in both queries when both ids match; keying by doc id avoids duplicates.
  const giftById = new Map<string, RawXpTransaction>();
  for (const docSnap of [...receivedGiftsSnap.docs, ...sentGiftsSnap.docs]) {
    if (giftById.has(docSnap.id)) continue;
    const data = docSnap.data() as Record<string, any>;
    giftById.set(docSnap.id, {
      id: docSnap.id,
      senderId: String(data.senderId ?? ''),
      receiverId: String(data.receiverId ?? ''),
      amount: Number(data.amount ?? 0),
      kind: typeof data.kind === 'string' ? data.kind : null,
      context: typeof data.context === 'string' ? data.context : null,
      eventId: typeof data.eventId === 'string' ? data.eventId : null,
      timestamp: data.timestamp,
    });
  }

  return normalizeXpHistory(uid, eventRows, [...giftById.values()], limitCount);
}
