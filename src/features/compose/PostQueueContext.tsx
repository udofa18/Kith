import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '../../contexts/CurrentUserContext';
import { draftFromStored, readDrafts, removeDraft, saveDraft } from './drafts';
import { postErrorMessage, publishPost } from './publish';
import type { MediaProgress, PostDraft, PostJob } from './types';

interface PostQueueContextValue {
  jobs: PostJob[];
  /** True while a composer's progress strip is on screen; the floating card stays out of the way. */
  stripVisible: boolean;
  /** Strips register by id so closing one dialog never causes a duplicate floating card. */
  setStripVisible: (id: string, visible: boolean) => void;
  enqueue: (draft: PostDraft) => void;
  retry: (jobId: string) => void;
  dismiss: (jobId: string) => void;
  /** Load a failed draft back into the dialog for editing. */
  edit: (jobId: string) => void;
  composeOpen: boolean;
  composeDraft: PostDraft | null;
  openCompose: (draft?: PostDraft | null) => void;
  closeCompose: () => void;
  /** Clear the loaded draft after it has been submitted. */
  clearComposeDraft: () => void;
  /** Explicit discard: also forget the saved recovery copy. */
  discardComposeDraft: () => void;
}

const PostQueueContext = createContext<PostQueueContextValue | null>(null);

function computeProgress(draft: PostDraft, media: Record<string, MediaProgress>): number {
  if (draft.media.length === 0) return 100;
  let total = 0;
  let done = 0;
  for (const item of draft.media) {
    const size = Math.max(1, item.file.size);
    total += size;
    const state = media[item.id];
    const ratio =
      !state ? 0
        : state.status === 'ready' ? 1
        : state.status === 'processing' ? 1
        : state.status === 'failed' ? 0
        : Math.min(1, Math.max(0, state.progress / 100));
    done += size * ratio;
  }
  return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

function computeStage(draft: PostDraft, media: Record<string, MediaProgress>): string {
  if (draft.media.length === 0) return 'Publishing…';
  if (draft.media.some((item) => media[item.id]?.status === 'failed')) return 'Upload failed';
  if (draft.media.some((item) => media[item.id]?.status === 'processing')) return 'Optimizing photos…';

  const ready = draft.media.filter((item) => media[item.id]?.status === 'ready').length;
  const busy = draft.media.some((item) => {
    const status = media[item.id]?.status;
    return status === 'uploading' || status === 'pending' || !status;
  });
  if (busy) return `Uploading ${Math.min(ready + 1, draft.media.length)} of ${draft.media.length}`;
  return 'Publishing…';
}

function revokePreviews(draft: PostDraft) {
  draft.media.forEach((item) => {
    try {
      URL.revokeObjectURL(item.preview);
    } catch {
      // The URL may already have been revoked.
    }
  });
}

export function PostQueueProvider({ children }: { children: ReactNode }) {
  const user = useCurrentUser();
  const queryClient = useQueryClient();
  const uid: string | undefined = user?.uid;

  const [jobs, setJobs] = useState<PostJob[]>([]);
  const [stripVisible, setStripVisibleState] = useState(false);
  const visibleStrips = useRef(new Set<string>());
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDraft, setComposeDraft] = useState<PostDraft | null>(null);

  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const userRef = useRef(user);
  userRef.current = user;
  const composeDraftRef = useRef(composeDraft);
  composeDraftRef.current = composeDraft;

  const setStripVisible = useCallback((id: string, visible: boolean) => {
    if (visible) visibleStrips.current.add(id);
    else visibleStrips.current.delete(id);
    setStripVisibleState(visibleStrips.current.size > 0);
  }, []);

  const patchJob = useCallback((jobId: string, update: (job: PostJob) => PostJob) => {
    setJobs((prev) => prev.map((job) => (job.id === jobId ? update(job) : job)));
  }, []);

  const runJob = useCallback(async (job: PostJob) => {
    const currentUser = userRef.current;
    if (!currentUser?.uid) {
      patchJob(job.id, (item) => ({
        ...item,
        status: 'failed',
        stageLabel: 'Not sent',
        error: 'Sign in again to publish this post.',
      }));
      return;
    }

    patchJob(job.id, (item) => ({
      ...item,
      status: 'uploading',
      stageLabel: item.draft.media.length > 0 ? 'Preparing attachments…' : 'Publishing…',
      error: undefined,
    }));

    try {
      const { postId } = await publishPost(
        job.draft,
        { streak: currentUser?.streak ?? null },
        {
          media: (mediaId, patch) => {
            patchJob(job.id, (item) => {
              // A sibling upload can still report progress after the job already failed.
              if (item.status === 'failed' || item.status === 'posted') return item;
              const previous = item.media[mediaId];
              if (
                previous
                && previous.status === patch.status
                && previous.progress === patch.progress
                && previous.error === patch.error
              ) {
                return item;
              }
              const media = { ...item.media, [mediaId]: { ...previous, ...patch } };
              return {
                ...item,
                media,
                progress: computeProgress(item.draft, media),
                stageLabel: computeStage(item.draft, media),
              };
            });
          },
          stage: (label) => {
            patchJob(job.id, (item) =>
              item.status === 'failed' || item.status === 'posted'
                ? item
                : { ...item, stageLabel: label },
            );
          },
        },
      );

      removeDraft(currentUser.uid, job.draft.postId);
      patchJob(job.id, (item) => ({
        ...item,
        status: 'posted',
        postId,
        progress: 100,
        stageLabel: 'Posted',
        error: undefined,
      }));
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      // The author's own profile lists also gain the post.
      queryClient.invalidateQueries({ queryKey: ['profile-posts'] });
      queryClient.invalidateQueries({ queryKey: ['profile-media'] });

      // Keep the success card around briefly, then release its previews.
      window.setTimeout(() => {
        setJobs((prev) => prev.filter((item) => item.id !== job.id));
        revokePreviews(job.draft);
      }, 5000);
    } catch (error) {
      console.error('[post-queue] publish failed:', error);
      patchJob(job.id, (item) => ({
        ...item,
        status: 'failed',
        stageLabel: 'Not sent',
        error: postErrorMessage(error),
      }));
      saveDraft(currentUser.uid, job.draft);
    }
  }, [patchJob, queryClient]);

  const enqueue = useCallback((draft: PostDraft) => {
    const job: PostJob = {
      id: draft.postId,
      draft,
      status: 'uploading',
      progress: 0,
      stageLabel: draft.media.length > 0 ? 'Preparing attachments…' : 'Publishing…',
      media: Object.fromEntries(
        draft.media.map((item) => [item.id, { status: 'pending', progress: 0 }]),
      ),
      createdAt: Date.now(),
    };

    setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
    if (uid) saveDraft(uid, draft);
    void runJob(job);
  }, [runJob, uid]);

  const retry = useCallback((jobId: string) => {
    const job = jobsRef.current.find((item) => item.id === jobId);
    if (!job || job.recovered) return;
    const next: PostJob = {
      ...job,
      status: 'uploading',
      stageLabel: 'Retrying…',
      error: undefined,
    };
    patchJob(jobId, () => next);
    void runJob(next);
  }, [patchJob, runJob]);

  const dismiss = useCallback((jobId: string) => {
    const job = jobsRef.current.find((item) => item.id === jobId);
    setJobs((prev) => prev.filter((item) => item.id !== jobId));
    if (!job) return;
    revokePreviews(job.draft);
    if (uid) removeDraft(uid, job.draft.postId);
  }, [uid]);

  const edit = useCallback((jobId: string) => {
    const job = jobsRef.current.find((item) => item.id === jobId);
    if (!job) return;

    // The dialog needs its own preview URLs; the queue's copies are released with the job.
    const restored: PostDraft = {
      ...job.draft,
      media: job.draft.media.map((item) => ({
        ...item,
        preview: URL.createObjectURL(item.file),
      })),
    };

    setJobs((prev) => prev.filter((item) => item.id !== jobId));
    revokePreviews(job.draft);
    setComposeDraft(restored);
    setComposeOpen(true);
  }, []);

  const openCompose = useCallback((draft?: PostDraft | null) => {
    setComposeDraft(draft ?? null);
    setComposeOpen(true);
  }, []);

  const closeCompose = useCallback(() => {
    setComposeOpen(false);
    setComposeDraft(null);
  }, []);

  const clearComposeDraft = useCallback(() => {
    setComposeDraft(null);
  }, []);

  const discardComposeDraft = useCallback(() => {
    const draft = composeDraftRef.current;
    if (draft && uid) removeDraft(uid, draft.postId);
    setComposeDraft(null);
  }, [uid]);

  // Recover unsent drafts after a reload (text only; files cannot be persisted).
  useEffect(() => {
    setJobs([]);
    setComposeDraft(null);
    setComposeOpen(false);
    if (!uid) return;
    const stored = readDrafts(uid);
    if (stored.length === 0) return;

    const recovered: PostJob[] = stored.map((item) => {
      const draft = draftFromStored(item);
      return {
        id: draft.postId,
        draft,
        status: 'failed',
        progress: 0,
        stageLabel: 'Not sent',
        media: {},
        error: 'This post didn’t finish sending. Your text was saved.',
        createdAt: item.savedAt,
        recovered: true,
      };
    });

    setJobs((prev) => {
      const existing = new Set(prev.map((job) => job.id));
      return [...recovered.filter((job) => !existing.has(job.id)), ...prev];
    });
  }, [uid]);

  // A refresh mid-upload would silently abandon the job; ask first.
  useEffect(() => {
    const active = jobs.some((job) => job.status === 'uploading' || job.status === 'publishing');
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [jobs]);

  const value = useMemo<PostQueueContextValue>(() => ({
    jobs,
    stripVisible,
    setStripVisible,
    enqueue,
    retry,
    dismiss,
    edit,
    composeOpen,
    composeDraft,
    openCompose,
    closeCompose,
    clearComposeDraft,
    discardComposeDraft,
  }), [
    jobs,
    stripVisible,
    setStripVisible,
    enqueue,
    retry,
    dismiss,
    edit,
    composeOpen,
    composeDraft,
    openCompose,
    closeCompose,
    clearComposeDraft,
    discardComposeDraft,
  ]);

  return (
    <PostQueueContext.Provider value={value}>
      {children}
    </PostQueueContext.Provider>
  );
}

export function usePostQueue(): PostQueueContextValue {
  const context = useContext(PostQueueContext);
  if (!context) throw new Error('usePostQueue must be used inside PostQueueProvider');
  return context;
}
