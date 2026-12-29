/**
 * Email verification state and actions, shared by the app-wide banner, settings and verify page.
 *
 * Kith sends a six-digit code and a signed link through Notix (`POST /api/auth/verify-email`).
 * Confirming either one sets Firebase `emailVerified`. The value on the client can be stale after
 * the link is opened in another tab, so `refreshEmailVerification()` reloads the user and forces
 * a fresh ID token (which updates the `email_verified` claim Firestore rules check).
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { toast } from 'react-hot-toast';
import { auth } from '../../firebase';
import { userEmailIsVerified } from '../../lib/authIdentity';

export { userEmailIsVerified };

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
  return userEmailIsVerified(auth.currentUser);
}

/** Call after sign-in/out or a reload so every verification surface re-renders. */
export function notifyVerificationChanged(): void {
  for (const listener of listeners) listener();
}

export function isEmailVerified(): boolean {
  return userEmailIsVerified(auth.currentUser);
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

async function authToken(): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

async function refreshLocalUser(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user) return false;
  try {
    await user.reload();
    await user.getIdToken(true);
    notifyVerificationChanged();
    return userEmailIsVerified(auth.currentUser ?? user);
  } catch {
    return isEmailVerified();
  }
}

interface VerifyApiResponse {
  ok?: boolean;
  verified?: boolean;
  sent?: boolean;
  skipped?: string | null;
  error?: string;
  expiresAt?: string;
}

async function postVerify(body: Record<string, unknown>, withAuth: boolean): Promise<{ status: number; data: VerifyApiResponse | null }> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (withAuth) {
      const token = await authToken();
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch('/api/auth/verify-email', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => null)) as VerifyApiResponse | null;
    return { status: response.status, data };
  } catch {
    return { status: 0, data: null };
  }
}

function markCooldown(uid?: string | null): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(cooldownKey(uid), String(Date.now()));
  } catch {
    /* storage can be unavailable */
  }
}

export interface VerificationRequestResult {
  ok: boolean;
  sent?: boolean;
  verified?: boolean;
  skipped?: string | null;
  error?: string;
}

/**
 * Requests a fresh Notix code + signed link for the signed-in member. Google accounts are trusted
 * by the server immediately and return `verified: true`; verified accounts return early.
 */
export async function requestEmailVerification(options: { silent?: boolean } = {}): Promise<VerificationRequestResult> {
  const user = auth.currentUser;
  if (!user) return { ok: false, error: 'Sign in required.' };
  if (userEmailIsVerified(user)) {
    notifyVerificationChanged();
    return { ok: true, verified: true, sent: false };
  }
  if (!user.email) return { ok: false, error: 'Add an email address to your account first.' };

  const wait = cooldownRemaining(user.uid);
  if (!options.silent && wait > 0) {
    return { ok: false, error: `Please wait ${wait}s before resending.` };
  }
  if (options.silent && wait > 0) {
    return { ok: true, sent: false, skipped: 'cooldown' };
  }

  const token = await authToken();
  if (!token) return { ok: false, error: 'Sign in required.' };

  const { status, data } = await postVerify({}, true);
  if (status === 0 || !data) {
    return { ok: false, error: 'Could not reach Kith. Check your connection and try again.' };
  }
  if (!status || status >= 400) {
    return { ok: false, error: data.error || 'Could not send the verification email. Try again.' };
  }
  if (data.verified) {
    await refreshLocalUser();
    return { ok: true, verified: true, sent: false };
  }
  if (data.sent) {
    markCooldown(user.uid);
    return { ok: true, sent: true, skipped: data.skipped ?? null, verified: false };
  }
  if (data.skipped === 'cooldown') {
    markCooldown(user.uid);
    return { ok: true, sent: false, skipped: 'cooldown' };
  }
  return { ok: true, sent: false, skipped: data.skipped ?? null };
}

export async function resendVerificationEmail(): Promise<{ ok: boolean; error?: string; skipped?: string | null }> {
  const result = await requestEmailVerification();
  if (!result.ok) return { ok: false, error: result.error };
  if (result.verified) return { ok: true };
  return { ok: true, skipped: result.skipped ?? null };
}

/**
 * Fire-and-forget helper used after signup/sign-in and when an email is added. Respects the local
 * cooldown; the server enforces its own cooldown and skips Google accounts.
 */
export function sendVerificationEmailIfNeeded(): void {
  void requestEmailVerification({ silent: true }).catch(() => undefined);
}

export async function confirmEmailVerificationCode(code: string): Promise<{ ok: boolean; verified?: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { ok: false, error: 'Sign in required.' };
  const cleaned = code.replace(/\D/g, '').slice(0, 6);
  if (!/^\d{6}$/.test(cleaned)) return { ok: false, error: 'Enter the 6-digit code.' };

  const { status, data } = await postVerify({ code: cleaned }, true);
  if (status === 0 || !data) {
    return { ok: false, error: 'Could not reach Kith. Check your connection and try again.' };
  }
  if (status >= 400 || data.error) {
    return { ok: false, error: data.error || 'That code is not correct. Check the email and try again.' };
  }
  const verified = await refreshLocalUser();
  return { ok: true, verified: verified || data.verified === true };
}

/** Confirms a signed link token. Works without a signed-in session; refreshes the local user if present. */
export async function confirmEmailVerificationToken(token: string): Promise<{ ok: boolean; verified?: boolean; error?: string }> {
  if (!token.trim()) return { ok: false, error: 'This verification link is invalid or has expired.' };
  try {
    const response = await fetch(`/api/auth/verify-email?token=${encodeURIComponent(token.trim())}`);
    const data = (await response.json().catch(() => null)) as VerifyApiResponse | null;
    if (!response.ok || !data || data.error) {
      return { ok: false, error: data?.error || 'This verification link is invalid or has expired.' };
    }
    if (auth.currentUser) await refreshLocalUser();
    return { ok: true, verified: true };
  } catch {
    return { ok: false, error: 'Could not reach Kith. Check your connection and try again.' };
  }
}

export async function refreshEmailVerification(): Promise<{ verified: boolean; error?: string }> {
  const user = auth.currentUser;
  if (!user) return { verified: false, error: 'Sign in required.' };
  try {
    await user.reload();
    await user.getIdToken(true);
    const fresh = auth.currentUser ?? user;
    notifyVerificationChanged();
    return { verified: userEmailIsVerified(fresh) };
  } catch {
    return { verified: false, error: 'Could not check your verification status. Try again.' };
  }
}

/**
 * Soft gate for actions that need a verified email (posting, commenting, messaging, selling,
 * payouts). Returns true when allowed; otherwise explains how to verify and returns false.
 */
export function requireVerifiedEmail(action = 'continue'): boolean {
  if (isEmailVerified()) return true;
  toast.error(
    `Verify your email to ${action}. Enter the 6-digit code from your inbox, or request a new one from Settings → Account.`,
    { id: 'email-verification-required' },
  );
  return false;
}
