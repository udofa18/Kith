/**
 * GitHub profile stats for Kith profiles.
 *
 * A member connects GitHub through Firebase Auth (GitHub OAuth). The browser hands us the fresh
 * GitHub access token once; we use it to confirm which GitHub account was linked and to read the
 * public profile, then discard it. No GitHub token is stored.
 *
 * Stats live in `githubProfiles/{uid}` (server-written). Firestore rules only expose that document
 * to other members while its `visible` flag is true, which mirrors
 * `settings.profile.showShowcase.github` on the user document.
 */
import type { Request } from 'express';
import { firebaseApp, firestoreAdmin, uidFromAuthHeader } from './firebaseApp.js';

export interface GithubResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string): GithubResult => ({ status, body: { error } });

const GITHUB_API = 'https://api.github.com';
/** 5 pages x 100 repos keeps the sync well inside serverless time limits. */
const MAX_REPO_PAGES = 5;
const REPOS_PER_PAGE = 100;
export const GITHUB_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;

interface GithubUser {
  id?: number | string;
  login?: string;
  avatar_url?: string;
  public_repos?: number;
}

export interface GithubRepo {
  stargazers_count?: number;
  language?: string | null;
}

export function summarizeRepos(repos: GithubRepo[]): {
  totalStars: number;
  topLanguages: Array<{ name: string; count: number }>;
} {
  let totalStars = 0;
  const languages = new Map<string, number>();
  for (const repo of repos) {
    const stars = Number(repo.stargazers_count);
    if (Number.isFinite(stars) && stars > 0) totalStars += stars;
    const language = typeof repo.language === 'string' ? repo.language.trim() : '';
    if (language) languages.set(language, (languages.get(language) ?? 0) + 1);
  }
  const topLanguages = [...languages.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));
  return { totalStars, topLanguages };
}

interface FetchResult<T> {
  ok: boolean;
  data?: T;
  status?: number;
  message?: string;
}

async function githubFetch<T>(path: string, accessToken?: string): Promise<FetchResult<T>> {
  let response: Response;
  try {
    response = await fetch(`${GITHUB_API}${path}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Kith',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
    });
  } catch {
    return { ok: false, status: 502, message: 'Could not reach GitHub. Try again shortly.' };
  }

  if (response.ok) {
    const data = (await response.json().catch(() => undefined)) as T | undefined;
    return data === undefined ? { ok: false, status: 502, message: 'GitHub did not respond as expected. Try again shortly.' } : { ok: true, data };
  }

  const remaining = response.headers.get('x-ratelimit-remaining');
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    if (remaining === '0' || response.status === 429) {
      return { ok: false, status: 503, message: 'GitHub is rate-limiting requests right now. Try again shortly.' };
    }
  }
  if (response.status === 401) {
    return { ok: false, status: 401, message: 'GitHub sign-in expired. Reconnect GitHub and try again.' };
  }
  if (response.status === 404) {
    return { ok: false, status: 404, message: 'That GitHub account could not be found.' };
  }
  return { ok: false, status: 502, message: 'GitHub did not respond as expected. Try again shortly.' };
}

interface ReposResult {
  ok: boolean;
  repos: GithubRepo[];
  truncated: boolean;
  failure?: GithubResult;
}

/** Public, owned repositories. The first page failing is fatal; later pages fall back to what we have. */
async function loadPublicRepos(login: string): Promise<ReposResult> {
  const repos: GithubRepo[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page += 1) {
    const result = await githubFetch<GithubRepo[]>(
      `/users/${encodeURIComponent(login)}/repos?type=owner&per_page=${REPOS_PER_PAGE}&page=${page}`,
    );
    if (!result.ok) {
      if (page === 1) {
        return { ok: false, repos: [], truncated: false, failure: fail(result.status ?? 502, result.message ?? 'Could not read GitHub repositories.') };
      }
      return { ok: true, repos, truncated: true };
    }
    const batch = Array.isArray(result.data) ? result.data : [];
    repos.push(...batch);
    if (batch.length < REPOS_PER_PAGE) return { ok: true, repos, truncated: false };
  }
  return { ok: true, repos, truncated: true };
}

async function linkedGithubProviderUid(uid: string): Promise<string | null> {
  const user = await firebaseApp().auth().getUser(uid);
  const provider = user.providerData.find((entry) => entry.providerId === 'github.com');
  return provider?.uid ?? null;
}

function profileRef(uid: string) {
  return firestoreAdmin().collection('githubProfiles').doc(uid);
}

function buildProfile(input: {
  profile: GithubUser;
  login: string;
  repos: GithubRepo[];
  truncated: boolean;
  existing?: Record<string, unknown>;
  visible?: boolean;
}) {
  const { profile, login, repos, truncated, existing } = input;
  const { totalStars, topLanguages } = summarizeRepos(repos);
  const now = new Date().toISOString();
  const publicRepos = Number.isFinite(Number(profile.public_repos))
    ? Math.max(0, Number(profile.public_repos))
    : repos.length;
  return {
    login,
    githubId: Number(profile.id),
    avatarUrl: typeof profile.avatar_url === 'string' ? profile.avatar_url : '',
    htmlUrl: `https://github.com/${login}`,
    publicRepos,
    totalStars,
    topLanguages,
    truncated,
    visible: typeof input.visible === 'boolean' ? input.visible : existing?.visible !== false,
    connectedAt: typeof existing?.connectedAt === 'string' ? existing.connectedAt : now,
    syncedAt: now,
  };
}

/**
 * Links stats after GitHub OAuth. Requires the caller's Firebase account to already have GitHub
 * as a provider and the token to belong to that same GitHub account.
 */
export async function handleGithubSync(body: Record<string, unknown> | undefined, authorization?: string): Promise<GithubResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken.trim() : '';
  if (!accessToken) return fail(400, 'GitHub access token is required');

  let providerUid: string | null;
  try {
    providerUid = await linkedGithubProviderUid(uid);
  } catch (error) {
    console.error('GitHub sync: could not read Firebase account', error);
    return fail(500, 'Could not load your account. Try again.');
  }
  if (!providerUid) return fail(409, 'Connect GitHub to your account before syncing stats.');

  const userResult = await githubFetch<GithubUser>('/user', accessToken);
  if (!userResult.ok || !userResult.data) return fail(userResult.status ?? 502, userResult.message ?? 'Could not read your GitHub profile.');
  const gh = userResult.data;
  if (String(gh.id) !== String(providerUid)) {
    return fail(403, 'That GitHub account does not match the one connected to Kith.');
  }
  const login = typeof gh.login === 'string' ? gh.login.trim() : '';
  if (!login) return fail(502, 'GitHub did not return a username.');

  const reposResult = await loadPublicRepos(login);
  if (!reposResult.ok) return reposResult.failure ?? fail(502, 'Could not read GitHub repositories.');

  const ref = profileRef(uid);
  const existingSnap = await ref.get();
  const existing = existingSnap.exists ? (existingSnap.data() as Record<string, unknown>) : undefined;
  const profile = buildProfile({
    profile: gh,
    login,
    repos: reposResult.repos,
    truncated: reposResult.truncated,
    existing,
    visible: typeof body?.visible === 'boolean' ? body.visible : undefined,
  });

  await ref.set(profile, { merge: true });
  return { status: 200, body: { profile } };
}

/** Re-reads public stats using the stored GitHub login. Throttled per member. */
export async function handleGithubRefresh(body: Record<string, unknown> | undefined, authorization?: string): Promise<GithubResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  const ref = profileRef(uid);
  const snap = await ref.get();
  if (!snap.exists) return fail(404, 'GitHub is not connected.');
  const current = snap.data() as Record<string, unknown>;

  try {
    if (!(await linkedGithubProviderUid(uid))) return fail(409, 'GitHub is not connected to your account.');
  } catch (error) {
    console.error('GitHub refresh: could not read Firebase account', error);
    return fail(500, 'Could not load your account. Try again.');
  }

  const syncedAt = typeof current.syncedAt === 'string' ? Date.parse(current.syncedAt) : 0;
  if (syncedAt && Date.now() - syncedAt < GITHUB_REFRESH_COOLDOWN_MS) {
    return { status: 200, body: { profile: current, throttled: true } };
  }

  const login = typeof current.login === 'string' ? current.login.trim() : '';
  if (!login) return fail(409, 'Reconnect GitHub to refresh your stats.');

  const userResult = await githubFetch<GithubUser>(`/users/${encodeURIComponent(login)}`);
  if (!userResult.ok || !userResult.data) return fail(userResult.status ?? 502, userResult.message ?? 'Could not read that GitHub profile.');
  const reposResult = await loadPublicRepos(login);
  if (!reposResult.ok) return reposResult.failure ?? fail(502, 'Could not read GitHub repositories.');

  const profile = buildProfile({
    profile: userResult.data,
    login,
    repos: reposResult.repos,
    truncated: reposResult.truncated,
    existing: current,
  });
  await ref.set(profile, { merge: true });
  return { status: 200, body: { profile } };
}

/** Removes the stats document. Unlinking the provider itself happens in Firebase Auth on the client. */
export async function handleGithubDisconnect(_body: Record<string, unknown> | undefined, authorization?: string): Promise<GithubResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  await profileRef(uid).delete();
  return { status: 200, body: { disconnected: true } };
}

/** Express adapters used by apiApp.ts. */
export function registerGithubRoutes(app: {
  post: (path: string, handler: (req: Request, res: import('express').Response) => void | Promise<void>) => unknown;
}) {
  app.post('/api/github/sync', async (req, res) => {
    const { status, body } = await handleGithubSync(req.body ?? {}, req.headers.authorization);
    res.status(status).json(body);
  });
  app.post('/api/github/refresh', async (req, res) => {
    const { status, body } = await handleGithubRefresh(req.body ?? {}, req.headers.authorization);
    res.status(status).json(body);
  });
  app.post('/api/github/disconnect', async (req, res) => {
    const { status, body } = await handleGithubDisconnect(req.body ?? {}, req.headers.authorization);
    res.status(status).json(body);
  });
}
