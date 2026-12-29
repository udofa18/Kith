/**
 * Real email verification (Phase 3).
 *
 * Kith sends a six-digit code and a signed verification link through Notix. The pending challenge
 * lives in Firestore `email_verifications/{uid}`; only hashes of the code and link token are
 * stored. Confirming either one marks the Firebase Auth email as verified.
 *
 * Google accounts are trusted by their provider (Google verifies the address). Email/password and
 * GitHub accounts must complete this flow before posting, messaging, selling or withdrawing.
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { firebaseApp, firestoreAdmin } from './firebaseApp.js';
import { emailAppUrl, sendEmail } from './emails.js';
import { notixConfigured } from './notix.js';
import { emailVerificationEmail } from './emailTemplates.js';

interface VerifyResult {
  status: number;
  body: Record<string, unknown>;
}

const CODE_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60_000;
const MAX_CODE_ATTEMPTS = 5;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function tokenSecret(): string {
  return (
    process.env.EMAIL_UNSUBSCRIBE_SECRET ||
    process.env.NOTIX_WEBHOOK_SECRET ||
    process.env.NOTIX_API_KEY ||
    'kith-email-verification'
  ).trim();
}

function signToken(uid: string, expiresAtMs: number): string {
  const payload = Buffer.from(JSON.stringify({ uid, exp: expiresAtMs }), 'utf8').toString('base64url');
  const signature = createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function parseToken(token: string): { uid: string; exp: number } | null {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.uid !== 'string' || typeof parsed.exp !== 'number') return null;
    if (parsed.exp <= Date.now()) return null;
    return { uid: parsed.uid, exp: parsed.exp };
  } catch {
    return null;
  }
}

function safeFirestore() {
  try {
    return firestoreAdmin();
  } catch {
    return null;
  }
}

async function callerContext(authorization?: string) {
  if (!authorization?.startsWith('Bearer ')) return null;
  const adminAuth = firebaseApp().auth();
  const decoded = await adminAuth.verifyIdToken(authorization.slice(7));
  const user = await adminAuth.getUser(decoded.uid);
  return { adminAuth, decoded, user };
}

function userIsGoogle(
  decoded: any,
  user: { providerData?: Array<{ providerId?: string | null }> },
  storedProviders: unknown,
): boolean {
  const identities = decoded?.firebase?.identities ?? {};
  return (
    Array.isArray(identities['google.com']) ||
    decoded?.firebase?.sign_in_provider === 'google.com' ||
    Boolean(user.providerData?.some((provider) => provider.providerId === 'google.com')) ||
    (Array.isArray(storedProviders) && storedProviders.includes('google.com'))
  );
}

/** Keeps legacy Google Auth records consistent without asking them for a code. */
async function ensureGoogleVerified(
  uid: string,
  adminAuth: any,
  user: any,
  email: string | null,
  profileExists: boolean,
  profileEmail: string | null,
): Promise<VerifyResult> {
  let updated = false;
  if (email && !user.email) {
    try {
      await adminAuth.updateUser(uid, { email });
      updated = true;
    } catch (error) {
      console.warn('Could not restore Google account email:', error);
    }
  }
  if (email && profileExists && !profileEmail) {
    try {
      await firestoreAdmin().doc(`users/${uid}`).set({ email }, { merge: true });
    } catch (error) {
      console.warn('Could not backfill Google profile email:', error);
    }
  }
  if (!user.emailVerified) {
    await adminAuth.updateUser(uid, { emailVerified: true });
    updated = true;
  }
  try {
    await firestoreAdmin().doc(`email_verifications/${uid}`).delete();
  } catch {
    /* nothing pending */
  }
  return { status: 200, body: { verified: true, updated, trusted: true } };
}

async function resolveAccount(
  uid: string,
  decoded: any,
  user: any,
): Promise<{ email: string | null; profileExists: boolean; profileEmail: string | null; profileName: string | null; isGoogle: boolean }> {
  let profileExists = false;
  let profileEmail: string | null = null;
  let profileName: string | null = null;
  let storedProviders: unknown = null;
  try {
    const snap = await firestoreAdmin().doc(`users/${uid}`).get();
    profileExists = Boolean(snap?.exists);
    if (snap?.exists) {
      const data = snap.data() ?? {};
      const stored = data.email;
      if (typeof stored === 'string' && stored.trim()) profileEmail = stored.trim();
      const display = data.displayName ?? data.display_name;
      if (typeof display === 'string' && display.trim()) profileName = display.trim();
      storedProviders = data.providers;
    }
  } catch {
    /* profile is optional */
  }
  const email =
    user.email?.trim() ||
    user.providerData?.find((provider: any) => provider.email?.trim())?.email?.trim() ||
    profileEmail ||
    null;
  return {
    email: email ? email.toLowerCase() : null,
    profileExists,
    profileEmail,
    profileName,
    isGoogle: userIsGoogle(decoded, user, storedProviders),
  };
}

async function markVerified(uid: string, expectedEmail: string | null): Promise<VerifyResult> {
  const adminAuth = firebaseApp().auth();
  try {
    const user = await adminAuth.getUser(uid);
    const currentEmail =
      user.email?.trim().toLowerCase() ||
      user.providerData?.find((provider: any) => provider.email?.trim())?.email?.trim().toLowerCase() ||
      null;
    if (expectedEmail && currentEmail && expectedEmail !== currentEmail) {
      return { status: 400, body: { error: 'This verification link is for a different email address.' } };
    }
    if (!user.emailVerified) {
      await adminAuth.updateUser(uid, { emailVerified: true });
    }
  } catch {
    return { status: 400, body: { error: 'This verification link is invalid or has expired.' } };
  }
  try {
    await firestoreAdmin().doc(`email_verifications/${uid}`).delete();
  } catch {
    /* best-effort cleanup */
  }
  return { status: 200, body: { verified: true } };
}

export interface ConfirmInput {
  code?: unknown;
  token?: unknown;
}

/**
 * Confirms a pending verification with either the signed link token (public) or the six-digit
 * code (signed-in caller).
 */
export async function confirmCallerEmail(
  input: ConfirmInput,
  authorization?: string,
): Promise<VerifyResult> {
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  const code = typeof input.code === 'string' ? input.code.trim() : '';

  if (token) {
    const parsed = parseToken(token);
    if (!parsed) {
      return { status: 400, body: { error: 'This verification link is invalid or has expired.' } };
    }
    const fs = safeFirestore();
    if (!fs) return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
    try {
      const snap = await fs.doc(`email_verifications/${parsed.uid}`).get();
      if (!snap?.exists) {
        return { status: 400, body: { error: 'This verification link is invalid or has expired.' } };
      }
      const data = snap.data() ?? {};
      const expiresAt = Date.parse(String(data.expiresAt || ''));
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        return { status: 400, body: { error: 'This verification link has expired. Request a new email.' } };
      }
      if (typeof data.tokenHash === 'string' && data.tokenHash !== sha256(token)) {
        return { status: 400, body: { error: 'This verification link is invalid or has expired.' } };
      }
      return markVerified(parsed.uid, data.email ? String(data.email) : null);
    } catch (error) {
      console.error('Email verification token check failed:', error);
      return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
    }
  }

  if (!code) return { status: 400, body: { error: 'Enter the verification code or open the link.' } };
  if (!/^\d{6}$/.test(code)) return { status: 400, body: { error: 'Enter the 6-digit code.' } };

  let context;
  try {
    context = await callerContext(authorization);
  } catch {
    context = null;
  }
  if (!context) return { status: 401, body: { error: 'Sign in required' } };

  const fs = safeFirestore();
  if (!fs) return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
  try {
    const snap = await fs.doc(`email_verifications/${context.decoded.uid}`).get();
    if (!snap?.exists) {
      return { status: 400, body: { error: 'No verification is pending. Request a new email.' } };
    }
    const data = snap.data() ?? {};
    const expiresAt = Date.parse(String(data.expiresAt || ''));
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      return { status: 400, body: { error: 'Your verification code expired. Request a new email.' } };
    }
    const attempts = Number(data.attempts) || 0;
    if (attempts >= MAX_CODE_ATTEMPTS) {
      return { status: 429, body: { error: 'Too many attempts. Request a new verification email.' } };
    }
    if (data.codeHash !== sha256(`${context.decoded.uid}:${code}`)) {
      try {
        await fs.doc(`email_verifications/${context.decoded.uid}`).set(
          { attempts: attempts + 1, updatedAt: new Date().toISOString() },
          { merge: true },
        );
      } catch {
        /* ignore attempt counter write failure */
      }
      return { status: 400, body: { error: 'That code is not correct. Check the email and try again.' } };
    }
    return markVerified(context.decoded.uid, data.email ? String(data.email) : null);
  } catch (error) {
    console.error('Email verification code check failed:', error);
    return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
  }
}

/**
 * POST /api/auth/verify-email:
 * - with `code` or `token`: confirms verification;
 * - otherwise: Google accounts are trusted immediately, verified accounts return early, and every
 *   other account receives a fresh Notix verification code + link (rate-limited per uid).
 */
export async function requestOrConfirmEmailVerification(
  body: ConfirmInput,
  authorization?: string,
): Promise<VerifyResult> {
  if (body?.code || body?.token) return confirmCallerEmail(body, authorization);

  let context;
  try {
    context = await callerContext(authorization);
  } catch {
    return { status: 401, body: { error: 'Sign in required' } };
  }
  if (!context) return { status: 401, body: { error: 'Sign in required' } };
  const { adminAuth, decoded, user } = context;

  try {
    const account = await resolveAccount(decoded.uid, decoded, user);

    if (account.isGoogle) {
      return ensureGoogleVerified(
        decoded.uid,
        adminAuth,
        user,
        account.email,
        account.profileExists,
        account.profileEmail,
      );
    }

    if (user.emailVerified === true) {
      return { status: 200, body: { verified: true, alreadyVerified: true } };
    }
    if (!account.email) {
      return { status: 400, body: { error: 'Add an email address to your account first.' } };
    }

    const fs = safeFirestore();
    if (!fs) return { status: 500, body: { error: 'Could not send the verification email. Try again.' } };
    if (!notixConfigured()) {
      return { status: 503, body: { error: 'Email is not configured yet. Ask the site operator to set up Notix.' } };
    }

    const now = Date.now();
    let previousSentAt = 0;
    try {
      const previous = await fs.doc(`email_verifications/${decoded.uid}`).get();
      if (previous?.exists) {
        previousSentAt = Date.parse(String(previous.data()?.sentAt || '')) || 0;
      }
    } catch {
      /* first send */
    }
    if (now - previousSentAt < RESEND_COOLDOWN_MS) {
      return { status: 200, body: { ok: true, sent: false, skipped: 'cooldown' } };
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const token = signToken(decoded.uid, now + CODE_TTL_MS);
    const tokenBytes = randomBytes(8).toString('base64url');
    const expiresAt = new Date(now + CODE_TTL_MS).toISOString();
    const name = user.displayName || account.profileName || account.email.split('@')[0];

    await fs.doc(`email_verifications/${decoded.uid}`).set(
      {
        uid: decoded.uid,
        email: account.email,
        codeHash: sha256(`${decoded.uid}:${code}`),
        tokenHash: sha256(token),
        sentAt: new Date(now).toISOString(),
        expiresAt,
        attempts: 0,
        updatedAt: new Date(now).toISOString(),
      },
      { merge: true },
    );

    const appUrl = emailAppUrl();
    const outcome = await sendEmail({
      key: `email-verification:${decoded.uid}:${now}:${tokenBytes}`,
      to: account.email,
      template: 'email_verification',
      rendered: emailVerificationEmail({
        name,
        code,
        verifyUrl: `${appUrl}/verify-email?token=${encodeURIComponent(token)}`,
        expiresInMinutes: Math.round(CODE_TTL_MS / 60_000),
      }),
    });

    if (!outcome.ok && !outcome.skipped) {
      return { status: 500, body: { error: outcome.error || 'Could not send the verification email. Try again.' } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        sent: outcome.ok,
        skipped: outcome.skipped ?? null,
        expiresAt,
      },
    };
  } catch (error) {
    console.error('Email verification request failed:', error);
    return { status: 500, body: { error: 'Could not send the verification email. Try again.' } };
  }
}

/** Public link confirmation used by `GET /api/auth/verify-email?token=...`. */
export async function confirmEmailVerificationToken(token: string): Promise<VerifyResult> {
  return confirmCallerEmail({ token });
}
