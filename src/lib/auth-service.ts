import { 
  signInWithPopup, 
  linkWithPopup,
  reauthenticateWithPopup,
  unlink,
  fetchSignInMethodsForEmail, 
  linkWithCredential,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  EmailAuthProvider,
  AuthProvider,
  AuthCredential,
  GoogleAuthProvider,
  GithubAuthProvider,
} from 'firebase/auth';
import { doc, updateDoc } from 'firebase/firestore';
import { auth, db, googleProvider, githubProvider } from '../firebase';
import { sendVerificationEmailIfNeeded } from '../features/auth/verification';
import { usersRepository } from '../services/db/usersRepository';
import {
  disconnectGithubProfile,
  syncGithubProfile,
  type GithubProfile,
} from '../features/profile/github';
import { reportSignInContext, requestWelcomeEmail, sendSecurityAlert } from './emailClient';

const DEVICE_ID_KEY = 'kith_device_id';
const KNOWN_DEVICES_KEY = 'kith_known_devices_v1';

function browserDeviceId(): string | null {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

/** Records this browser for the account and reports whether it had not been seen before. */
function isNewBrowserForAccount(uid: string): boolean {
  const deviceId = browserDeviceId();
  if (!deviceId) return false;
  try {
    const raw = localStorage.getItem(KNOWN_DEVICES_KEY);
    const map = raw && typeof raw === 'object' ? JSON.parse(raw) : {};
    const known: unknown = map && typeof map === 'object' ? map[uid] : null;
    const list = Array.isArray(known) ? known.map(String) : [];
    if (list.includes(deviceId)) return false;
    map[uid] = [...list, deviceId].slice(-20);
    localStorage.setItem(KNOWN_DEVICES_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

function isFreshAccount(user: { metadata?: { creationTime?: string; lastSignInTime?: string } }): boolean {
  const created = Date.parse(user?.metadata?.creationTime || '');
  const last = Date.parse(user?.metadata?.lastSignInTime || '');
  if (!Number.isFinite(created) || !Number.isFinite(last)) return false;
  return Math.abs(last - created) < 60_000;
}

/** Fires a one-time new-device security alert when an existing member signs in from a new browser. */
function alertOnNewDevice(user: { uid: string; metadata?: { creationTime?: string; lastSignInTime?: string } }): void {
  try {
    const seenBefore = !isNewBrowserForAccount(user.uid);
    if (seenBefore || isFreshAccount(user)) return;
    void sendSecurityAlert('sign_in_new_device');
  } catch {
    /* email must never block sign-in */
  }
}

export interface AuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  username?: string;
  interests?: string[];
  onboardingCompleted: boolean;
  xp: number;
  providers: string[];
  createdAt: any;
}

export class AuthService {
  static async handleAuthError(error: any, pendingCredential?: AuthCredential) {
    if (error.code === 'auth/account-exists-with-different-credential') {
      const email = error.customData?.email || error.email;
      const providers = await fetchSignInMethodsForEmail(auth, email);
      
      return {
        type: 'LINK_REQUIRED',
        email,
        providers,
        pendingCredential: error.credential
      };
    }
    throw error;
  }

  static async socialLogin(provider: AuthProvider) {
    try {
      const result = await signInWithPopup(auth, provider);
      await this.syncUser(result.user);
      sendVerificationEmailIfNeeded();
      // Idempotent on the server: only the first sign-in for a member sends the welcome email.
      void requestWelcomeEmail();
      void reportSignInContext();
      alertOnNewDevice(result.user);
      // GitHub sign-in carries a fresh OAuth token; use it once to refresh the profile stats.
      if (provider.providerId === 'github.com') {
        const accessToken = GithubAuthProvider.credentialFromResult(result)?.accessToken;
        if (accessToken) {
          try {
            await syncGithubProfile(accessToken);
          } catch (syncError) {
            console.warn('GitHub stats sync skipped:', syncError);
          }
        }
      }
      return { type: 'SUCCESS', user: result.user };
    } catch (error: any) {
      return await this.handleAuthError(error);
    }
  }

  static async loginWithGoogle() {
    return this.socialLogin(googleProvider);
  }

  static async loginWithGithub() {
    return this.socialLogin(githubProvider);
  }

  static async signupWithEmail(email: string, pass: string, name: string) {
    const result = await createUserWithEmailAndPassword(auth, email, pass);
    await updateProfile(result.user, { displayName: name });
    await this.syncUser(result.user);
    // Email/password accounts confirm a Notix 6-digit code or signed link.
    sendVerificationEmailIfNeeded();
    void requestWelcomeEmail();
    void reportSignInContext();
    return result.user;
  }

  static async loginWithEmail(email: string, pass: string) {
    const result = await signInWithEmailAndPassword(auth, email, pass);
    await this.syncUser(result.user);
    sendVerificationEmailIfNeeded();
    void reportSignInContext();
    alertOnNewDevice(result.user);
    return result.user;
  }

  static async linkAccounts(email: string, existingProviderId: string, pendingCredential: AuthCredential) {
    let provider: AuthProvider;
    if (existingProviderId.includes('google')) provider = googleProvider;
    else if (existingProviderId.includes('github')) provider = githubProvider;
    else if (existingProviderId.includes('password')) {
      throw new Error('Please sign in with your email/password first to link this account.');
    } else {
      throw new Error(`Unsupported provider: ${existingProviderId}`);
    }

    const result = await signInWithPopup(auth, provider);
    const user = result.user;
    
    await linkWithCredential(user, pendingCredential);
    await this.syncUser(user);

    // A pending GitHub credential already carries the OAuth token; sync stats right away.
    const pendingGithubToken = (pendingCredential as { accessToken?: string | null }).accessToken;
    if (pendingGithubToken) {
      try {
        await syncGithubProfile(pendingGithubToken);
      } catch (syncError) {
        console.warn('GitHub stats sync skipped:', syncError);
      }
    }
    return user;
  }

  /**
   * Links the signed-in member's GitHub account and stores their public stats.
   * `visible` seeds the stats document's visibility to match the profile showcase setting.
   */
  static async connectGithub(visible = true): Promise<GithubProfile> {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in required');
    const result = await linkWithPopup(user, githubProvider);
    const accessToken = GithubAuthProvider.credentialFromResult(result)?.accessToken;
    if (!accessToken) throw new Error('GitHub did not return an access token. Try again.');

    try {
      return await syncGithubProfile(accessToken, visible);
    } finally {
      // Linking succeeded even if the stats fetch failed; keep the stored provider list current.
      await this.syncUser(auth.currentUser ?? result.user).catch((syncError) => {
        console.warn('Provider list sync skipped:', syncError);
      });
    }
  }

  /**
   * Re-runs the GitHub popup for an account that already has GitHub linked. Used to fill in stats
   * for accounts that signed in with GitHub before stats existed (or whose first sync failed).
   */
  static async syncGithubWithReauth(visible?: boolean): Promise<GithubProfile> {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in required');
    if (!user.providerData.some((entry) => entry.providerId === 'github.com')) {
      throw new Error('Connect GitHub to your account first.');
    }
    const result = await reauthenticateWithPopup(user, githubProvider);
    const accessToken = GithubAuthProvider.credentialFromResult(result)?.accessToken;
    if (!accessToken) throw new Error('GitHub did not return an access token. Try again.');
    return syncGithubProfile(accessToken, visible);
  }

  /**
   * Unlinks GitHub when another sign-in method remains and removes the stats document.
   * GitHub-only accounts cannot unlink (they would be locked out) and should hide the card instead.
   */
  static async disconnectGithub(): Promise<void> {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in required');

    const providers = user.providerData.map((entry) => entry.providerId);
    if (!providers.includes('github.com')) {
      await disconnectGithubProfile().catch(() => undefined);
      return;
    }
    if (providers.filter((id) => id !== 'github.com').length === 0) {
      throw new Error('GitHub is your only sign-in method. Hide it from your profile instead.');
    }

    // Remove the stats first so a failed unlink can never leave a visible stats document behind
    // for an account that no longer lists GitHub.
    await disconnectGithubProfile();
    await unlink(user, 'github.com');
    await this.syncUser(auth.currentUser ?? user).catch((syncError) => {
      console.warn('Provider list sync skipped:', syncError);
    });
  }

  /**
   * Adds an email + password sign-in to an account created without an email (e.g. a GitHub
   * account that shares no email). The new email is verified automatically.
   */
  static async addEmailToAccount(email: string, password: string) {
    const user = auth.currentUser;
    if (!user) throw new Error('Sign in required');

    const linked = await linkWithCredential(user, EmailAuthProvider.credential(email, password));
    await linked.user.getIdToken(true);

    // The stored email may be null, which the user-document rules do not allow the client to
    // replace, so only the provider list is updated here.
    await updateDoc(doc(db, 'users', user.uid), {
      providers: linked.user.providerData.map((entry) => entry.providerId),
      updatedAt: new Date().toISOString(),
    });
    sendVerificationEmailIfNeeded();
    void sendSecurityAlert('email_added');
    return linked.user;
  }

  /** Sync user profile to database (dual-write: Firestore + Supabase) */
  static async syncUser(user: any) {
    await usersRepository.syncUser({
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      photoURL: user.photoURL,
      providerData: user.providerData,
    });
  }
}
