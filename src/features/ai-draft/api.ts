import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../../firebase';
import {
  normalizeAiDraftUsage,
  type AiDraftKind,
  type AiDraftUsage,
} from '../../lib/aiDraft';

export interface AiDraftRequest {
  /** What the user wants to post about. Used for a fresh draft. */
  prompt?: string;
  /** A follow-up or tone instruction that rewrites the current draft. */
  instruction?: string;
  /** The composer's current text, used as context or as the draft to rewrite. */
  currentDraft?: string;
  kind: AiDraftKind;
}

export type AiDraftApiResponse =
  | { result: 'draft'; text: string; usage: AiDraftUsage }
  | { result: 'clarify'; question: string; suggestions: string[]; usage: AiDraftUsage }
  | { result: 'refusal'; message: string; usage: AiDraftUsage };

export type AiDraftErrorCode =
  | 'trial_exhausted'
  | 'rate_limited'
  | 'unauthorized'
  | 'usage_unavailable'
  | 'generation_failed'
  | 'network'
  | 'invalid_response';

/** Carries the server's error code (and usage, when sent) so the UI can react precisely. */
export class AiDraftRequestError extends Error {
  code: AiDraftErrorCode;
  status: number;
  usage?: AiDraftUsage;

  constructor(code: AiDraftErrorCode, status: number, usage?: AiDraftUsage) {
    super(code);
    this.name = 'AiDraftRequestError';
    this.code = code;
    this.status = status;
    this.usage = usage;
  }
}

function codeFor(status: number, raw: unknown): AiDraftErrorCode {
  if (raw === 'trial_exhausted' || raw === 'rate_limited' || raw === 'usage_unavailable' || raw === 'generation_failed') {
    return raw;
  }
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 402) return 'trial_exhausted';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'usage_unavailable';
  return 'generation_failed';
}

/**
 * Ask Kith for a draft or a rewrite. Throws `AiDraftRequestError` for API failures
 * and rethrows the native AbortError when the caller cancels via `signal`.
 */
export async function requestAiDraft(
  input: AiDraftRequest,
  signal?: AbortSignal,
): Promise<AiDraftApiResponse> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new AiDraftRequestError('unauthorized', 401);

  let res: Response;
  try {
    res = await fetch('/api/gemini/draft-post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(input),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new AiDraftRequestError('network', 0);
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (!res.ok) {
    const usage = body.usage as AiDraftUsage | undefined;
    throw new AiDraftRequestError(codeFor(res.status, body.error), res.status, usage);
  }

  if (body.result === 'draft' && typeof body.text === 'string' && body.usage) {
    return body as unknown as AiDraftApiResponse;
  }
  if (body.result === 'clarify' && typeof body.question === 'string' && body.usage) {
    return {
      result: 'clarify',
      question: body.question,
      suggestions: Array.isArray(body.suggestions) ? body.suggestions.filter((s): s is string => typeof s === 'string') : [],
      usage: body.usage as AiDraftUsage,
    };
  }
  if (body.result === 'refusal' && typeof body.message === 'string' && body.usage) {
    return { result: 'refusal', message: body.message, usage: body.usage as AiDraftUsage };
  }
  throw new AiDraftRequestError('invalid_response', res.status);
}

/** Read the current month's allowance from the owner-readable usage document. */
export async function readAiDraftUsage(uid: string): Promise<AiDraftUsage> {
  try {
    const snap = await getDoc(doc(db, 'aiDraftUsage', uid));
    return normalizeAiDraftUsage(snap.exists() ? snap.data() : null);
  } catch (error) {
    console.warn('Could not read AI draft usage; the server will still enforce it.', error);
    return normalizeAiDraftUsage(null);
  }
}
