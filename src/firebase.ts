import { initializeApp } from 'firebase/app';
import { getAuth, GithubAuthProvider, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const githubProvider = new GithubAuthProvider();
githubProvider.addScope('user:email');
githubProvider.addScope('read:user');

export const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('email');
googleProvider.addScope('profile');

// Test connection
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error("Please check your Firebase configuration. The client is offline.");
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

/** Error codes Firestore returns when quota is exhausted. */
export const FIRESTORE_QUOTA_CODES = new Set([
  'quota-exceeded',
  'resource-exhausted',
  'unavailable',
]);

/** Error codes that indicate an authentication problem, not a database problem. */
export const AUTH_ERROR_CODES = new Set([
  'auth/user-not-found',
  'auth/wrong-password',
  'auth/invalid-credential',
  'auth/invalid-email',
  'auth/email-already-in-use',
  'auth/weak-password',
  'auth/too-many-requests',
  'auth/popup-blocked',
  'auth/network-request-failed',
  'auth/credential-already-in-use',
  'auth/account-exists-with-different-credential',
  'auth/requires-recent-login',
]);

/** Classification of a Firestore/auth error for correct handling upstream. */
export interface FirestoreErrorClassification {
  code: string | null;
  message: string;
  isAuthError: boolean;
  isQuotaExhausted: boolean;
  isFirestoreError: boolean;
  operationType: OperationType;
  path: string | null;
  userId: string | null;
  email: string | null;
}

export function classifyError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorClassification {
  const err = error instanceof Error ? error : new Error(String(error));
  const code = (error as any)?.code ?? null;
  const message = err.message;

  const isAuthError = AUTH_ERROR_CODES.has(code ?? '');
  const isQuotaExhausted = FIRESTORE_QUOTA_CODES.has(code ?? '') || message.includes('quota') || message.includes('Resource exhausted');
  // Firestore SDK errors carry a `code` like 'not-found', 'permission-denied', 'unavailable', etc.
  const isFirestoreError = Boolean(code && !code.startsWith('auth/'));

  return {
    code,
    message,
    isAuthError,
    isQuotaExhausted,
    isFirestoreError,
    operationType,
    path,
    userId: auth.currentUser?.uid ?? null,
    email: auth.currentUser?.email ?? null,
  };
}

/**
 * Handle a Firestore error with proper classification.
 *
 * Auth failures are NOT rethrown as Firestore errors - callers should inspect
 * `classification.isAuthError` and handle sign-in separately from database
 * retrieval. Quota exhaustion is detected so the UI can degrade gracefully
 * (show cached data, disable live listeners, etc.).
 *
 * Returns the classification object instead of only logging, so callers can
 * branch on error type.
 */
export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorClassification {
  const classification = classifyError(error, operationType, path);
  const errInfo = {
    ...classification,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));

  if (classification.isQuotaExhausted) {
    console.warn('[firestore] Quota exhausted; degrade to cached/offline data', path);
  }

  throw new Error(JSON.stringify(classification));
}

/**
 * Check whether a caught error indicates Firestore quota exhaustion.
 * Use this to show a graceful "database temporarily unavailable" message
 * instead of crashing login or the feed.
 */
export function isFirestoreQuotaError(error: unknown): boolean {
  try {
    const parsed = error instanceof Error ? JSON.parse(error.message) : null;
    return Boolean(parsed?.isQuotaExhausted);
  } catch {
    return false;
  }
}

/**
 * Check whether a caught error is an authentication failure (not a DB read failure).
 * Use this to route the user to sign-in rather than showing a database error.
 */
export function isAuthError(error: unknown): boolean {
  try {
    const parsed = error instanceof Error ? JSON.parse(error.message) : null;
    return Boolean(parsed?.isAuthError);
  } catch {
    return false;
  }
}

export function isFirestoreError(error: unknown): boolean {
  try {
    const parsed = error instanceof Error ? JSON.parse(error.message) : null;
    return Boolean(parsed?.isFirestoreError);
  } catch {
    return false;
  }
}
