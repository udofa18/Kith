/**
 * Client access to a member's GitHub stats (`githubProfiles/{uid}`).
 *
 * Writes go through `/api/github/*` with the caller's Firebase ID token, except the `visible`
 * privacy flag, which the owner may flip directly (see firestore.rules).
 */
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../../firebase';

export interface GithubLanguage {
  name: string;
  count: number;
}

export interface GithubProfile {
  login: string;
  githubId: number;
  avatarUrl: string;
  htmlUrl: string;
  publicRepos: number;
  totalStars: number;
  topLanguages: GithubLanguage[];
  truncated?: boolean;
  visible?: boolean;
  connectedAt?: string;
  syncedAt?: string;
}

async function postGithub<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in required');
  const token = await user.getIdToken();
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : 'GitHub request failed. Try again.');
  }
  return payload as T;
}

/** Reads the stats doc. Resolves to null when GitHub is not connected (or hidden from the viewer). */
export async function fetchGithubProfile(uid: string): Promise<GithubProfile | null> {
  const snap = await getDoc(doc(db, 'githubProfiles', uid));
  return snap.exists() ? (snap.data() as GithubProfile) : null;
}

/** Saves stats after a GitHub OAuth handshake. `visible` is only sent when connecting on purpose. */
export async function syncGithubProfile(accessToken: string, visible?: boolean): Promise<GithubProfile> {
  const body: Record<string, unknown> = { accessToken };
  if (typeof visible === 'boolean') body.visible = visible;
  const result = await postGithub<{ profile: GithubProfile }>('/api/github/sync', body);
  return result.profile;
}

export async function refreshGithubProfile(): Promise<{ profile: GithubProfile; throttled?: boolean }> {
  return postGithub<{ profile: GithubProfile; throttled?: boolean }>('/api/github/refresh');
}

export async function disconnectGithubProfile(): Promise<void> {
  await postGithub<{ disconnected: boolean }>('/api/github/disconnect');
}

/** Mirrors the profile showcase switch into the read-gating `visible` flag on the stats doc. */
export async function setGithubProfileVisibility(uid: string, visible: boolean): Promise<void> {
  await updateDoc(doc(db, 'githubProfiles', uid), { visible });
}
