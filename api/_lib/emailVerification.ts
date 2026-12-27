/**
 * Marks the signed-in member's email as verified.
 *
 * Kith trusts emails supplied by email/password sign-up and OAuth providers (Google/GitHub are
 * checked by the provider), so accounts do not need to click a verification link before posting.
 * Only the caller's own account can be updated, and the uid comes from a verified ID token.
 *
 * Legacy Google accounts can arrive without an email on the Auth record. For those we backfill the
 * address from the provider data or the member's profile document and still mark them verified,
 * so they are never asked to add an email/password in Settings again.
 */
import { firebaseApp, firestoreAdmin } from './firebaseApp.js';

interface VerifyResult {
  status: number;
  body: Record<string, unknown>;
}

export async function autoVerifyCallerEmail(authorization?: string): Promise<VerifyResult> {
  if (!authorization?.startsWith('Bearer ')) {
    return { status: 401, body: { error: 'Sign in required' } };
  }

  try {
    const adminAuth = firebaseApp().auth();
    const decoded = await adminAuth.verifyIdToken(authorization.slice(7));
    const user = await adminAuth.getUser(decoded.uid);

    const identities = decoded.firebase?.identities ?? {};
    let isGoogleAccount =
      Array.isArray(identities['google.com']) ||
      decoded.firebase?.sign_in_provider === 'google.com' ||
      user.providerData.some((provider) => provider.providerId === 'google.com');

    let email =
      user.email?.trim() ||
      user.providerData.find((provider) => provider.email?.trim())?.email?.trim() ||
      '';
    let profileEmail: string | null = null;
    let profileExists = false;
    let profileIsGoogle = false;
    try {
      const profileSnap = await firestoreAdmin().doc(`users/${decoded.uid}`).get();
      profileExists = profileSnap.exists;
      const stored = profileSnap.exists ? profileSnap.get('email') : null;
      if (typeof stored === 'string' && stored.trim()) profileEmail = stored.trim();
      const storedProviders = profileSnap.exists ? profileSnap.get('providers') : null;
      profileIsGoogle = Array.isArray(storedProviders) && storedProviders.includes('google.com');
    } catch (readError) {
      console.warn('Could not read profile email during verification:', readError);
    }
    if (!email && profileEmail) email = profileEmail;
    if (profileIsGoogle) isGoogleAccount = true;

    if (!email && !isGoogleAccount) {
      return { status: 400, body: { error: 'Add an email address to your account first.' } };
    }

    let updated = false;

    // Restore an address that went missing from a legacy Google Auth record.
    if (email && !user.email) {
      try {
        await adminAuth.updateUser(decoded.uid, { email });
        updated = true;
      } catch (backfillError) {
        console.warn('Could not restore account email during verification:', backfillError);
      }
    }

    // Keep the stored profile email in sync so the app never displays a blank address.
    if (email && profileExists && !profileEmail) {
      try {
        await firestoreAdmin().doc(`users/${decoded.uid}`).set({ email }, { merge: true });
      } catch (profileError) {
        console.warn('Could not backfill profile email during verification:', profileError);
      }
    }

    if (!user.emailVerified) {
      await adminAuth.updateUser(decoded.uid, { emailVerified: true });
      updated = true;
    }
    return { status: 200, body: { verified: true, updated } };
  } catch (error) {
    console.error('Auto email verification error:', error);
    return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
  }
}
