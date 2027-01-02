/**
 * Types shared by the composer and the background posting queue.
 *
 * A `PostDraft` is a snapshot of the composer at the moment Post is pressed. The
 * composer clears immediately; the queue finishes uploading, publishing and all of
 * the follow-up writes. Keeping the draft immutable (apart from the upload cache)
 * means a retry always publishes the same post instead of creating a duplicate.
 */
import type { FeedPostImage } from '../../lib/media/types';
import type { PersonResult } from '../search/api';

export type PostKind = 'post' | 'shiplog' | 'feedback';

export interface DraftMedia {
  /** Stable id inside this draft; used to report per-file progress. */
  id: string;
  file: File;
  /** Object URL owned by the queue (not the composer) once enqueued. */
  preview: string;
  type: 'image' | 'video';
}

export interface DraftPoll {
  question: string;
  options: string[];
}

/** Minimal quoted-post shape needed to render and notify. */
export interface DraftQuotedPost {
  id?: string;
  authorUid?: string;
  [key: string]: unknown;
}

export interface UploadedImageMedia {
  kind: 'image';
  postMedia: FeedPostImage;
  mediaId: string | null;
  /** False when the original uploaded but optimization failed. */
  processed: boolean;
}

export interface UploadedVideoMedia {
  kind: 'video';
  url: string;
  /** Missing when the browser could not read the file's metadata. */
  width?: number;
  height?: number;
}

export type UploadedDraftMedia = UploadedImageMedia | UploadedVideoMedia;

export interface PostDraft {
  /**
   * Firestore document id, generated once. Retrying or editing reuses it so a post
   * can never be published twice by accident.
   */
  postId: string;
  content: string;
  /** Plain text without formatting markers; used for mentions, tags and search. */
  plainContent: string;
  code: string;
  language: string;
  /** Tags picked from suggestions. Tags typed in the text are merged in at publish time. */
  hashtags: string[];
  project: string;
  kind: PostKind;
  visibility: 'public' | 'followers';
  poll: DraftPoll | null;
  media: DraftMedia[];
  quotedPostId: string | null;
  quotedPost: DraftQuotedPost | null;
  taggedUsers: PersonResult[];
  communityId?: string;
  channelId?: string;
  /** Successful uploads kept in memory so a retry does not upload again. */
  uploads?: Record<string, UploadedDraftMedia>;
}

export type MediaProgressStatus = 'pending' | 'uploading' | 'processing' | 'ready' | 'failed';

export interface MediaProgress {
  status: MediaProgressStatus;
  progress: number;
  error?: string;
}

export type PostJobStatus = 'uploading' | 'publishing' | 'posted' | 'failed';

export interface PostJob {
  /** Same value as `draft.postId`; one job per post. */
  id: string;
  draft: PostDraft;
  status: PostJobStatus;
  /** Aggregate upload progress, 0–100. */
  progress: number;
  stageLabel: string;
  media: Record<string, MediaProgress>;
  error?: string;
  postId?: string;
  createdAt: number;
  /** A draft recovered from localStorage after a reload. Files are normally gone. */
  recovered?: boolean;
}

/** Small, serialisable version of a draft for crash/refresh recovery. */
export interface StoredDraft {
  postId: string;
  content: string;
  plainContent: string;
  code: string;
  language: string;
  hashtags: string[];
  project: string;
  kind: PostKind;
  visibility: 'public' | 'followers';
  poll: DraftPoll | null;
  quotedPostId: string | null;
  communityId?: string;
  channelId?: string;
  media: { name: string; type: 'image' | 'video' }[];
  savedAt: number;
}
