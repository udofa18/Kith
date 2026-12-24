/**
 * Marks the signed-in member's email as verified.
 *
 * Kith trusts emails supplied by email/password sign-up and OAuth providers (Google/GitHub are
 * checked by the provider), so accounts do not need to click a verification link before posting.
 * Only the caller's own account can be updated, and the uid comes from a verified ID token.
 */
import { firebaseApp } from './firebaseApp.js';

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
    if (!user.email) {
      return { status: 400, body: { error: 'Add an email address to your account first.' } };
    }
    if (user.emailVerified) {
      return { status: 200, body: { verified: true, updated: false } };
    }
    await adminAuth.updateUser(decoded.uid, { emailVerified: true });
    return { status: 200, body: { verified: true, updated: true } };
  } catch (error) {
    console.error('Auto email verification error:', error);
    return { status: 500, body: { error: 'Could not verify your email. Try again.' } };
  }
}
