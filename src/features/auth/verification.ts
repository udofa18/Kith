/**
 * Email verification state and actions, shared by the app-wide banner and settings.
 *
 * Firebase keeps `emailVerified` on the auth user. The value can be stale after the member clicks
 * the link in their inbox, so `refreshEmailVerification()` reloads the user and forces a new ID
 * token (which also updates the `email_verified` claim Firestore rules check).
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { toast } from 'react-hot-toast';
import { sendEmailVerification } from 'firebase/auth';
import { auth } from '../../firebase';

export const RESEND_COOLDOWN_MS = 60_000;
const cooldownKey = (uid: string) => `kith:verify-email-sent:${uid}`;

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): boolean {
  return auth.currentUser?.emailVerified === true;
}

/** Call after sign-in/out or a reload so every verification surface re-renders. */
export function notifyVerificationChanged(): void {
  for (const listener of listeners) listener();
}

export function isEmailVerified(): boolean {
  return auth.currentUser?.emailVerified === true;
}

/** Live `emailVerified` flag from the Firebase auth user. */
export function useEmailVerified(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

export function cooldownRemaining(uid?: string | null): number {
  if (!uid || typeof window === 'undefined') return 0;
  const sentAt = Number(window.localStorage.getItem(cooldownKey(uid)) ?? 0);
  if (!sentAt) return 0;
  return Math.max(0, Math.ceil((sentAt + RESEND_COOLDOWN_MS - Date.now()) / 1000));
}

/** Ticks down once a second while a resend cooldown is active. */
export function useResendCooldown(uid?: string | null): number {
  const [remaining, setRemaining] = useState(() => cooldownRemaining(uid));

  useEffect(() => {
    setRemaining(cooldownRemaining(uid));
    const timer = window.setInterval(() => setRemaining(cooldownRemaining(uid)), 1000);
    return () => window.clearInterval(timer);
  }, [uid]);

  return remaining;
}

export async function refreshEmailVerification(): Promise<{ verified: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { verified: false, error: 'Sign in required.' };
  try {
    await user.reload();
    await user.getIdToken(true);
    const fresh = auth.currentUser ?? user;
    notifyVerificationChanged();
    return { verified: fresh.emailVerified === true };
  } catch {
    return { verified: false, error: 'Could not check your verification status. Try again.' };
  }
}

export async function resendVerificationEmail(): Promise<{ ok: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { ok: false, error: 'Sign in required.' };
  if (!user.email) return { ok: false, error: 'Add an email address to your account first.' };
  if (user.emailVerified) {
    notifyVerificationChanged();
    return { ok: true };
  }

  const wait = cooldownRemaining(user.uid);
  if (wait > 0) return { ok: false, error: `Please wait ${wait}s before resending.` };

  try {
    await sendEmailVerification(user);
    window.localStorage.setItem(cooldownKey(user.uid), String(Date.now()));
    return { ok: true };
  } catch (error: any) {
    if (error?.code === 'auth/too-many-requests') {
      return { ok: false, error: 'Too many emails requested. Try again in a few minutes.' };
    }
    return { ok: false, error: 'Could not send the verification email. Try again.' };
  }
}

/**
 * Soft gate for actions that need a verified email (posting, commenting, messaging, selling,
 * payouts). Returns true when allowed; otherwise explains how to verify and returns false.
 */
export function requireVerifiedEmail(action = 'continue'): boolean {
  if (isEmailVerified()) return true;
  toast.error(
    `Verify your email to ${action}. Check your inbox, or resend the link from Settings → Account.`,
    { id: 'email-verification-required' },
  );
  return false;
}
