import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  uidFromAuthHeader: vi.fn(),
  firebaseApp: vi.fn(),
  firestoreAdmin: vi.fn(),
  getUser: vi.fn(),
  docGet: vi.fn(),
  docSet: vi.fn(),
  docDelete: vi.fn(),
}));

vi.mock('../api/_lib/firebaseApp.js', () => ({
  uidFromAuthHeader: mocks.uidFromAuthHeader,
  firebaseApp: mocks.firebaseApp,
  firestoreAdmin: mocks.firestoreAdmin,
}));

import { handleGithubSync, summarizeRepos } from '../api/_lib/github.js';

const okJson = (data: unknown) =>
  ({ ok: true, status: 200, headers: { get: () => null }, json: async () => data }) as unknown as Response;

describe('GitHub profile stats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.uidFromAuthHeader.mockResolvedValue('user-1');
    mocks.firebaseApp.mockReturnValue({ auth: () => ({ getUser: mocks.getUser }) });
    mocks.firestoreAdmin.mockReturnValue({
      collection: () => ({ doc: () => ({ get: mocks.docGet, set: mocks.docSet, delete: mocks.docDelete }) }),
    });
    mocks.docGet.mockResolvedValue({ exists: false, data: () => undefined });
    mocks.docSet.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sums stars and ranks languages from repositories', () => {
    const result = summarizeRepos([
      { stargazers_count: 10, language: 'TypeScript' },
      { stargazers_count: 5, language: 'Rust' },
      { stargazers_count: 1, language: 'TypeScript', fork: true } as any,
      { stargazers_count: 0, language: null },
      { stargazers_count: 3, language: 'Go' },
    ]);
    expect(result.totalStars).toBe(19);
    expect(result.topLanguages).toEqual([
      { name: 'TypeScript', count: 2 },
      { name: 'Go', count: 1 },
      { name: 'Rust', count: 1 },
    ]);
  });

  it('requires an authenticated member', async () => {
    mocks.uidFromAuthHeader.mockResolvedValue(null);
    const result = await handleGithubSync({ accessToken: 'gh-token' }, undefined);
    expect(result.status).toBe(401);
    expect(mocks.docSet).not.toHaveBeenCalled();
  });

  it('rejects a GitHub token for a different GitHub account than the one linked', async () => {
    mocks.getUser.mockResolvedValue({ providerData: [{ providerId: 'github.com', uid: '99' }] });
    vi.mocked(fetch).mockResolvedValueOnce(okJson({ id: 42, login: 'ada', public_repos: 1 }) as any);

    const result = await handleGithubSync({ accessToken: 'gh-token' }, 'Bearer firebase-token');
    expect(result.status).toBe(403);
    expect(mocks.docSet).not.toHaveBeenCalled();
  });

  it('stores public stars, repo count and top languages after a matching sync', async () => {
    mocks.getUser.mockResolvedValue({ providerData: [{ providerId: 'github.com', uid: '42' }] });
    vi.mocked(fetch)
      .mockResolvedValueOnce(okJson({ id: 42, login: 'ada', avatar_url: 'https://avatars/ada', public_repos: 3 }))
      .mockResolvedValueOnce(okJson([
        { stargazers_count: 10, language: 'TypeScript' },
        { stargazers_count: 5, language: 'Rust' },
        { stargazers_count: 0, language: 'TypeScript' },
      ]));

    const result = await handleGithubSync({ accessToken: 'gh-token', visible: false }, 'Bearer firebase-token');

    expect(result.status).toBe(200);
    expect(mocks.docSet).toHaveBeenCalledWith(
      expect.objectContaining({
        login: 'ada',
        githubId: 42,
        htmlUrl: 'https://github.com/ada',
        publicRepos: 3,
        totalStars: 15,
        visible: false,
        topLanguages: [
          { name: 'TypeScript', count: 2 },
          { name: 'Rust', count: 1 },
        ],
      }),
      { merge: true },
    );
    // Only the GitHub API is called; the access token is never persisted.
    expect(mocks.docSet.mock.calls[0][0]).not.toHaveProperty('accessToken');
  });
});
