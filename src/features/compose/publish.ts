/**
 * The background half of publishing a post.
 *
 * `PostEditor` hands over a complete draft when Post is pressed; this module uploads
 * the media (two files at a time), writes the post once, and then runs the quieter
 * follow-up work (media attachment, notifications, hashtag counters, XP, streaks)
 * without blocking the “Posted” state.
 */
import { collection, doc, getDoc, getDocs, increment, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { toast } from 'react-hot-toast';
import { auth, db, handleFirestoreError, OperationType } from '../../firebase';
import { isEmailVerified } from '../auth/verification';
import { getDownloadURL, ref, uploadBytesResumable } from '../../lib/storage';
import {
  attachFeedMediaToPost,
  readVideoDimensions,
  uploadFeedImage,
} from '../../lib/media/client';
import { createNotification } from '../../lib/notifications';
import { resolvePostNotificationRecipients } from '../../lib/postNotifications';
import { updateDailyStats } from '../../lib/stats';
import { advanceStreak, recordShipLog, type Streak } from '../shiplog/streak';
import { awardXP } from '../../lib/xp';
import { buildSearchTokens, extractHashtags, mergeTags, normalizeTag } from '../search/tokens';
import type { DraftMedia, MediaProgress, PostDraft, UploadedDraftMedia } from './types';

export interface PublishProgress {
  /** Per-file status, keyed by `DraftMedia.id`. */
  media: (mediaId: string, patch: Partial<MediaProgress>) => void;
  /** Coarse stage text shown while the upload phase runs. */
  stage: (label: string) => void;
}

export interface PublisherProfile {
  streak?: Streak | null;
}

/** Turn Firebase/storage errors into something worth showing the user. */
export function postErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const trimmed = message.trim();
  if (!trimmed) return 'Couldn’t publish your post. Check your connection and try again.';
  // `handleFirestoreError` serialises a diagnostic object; don't show that to users.
  if (trimmed.startsWith('{"error"')) {
    if (/permission|insufficient/i.test(trimmed)) {
      return 'You don’t have permission to publish this post. Verify your email (and sign in again if needed), then retry.';
    }
    return 'Couldn’t publish your post. Check your connection and try again.';
  }
  if (/network|offline|failed to fetch|unavailable|timeout/i.test(trimmed)) {
    return 'You appear to be offline. Your post is saved and can be retried.';
  }
  return trimmed;
}

/** Run async work for a list with a small concurrency limit, preserving result order. */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let stopped = false;

  const run = async () => {
    while (!stopped) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, run),
  );
  return results;
}

function uploadOne(
  media: DraftMedia,
  userId: string,
  uploads: Record<string, UploadedDraftMedia>,
  progress: PublishProgress,
): Promise<void> {
  if (uploads[media.id]) {
    progress.media(media.id, { status: 'ready', progress: 100 });
    return Promise.resolve();
  }

  if (media.type === 'video') {
    progress.media(media.id, { status: 'uploading', progress: 0 });
    // Read dimensions while the bytes upload so the feed can reserve the video's box.
    const dimensions = readVideoDimensions(media.file).catch(() => null);
    const storageRef = ref(null, `posts/${userId}/${Date.now()}_${crypto.randomUUID().slice(0, 8)}_${media.file.name}`);
    const task = uploadBytesResumable(storageRef, media.file);
    task.on('state_changed', (snapshot) => {
      if (!snapshot.totalBytes) return;
      const percent = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
      progress.media(media.id, { status: 'uploading', progress: percent });
    });

    return task.done
      .then(() => getDownloadURL(storageRef))
      .then(async (url) => {
        const size = await dimensions;
        uploads[media.id] = {
          kind: 'video',
          url,
          ...(size ? { width: size.width, height: size.height } : {}),
        };
        progress.media(media.id, { status: 'ready', progress: 100 });
      })
      .catch((error) => {
        progress.media(media.id, {
          status: 'failed',
          progress: 0,
          error: postErrorMessage(error),
        });
        throw error;
      });
  }

  progress.media(media.id, { status: 'uploading', progress: 0 });
  return uploadFeedImage(media.file, {
    onProgress: (percent) => progress.media(media.id, { status: 'uploading', progress: percent }),
    onStage: (stage) =>
      progress.media(media.id, {
        status: stage,
        progress: stage === 'processing' ? 100 : 0,
      }),
  })
    .then((result) => {
      uploads[media.id] = {
        kind: 'image',
        postMedia: result.postMedia,
        mediaId: result.media?.id ?? result.postMedia.mediaId ?? null,
        processed: result.processed,
      };
      progress.media(media.id, {
        status: 'ready',
        progress: 100,
        error: result.postMedia.error || undefined,
      });
      if (!result.processed) {
        toast.error('Photo added, but optimization failed. You can retry it from the post.');
      }
    })
    .catch((error) => {
      progress.media(media.id, {
        status: 'failed',
        progress: 0,
        error: postErrorMessage(error),
      });
      throw error;
    });
}

/** Build and write the post, then kick off the follow-up work. */
export async function publishPost(
  draft: PostDraft,
  profile: PublisherProfile | null | undefined,
  progress: PublishProgress,
): Promise<{ postId: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in to post');

  const userId = user.uid;
  const uploads = draft.uploads ?? (draft.uploads = {});

  if (draft.media.length > 0) {
    progress.stage(
      draft.media.length > 1
        ? `Uploading ${draft.media.length} attachments…`
        : 'Uploading attachment…',
    );
    await mapWithLimit(draft.media, 2, (media) => uploadOne(media, userId, uploads, progress));
  }

  progress.stage('Publishing…');

  const userDoc = await getDoc(doc(db, 'users', userId));
  const userData = userDoc.exists() ? userDoc.data() : null;
  const userXp = userData?.xp || 0;
  const username = userData?.username || user.email?.split('@')[0] || 'user';
  const displayName = userData?.displayName || user.displayName || 'Anonymous';
  const photoURL = user.photoURL || userData?.profileImage || '';

  const uploadedMedia = draft.media
    .map((media) => uploads[media.id])
    .filter((upload): upload is UploadedDraftMedia => !!upload)
    .map((upload) =>
      upload.kind === 'video'
        ? {
            type: 'video' as const,
            url: upload.url,
            ...(upload.width && upload.height
              ? {
                  width: upload.width,
                  height: upload.height,
                  aspectRatio: upload.width / upload.height,
                }
              : {}),
          }
        : upload.postMedia,
    );

  const allTags = mergeTags(draft.hashtags, extractHashtags(draft.plainContent));
  const typedHandles = new Set(
    (draft.plainContent.match(/(^|[\s(])@([\w.-]+)/g) || []).map((handle) =>
      handle.replace(/^[\s(]*@/, '').toLowerCase(),
    ),
  );
  const mentionedUsers = draft.taggedUsers.filter(
    (person) => person.username && typedHandles.has(person.username.toLowerCase()),
  );

  const postData: Record<string, unknown> = {
    authorUid: userId,
    authorName: displayName,
    authorUsername: username,
    authorPhoto: photoURL,
    authorXp: userXp,
    content: draft.content,
    codeSnippet: draft.code,
    language: draft.language,
    hashtags: allTags,
    searchTokens: buildSearchTokens([
      draft.plainContent,
      draft.project,
      displayName,
      username,
      ...allTags.map((tag) => `#${normalizeTag(tag)}`),
    ]),
    media: uploadedMedia,
    likesCount: 0,
    commentsCount: 0,
    repostsCount: 0,
    xpValue: 10,
    communityId: draft.communityId || null,
    channelId: draft.channelId || null,
    visibility: draft.communityId ? 'community' : draft.visibility,
    createdAt: serverTimestamp(),
    type: draft.quotedPostId ? 'quote' : draft.poll ? 'poll' : 'post',
    originalPostId: draft.quotedPostId || null,
  };

  if (draft.kind !== 'post') postData.kind = draft.kind;
  if (draft.kind === 'shiplog') {
    postData.shipDay = advanceStreak(profile?.streak).current;
    if (draft.project.trim()) postData.project = draft.project.trim().slice(0, 80);
  }

  if (draft.poll) {
    postData.poll = {
      question: draft.poll.question,
      options: draft.poll.options.map((text) => ({ text, votes: 0 })),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      voters: [],
    };
  }

  // A retry reuses the same document id. If a previous attempt committed but the
  // response was lost, this read prevents a duplicate post.
  const postRef = doc(db, 'posts', draft.postId);
  const existing = await getDoc(postRef);
  const created = !existing.exists();

  if (created) {
    if (!isEmailVerified()) {
      throw new Error('Verify your email before publishing a post. Open the link we sent to your inbox, then try again.');
    }

    // The rules check the `email_verified` claim on the ID token. If the member verified after
    // signing in, force a token refresh so the write carries the updated claim.
    try {
      const token = await user.getIdTokenResult();
      if (token.claims.email_verified !== true && isEmailVerified()) {
        await user.getIdToken(true);
      }
    } catch {
      // Best effort: the rules remain the source of truth, and provider accounts are trusted there.
    }

    const write = () => setDoc(postRef, postData);
    try {
      await write();
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      // A stale token can be rejected once; refresh and retry once before reporting failure.
      let retried = false;
      if (code === 'permission-denied') {
        try {
          await user.getIdToken(true);
          if (isEmailVerified()) {
            await write();
            retried = true;
          }
        } catch {
          // Fall through to the original error handling below.
        }
      }
      if (!retried) handleFirestoreError(error, OperationType.CREATE, 'posts');
    }
  }

  const processedMediaIds = draft.media
    .map((media) => uploads[media.id])
    .filter((upload): upload is Extract<UploadedDraftMedia, { kind: 'image' }> => upload?.kind === 'image')
    .map((upload) => upload.mediaId)
    .filter((id): id is string => !!id);

  if (processedMediaIds.length > 0) {
    attachFeedMediaToPost(draft.postId, processedMediaIds).catch((error) => {
      console.warn('[media] could not attach media rows to post:', error);
    });
  }

  if (created) {
    void runPostSideEffects({
      draft,
      postId: draft.postId,
      userId,
      displayName,
      username,
      photoURL,
      allTags,
      mentionedUsers,
      quotedPost: draft.quotedPost,
      streak: profile?.streak,
    });
  }

  return { postId: draft.postId };
}

interface SideEffectContext {
  draft: PostDraft;
  postId: string;
  userId: string;
  displayName: string;
  username: string;
  photoURL: string;
  allTags: string[];
  mentionedUsers: PostDraft['taggedUsers'];
  quotedPost: PostDraft['quotedPost'];
  streak: Streak | null | undefined;
}

/**
 * Everything after the post exists. These writes are deliberately best effort: the
 * post is already live, so a failed notification or counter must not mark it failed.
 */
async function runPostSideEffects(context: SideEffectContext): Promise<void> {
  const {
    draft,
    postId,
    userId,
    displayName,
    username,
    photoURL,
    allTags,
    mentionedUsers,
    quotedPost,
    streak,
  } = context;

  // Followers are notified by default; explicit subscribers who are not
  // followers are too. Anyone who muted the author (a subscriber doc flagged
  // muted) is skipped.
  try {
    const [followersSnap, subscribersSnap] = await Promise.all([
      getDocs(collection(db, 'users', userId, 'followers')),
      getDocs(collection(db, 'users', userId, 'subscribers')),
    ]);
    const recipientIds = resolvePostNotificationRecipients({
      authorId: userId,
      followerIds: followersSnap.docs.map((doc) => doc.id),
      subscribers: subscribersSnap.docs.map((doc) => ({
        id: doc.id,
        muted: doc.data()?.muted === true,
      })),
    });
    await Promise.allSettled(
      recipientIds.map((recipientId) =>
        createNotification({
          recipientId,
          senderId: userId,
          senderName: displayName,
          senderPhoto: photoURL,
          type: draft.quotedPostId ? 'quote' : 'new_post',
          content: draft.quotedPostId ? 'quoted a post' : 'shared a new post',
          relatedId: postId,
        }),
      ),
    );
  } catch (error) {
    console.warn('[post] follower notifications failed:', error);
  }

  // The author of a quoted post is told about it.
  if (draft.quotedPostId && quotedPost?.authorUid && quotedPost.authorUid !== userId) {
    createNotification({
      recipientId: quotedPost.authorUid,
      senderId: userId,
      senderName: displayName,
      senderPhoto: photoURL,
      type: 'quote',
      content: 'quoted your post',
      relatedId: postId,
    }).catch((error) => console.warn('[post] quote notification failed:', error));
  }

  // People tagged in the final text.
  await Promise.allSettled(
    mentionedUsers.map((person) =>
      createNotification({
        recipientId: person.id,
        senderId: userId,
        senderName: displayName,
        senderUsername: username,
        senderPhoto: photoURL,
        type: 'mention',
        content: 'mentioned you in a post',
        relatedId: postId,
        communityId: draft.communityId,
      }),
    ),
  );

  // Trending hashtag counters.
  if (allTags.length > 0) {
    try {
      const batch = writeBatch(db);
      allTags.forEach((tag) => {
        const tagId = tag.toLowerCase().replace('#', '').trim();
        if (!tagId) return;
        const tagRef = doc(db, 'hashtags', tagId);
        batch.set(
          tagRef,
          {
            name: tag.toLowerCase(),
            count: increment(1),
            lastUsed: serverTimestamp(),
          },
          { merge: true },
        );
      });
      await batch.commit();
    } catch (error) {
      console.warn('[post] hashtag counters failed:', error);
    }
  }

  // Community counters and member notifications.
  if (draft.communityId && draft.channelId) {
    try {
      const batch = writeBatch(db);
      const communityRef = doc(db, 'communities', draft.communityId);
      const channelRef = doc(db, 'communities', draft.communityId, 'channels', draft.channelId);
      const senderStatsRef = doc(
        db,
        'communities',
        draft.communityId,
        'members',
        userId,
        'channelStats',
        draft.channelId,
      );

      batch.update(communityRef, {
        'stats.messagesCount': increment(1),
        'stats.totalXp': increment(2),
      });
      batch.update(channelRef, { messageCount: increment(1) });
      batch.set(senderStatsRef, { lastReadCount: increment(1) }, { merge: true });
      batch.update(doc(db, 'communities', draft.communityId, 'members', userId), {
        xp: increment(2),
      });

      const membersSnap = await getDocs(
        collection(db, 'communities', draft.communityId, 'members'),
      );
      membersSnap.docs.forEach((memberDoc) => {
        if (memberDoc.id === userId) return;
        const notifRef = doc(collection(db, 'notifications'));
        batch.set(notifRef, {
          recipientId: memberDoc.id,
          senderId: userId,
          senderName: displayName,
          senderPhoto: photoURL,
          type: 'community_post',
          content: 'posted in community feed',
          relatedId: draft.communityId,
          channelId: draft.channelId,
          read: false,
          createdAt: serverTimestamp(),
        });
      });

      await batch.commit();
      updateDailyStats(draft.communityId, 'newPost').catch(console.error);
      updateDailyStats(draft.communityId, 'xpAwarded', 2).catch(console.error);
    } catch (error) {
      console.warn('[post] community counters failed:', error);
    }
  }

  // Universal XP for posting.
  try {
    const postLabel =
      draft.kind === 'shiplog'
        ? 'Published a ship log'
        : draft.communityId
          ? 'Posted in a community'
          : 'Published a post';
    await awardXP(userId, 2, 'post_create', {
      label: postLabel,
      detail: draft.communityId ? undefined : 'Shared with the feed',
      relatedId: postId,
    });
  } catch (error) {
    console.warn('[post] XP update failed:', error);
  }

  // Ship-log streak.
  if (draft.kind === 'shiplog') {
    try {
      const next = await recordShipLog(userId, streak);
      toast.success(
        next.current > 1
          ? `Day ${next.current} streak. Keep it going!`
          : 'Progress shared. Day 1 of your streak!',
      );
    } catch (error) {
      console.warn('[post] streak update failed:', error);
    }
  }
}
