import {
  doc, getDoc, getDocs, setDoc, serverTimestamp, increment, collection, query, where, limit,
  startAfter, type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../../firebase';
import { recordXpEvent } from '../../lib/xp';
import { getSupabase } from '../../supabase';
import { dualWrite, dualRead } from './utils';
import { firestoreUserToRow, supabaseUserToApp } from '../../lib/db-mappers';
import { FREE_DAILY_GIFT_XP } from '../../lib/giftCatalog';
import type { UserInterestsInput } from '../../lib/onboarding-topics';

export const ONBOARDING_XP_BONUS = 250;

export interface OnboardingProfile {
  username: string;
  displayName: string;
  bio: string;
  profileImage: string;
  accountType: 'personal' | 'brand';
}

type OnboardingFields = OnboardingProfile & { skills: string[] };

const PROFILE_COLUMNS: Record<keyof OnboardingFields, string> = {
  username: 'username',
  displayName: 'display_name',
  bio: 'bio',
  profileImage: 'profile_image',
  accountType: 'account_type',
  skills: 'skills',
};

export interface SyncUserInput {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  providerData: Array<{ providerId: string; email?: string | null; displayName?: string | null; photoURL?: string | null }>;
}

export class UsersRepository {
  async getById(uid: string): Promise<Record<string, unknown> | null> {
    return dualRead<Record<string, unknown> | null>(
      async () => {
        const snap = await getDoc(doc(db, 'users', uid));
        return snap.exists() ? { id: snap.id, ...snap.data() } : null;
      },
      async () => {
        const { data, error } = await getSupabase().from('users').select('*').eq('id', uid).maybeSingle();
        if (error) throw error;
        return data ? supabaseUserToApp(data as Record<string, unknown>) : null;
      },
      'users'
    );
  }

  async syncUser(user: SyncUserInput): Promise<void> {
    const providers = user.providerData.map((p) => p.providerId);
    const existing = await this.getById(user.uid);

    const baseUsername =
      user.email?.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';

    const firestoreData = existing
      ? {
          // Keep the stored email stable: rules do not let a member replace it, and a GitHub
          // account that later adds an email keeps the original (possibly empty) value.
          email: existing.email ?? null,
          displayName: user.displayName || user.providerData?.[0]?.displayName || existing.displayName || null,
          photoURL: user.photoURL || user.providerData?.[0]?.photoURL || existing.photoURL || null,
          providers,
          xp: existing.xp ?? 100,
          totalSales: existing.totalSales ?? 0,
          totalImpressions: existing.totalImpressions ?? 0,
          dailyGiftingRemaining: existing.dailyGiftingRemaining ?? FREE_DAILY_GIFT_XP,
          lastGiftingReset: existing.lastGiftingReset ?? new Date().toISOString(),
          onboardingCompleted: existing.onboardingCompleted ?? false,
          username: existing.username || baseUsername.slice(0, 30) + Math.floor(Math.random() * 1000),
          uid: user.uid,
        }
      : {
          uid: user.uid,
          email: user.email || user.providerData?.[0]?.email || null,
          username: baseUsername.slice(0, 30) + Math.floor(Math.random() * 1000),
          displayName: user.displayName || user.providerData?.[0]?.displayName || null,
          photoURL: user.photoURL || user.providerData?.[0]?.photoURL || null,
          onboardingCompleted: false,
          xp: 100,
          providers,
          totalSales: 0,
          totalImpressions: 0,
          dailyGiftingRemaining: FREE_DAILY_GIFT_XP,
          lastGiftingReset: new Date().toISOString(),
          createdAt: serverTimestamp(),
        };

    await dualWrite(
      () => setDoc(doc(db, 'users', user.uid), firestoreData, { merge: !existing }),
      async () => {
        const row = firestoreUserToRow(user.uid, {
          ...firestoreData,
          createdAt: existing?.createdAt || new Date().toISOString(),
        });
        const { error } = await getSupabase().from('users').upsert(row as never);
        if (error) throw error;
      },
      'syncUser'
    );
  }

  async isUsernameAvailable(username: string, uid: string): Promise<boolean> {
    return dualRead(
      async () => {
        const snap = await getDocs(query(collection(db, 'users'), where('username', '==', username), limit(2)));
        return snap.docs.every((d) => d.id === uid);
      },
      async () => {
        const { data, error } = await getSupabase().from('users').select('id').eq('username', username).limit(2);
        if (error) throw error;
        return (data || []).every((row) => (row as { id: string }).id === uid);
      },
      'users'
    );
  }

  /** Persist a partial onboarding profile plus the step reached, so a refresh resumes in place. */
  async saveOnboardingProgress(uid: string, step: number, profile: Partial<OnboardingFields> = {}): Promise<void> {
    const row: Record<string, unknown> = { onboarding_step: step, updated_at: new Date().toISOString() };
    for (const [key, column] of Object.entries(PROFILE_COLUMNS)) {
      const value = profile[key as keyof OnboardingFields];
      if (value !== undefined) row[column] = value;
    }

    await dualWrite(
      () => setDoc(doc(db, 'users', uid), { ...profile, onboardingStep: step, updatedAt: serverTimestamp() }, { merge: true }),
      async () => {
        const { error } = await getSupabase().from('users').update(row as never).eq('id', uid);
        if (error) throw error;
      },
      'saveOnboardingProgress'
    );
  }

  /** Write the interests document FeedService reads for ranking. */
  async saveInterests(uid: string, interests: UserInterestsInput): Promise<void> {
    await dualWrite(
      () => setDoc(doc(db, 'userInterests', uid), { ...interests, updatedAt: serverTimestamp() }),
      async () => {
        const { error } = await getSupabase().from('user_interests').upsert({
          user_id: uid,
          categories: interests.categories,
          skills: interests.skills,
          hashtags: interests.hashtags,
          followed_topics: interests.followedTopics,
        } as never);
        if (error) throw error;
      },
      'saveInterests'
    );
  }

  /** Mark onboarding done and grant the one-time XP bonus (skipped if already completed). */
  async completeOnboarding(uid: string, step: number): Promise<void> {
    const existing = await this.getById(uid);
    if (existing?.onboardingCompleted) return;
    const xp = ((existing?.xp as number) ?? 0) + ONBOARDING_XP_BONUS;

    await dualWrite(
      () =>
        setDoc(
          doc(db, 'users', uid),
          { onboardingCompleted: true, onboardingStep: step, xp: increment(ONBOARDING_XP_BONUS), updatedAt: serverTimestamp() },
          { merge: true }
        ),
      async () => {
        const { error } = await getSupabase()
          .from('users')
          .update({ onboarding_completed: true, onboarding_step: step, xp, updated_at: new Date().toISOString() } as never)
          .eq('id', uid);
        if (error) throw error;
      },
      'completeOnboarding'
    );
    await recordXpEvent(uid, {
      amount: ONBOARDING_XP_BONUS,
      kind: 'onboarding_bonus',
      label: 'Completed onboarding',
      detail: 'Welcome to Kith',
    });
  }

  async getTopByXp(limit: number, cursor?: QueryDocumentSnapshot): Promise<{ items: Record<string, unknown>[]; cursor: QueryDocumentSnapshot | null }> {
    return dualRead<{ items: Record<string, unknown>[]; cursor: QueryDocumentSnapshot | null }>(
      async () => {
        const { getDocs, collection, query, orderBy, limit: fbLimit, startAfter } = await import('firebase/firestore');
        const constraints: any[] = [orderBy('xp', 'desc'), fbLimit(limit)];
        if (cursor) constraints.push(startAfter(cursor));
        const snap = await getDocs(query(collection(db, 'users'), ...constraints));
        return {
          items: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
          cursor: snap.docs.length === limit ? snap.docs[snap.docs.length - 1] : null,
        };
      },
      async () => {
        const { data, error } = await getSupabase()
          .from('users')
          .select('*')
          .order('xp', { ascending: false })
          .limit(limit);
        if (error) throw error;
        const rows = (data || []).map((row) => supabaseUserToApp(row as Record<string, unknown>));
        return { items: rows, cursor: null };
      },
      'users'
    );
  }
}

export const usersRepository = new UsersRepository();
