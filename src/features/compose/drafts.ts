/**
 * Draft recovery for posts that were queued but never finished.
 *
 * Only the text, poll, tags and targeting are stored — browsers cannot persist File
 * objects in localStorage. If the page reloads mid-upload the text is recovered and
 * the user is asked to re-attach the photos.
 */
import type { PostDraft, StoredDraft } from './types';

const KEY_PREFIX = 'kith:post-queue:v1:';
const MAX_DRAFTS = 5;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function key(uid: string) {
  return `${KEY_PREFIX}${uid}`;
}

function isStoredDraft(value: unknown): value is StoredDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<StoredDraft>;
  return typeof draft.postId === 'string' && typeof draft.content === 'string';
}

export function toStoredDraft(draft: PostDraft): StoredDraft {
  return {
    postId: draft.postId,
    content: draft.content,
    plainContent: draft.plainContent,
    code: draft.code,
    language: draft.language,
    hashtags: draft.hashtags,
    project: draft.project,
    kind: draft.kind,
    visibility: draft.visibility,
    poll: draft.poll,
    quotedPostId: draft.quotedPostId,
    communityId: draft.communityId,
    channelId: draft.channelId,
    media: draft.media.map((item) => ({
      name: item.file.name,
      type: item.type,
    })),
    savedAt: Date.now(),
  };
}

export function readDrafts(uid: string): StoredDraft[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(key(uid));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - MAX_AGE_MS;
    return parsed
      .filter(isStoredDraft)
      .filter((draft) => typeof draft.savedAt !== 'number' || draft.savedAt >= cutoff)
      .slice(0, MAX_DRAFTS);
  } catch {
    return [];
  }
}

function writeDrafts(uid: string, drafts: StoredDraft[]) {
  const store = storage();
  if (!store) return;
  try {
    if (drafts.length === 0) store.removeItem(key(uid));
    else store.setItem(key(uid), JSON.stringify(drafts.slice(0, MAX_DRAFTS)));
  } catch {
    // Quota/private mode: recovery is best effort and must never block posting.
  }
}

/** Store or refresh one draft. Keeps the newest few. */
export function saveDraft(uid: string, draft: PostDraft) {
  if (!uid) return;
  const next = toStoredDraft(draft);
  const others = readDrafts(uid).filter((item) => item.postId !== draft.postId);
  writeDrafts(uid, [next, ...others]);
}

export function removeDraft(uid: string, postId: string) {
  if (!uid) return;
  const remaining = readDrafts(uid).filter((item) => item.postId !== postId);
  writeDrafts(uid, remaining);
}

/** Rebuild the parts of a draft that survive a reload. Files are intentionally empty. */
export function draftFromStored(stored: StoredDraft): PostDraft {
  return {
    postId: stored.postId,
    content: stored.content,
    plainContent: stored.plainContent,
    code: stored.code,
    language: stored.language,
    hashtags: stored.hashtags,
    project: stored.project,
    kind: stored.kind,
    visibility: stored.visibility,
    poll: stored.poll,
    media: [],
    quotedPostId: stored.quotedPostId,
    quotedPost: null,
    taggedUsers: [],
    communityId: stored.communityId,
    channelId: stored.channelId,
  };
}
