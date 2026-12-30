/**
 * HTTP handlers for `/api/reader/*`.
 *
 * JSON routes return `{ error, code }` on failure. The page route returns raw WebP bytes so the
 * browser can fetch it as a blob with its Firebase token; rendered images never come straight
 * from storage.
 */
import { uidFromAuthHeader } from '../firebaseApp.js';
import { ReaderError } from './errors.js';
import { pdfEngine } from './pdf.js';
import { supabaseReaderRepository } from './repository.js';
import {
  createReaderAnnotation,
  deleteReaderAnnotation,
  getReaderBook,
  getReaderInfo,
  getReaderPage,
  listReaderAnnotations,
  prepareReaderPdf,
  saveReaderProgress,
  searchReader,
  updateReaderAnnotation,
  validateReaderPdf,
} from './service.js';
import { createSupabaseReaderStorage } from './storage.js';
import type { ReaderDeps } from './types.js';

export interface ReaderHandlerDeps extends ReaderDeps {
  /** Injectable for tests; defaults to Firebase ID-token verification. */
  resolveUid?: (authorization?: string) => Promise<string | null>;
}

export const defaultReaderDeps: ReaderHandlerDeps = {
  repository: supabaseReaderRepository,
  storage: createSupabaseReaderStorage(),
  pdf: pdfEngine,
  resolveUid: uidFromAuthHeader,
};

export interface ReaderHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export interface ReaderImageResult {
  status: 200;
  image: Buffer;
  contentType: string;
  cached: boolean;
}

export type ReaderPageResult = ReaderHandlerResult | ReaderImageResult;

function fail(status: number, error: string, code: string): ReaderHandlerResult {
  return { status, body: { error, code } };
}

function errorResult(error: unknown): ReaderHandlerResult {
  if (error instanceof ReaderError) {
    return fail(error.status, error.message, error.code);
  }
  console.error('[reader] unexpected error:', error);
  return fail(500, 'Reader request failed. Please try again.', 'READER_FAILED');
}

function asRecord(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

async function callerUid(
  authorization: string | undefined,
  deps: ReaderHandlerDeps,
): Promise<string | null> {
  const resolveUid = deps.resolveUid ?? uidFromAuthHeader;
  try {
    return await resolveUid(authorization);
  } catch {
    return null;
  }
}

/** `POST /api/reader/validate` — inspect an uploaded PDF before the seller saves the listing. */
export async function handleReaderValidate(
  body: unknown,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');
  const input = asRecord(body);

  try {
    const result = await validateReaderPdf(
      { userId: uid, fileUrl: asString(input.fileUrl) },
      deps,
    );
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `POST /api/reader/prepare` — owner-only: extract page metadata for a listing's PDF. */
export async function handleReaderPrepare(
  body: unknown,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');
  const input = asRecord(body);

  try {
    const result = await prepareReaderPdf(
      { userId: uid, productId: asString(input.productId) },
      deps,
    );
    return { status: 200, body: { prepared: true, doc: result.doc } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `GET /api/reader/info?productId=...` — guest-friendly capabilities for the product page. */
export async function handleReaderInfo(
  productId: string | undefined,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  try {
    const info = await getReaderInfo({ userId: uid, productId: productId ?? '' }, deps);
    return { status: 200, body: { ...info } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `GET /api/reader/book?productId=...` — open the reader: doc metadata, progress, download flag. */
export async function handleReaderBook(
  productId: string | undefined,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');

  try {
    const book = await getReaderBook({ userId: uid, productId: productId ?? '' }, deps);
    return { status: 200, body: { ...book } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `GET /api/reader/page?productId=...&page=...&variant=page|thumb` — binary WebP page image. */
export async function handleReaderPage(
  query: { productId?: string; page?: string; variant?: string },
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderPageResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');

  try {
    const page = await getReaderPage(
      {
        userId: uid,
        productId: query.productId ?? '',
        page: query.page,
        variant: query.variant,
      },
      deps,
    );
    return {
      status: 200,
      image: page.image,
      contentType: page.contentType,
      cached: page.cached,
    };
  } catch (error) {
    return errorResult(error);
  }
}

/** `POST /api/reader/progress` — save the reader's current page (clamped to the document). */
export async function handleReaderProgress(
  body: unknown,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');
  const input = asRecord(body);

  try {
    const result = await saveReaderProgress(
      {
        userId: uid,
        productId: asString(input.productId),
        page: input.page as number,
      },
      deps,
    );
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `GET /api/reader/search?productId=...&q=...&limit=...` — full-text search inside the PDF. */
export async function handleReaderSearch(
  query: { productId?: string; q?: string; limit?: string },
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');

  try {
    const result = await searchReader(
      {
        userId: uid,
        productId: query.productId ?? '',
        query: query.q,
        limit: query.limit,
      },
      deps,
    );
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `GET /api/reader/annotations?productId=...` — the caller's bookmarks, highlights and notes. */
export async function handleReaderAnnotations(
  productId: string | undefined,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');

  try {
    const result = await listReaderAnnotations({ userId: uid, productId: productId ?? '' }, deps);
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `POST /api/reader/annotations` — create a bookmark, highlight or note. */
export async function handleReaderAnnotationCreate(
  body: unknown,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');
  const input = asRecord(body);

  try {
    const result = await createReaderAnnotation(
      {
        userId: uid,
        productId: asString(input.productId),
        kind: input.kind,
        page: input.page,
        color: input.color,
        note: input.note,
        quote: input.quote,
        rects: input.rects,
      },
      deps,
    );
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `PATCH /api/reader/annotations` — edit an annotation's note, color, quote or highlight area. */
export async function handleReaderAnnotationUpdate(
  body: unknown,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');
  const input = asRecord(body);

  try {
    const result = await updateReaderAnnotation(
      {
        userId: uid,
        id: input.id,
        color: input.color,
        note: input.note,
        quote: input.quote,
        rects: input.rects,
      },
      deps,
    );
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}

/** `DELETE /api/reader/annotations?id=...` — remove one of the caller's annotations. */
export async function handleReaderAnnotationDelete(
  id: string | undefined,
  authorization?: string,
  deps: ReaderHandlerDeps = defaultReaderDeps,
): Promise<ReaderHandlerResult> {
  const uid = await callerUid(authorization, deps);
  if (!uid) return fail(401, 'Sign in required', 'UNAUTHORIZED');

  try {
    const result = await deleteReaderAnnotation({ userId: uid, id }, deps);
    return { status: 200, body: { ...result } };
  } catch (error) {
    return errorResult(error);
  }
}
