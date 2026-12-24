import { addDoc, collection, doc, increment, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { xpKindLabel } from './xpHistory';

export type XPGainType = 'session_attendance' | 'ask_question' | 'vote_poll' | 'post_create' | 'challenge_complete';

const XP_VALUES: Record<XPGainType, number> = {
  session_attendance: 50,
  ask_question: 10,
  vote_poll: 5,
  post_create: 20,
  challenge_complete: 100
};

export interface XpEventInput {
  amount: number;
  kind: string;
  label?: string;
  detail?: string | null;
  relatedId?: string | null;
}

/** Append an entry to the user's XP ledger. History is best-effort and must not block the award. */
export async function recordXpEvent(userId: string, event: XpEventInput): Promise<void> {
  if (!userId || !Number.isFinite(event.amount) || event.amount === 0) return;
  try {
    await addDoc(collection(db, 'users', userId, 'xpEvents'), {
      amount: event.amount,
      kind: event.kind,
      label: event.label?.trim() || xpKindLabel(event.kind),
      detail: event.detail?.trim() || null,
      relatedId: event.relatedId || null,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Could not record XP history:', error);
  }
}

/** Increment (or decrement) a member's total XP and add the matching history entry. */
export async function awardXP(
  userId: string,
  amount: number,
  kind: string,
  options: Omit<XpEventInput, 'amount' | 'kind'> = {},
): Promise<void> {
  await updateDoc(doc(db, 'users', userId), {
    xp: increment(amount),
  });
  await recordXpEvent(userId, { amount, kind, ...options });
}

export const gainXP = async (userId: string, type: XPGainType, relatedId?: string) => {
  const amount = XP_VALUES[type];

  try {
    // Routine XP gains are deliberately silent: the bell is for activity from other people, not
    // a log of your own actions.
    await awardXP(userId, amount, type, { relatedId });
    return amount;
  } catch (error) {
    console.error('Error gaining XP:', error);
    return 0;
  }
};
