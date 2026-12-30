/**
 * Browser-side reader API client.
 *
 * Every page image is downloaded as a Blob with the reader's Firebase token and wrapped in an
 * object URL; the browser never receives a storage URL or the original PDF.
 */
import { auth } from '../firebase';

export type ReaderVariant = 'page' | 'thumb';

export interface ReaderPageMeta {
  page: number;
  /** Page size in PDF points (1/72 inch). */
  width: number;
  height: number;
}

export interface ReaderPublicDoc {
  productId: string;
  version: string;
  pageCount: number;
  pages: ReaderPageMeta[];
  title: string | null;
  author: string | null;
  status: 'ready' | 'failed';
}

export interface ReadingProgress {
  page: number;
  percent: number;
  updatedAt: string | null;
}

export interface ReaderInfo {
  productId: string;
  title: string;
  isPdf: boolean;
  deliveryMode: 'download' | 'read_only';
  fileAvailable: boolean;
  prepared: boolean;
  pageCount: number;
  isOwner: boolean;
  owned: boolean;
  canRead: boolean;
  canDownload: boolean;
}

export interface ReaderBook {
  productId: string;
  title: string;
  deliveryMode: 'download' | 'read_only';
  canDownload: boolean;
  doc: ReaderPublicDoc;
  outline: ReaderOutlineItem[];
  progress: ReadingProgress | null;
}

/** One entry in the PDF's own table of contents (`page` is 1-based or null for a link-only item). */
export interface ReaderOutlineItem {
  title: string;
  page: number | null;
  children: ReaderOutlineItem[];
}

export type ReaderAnnotationKind = 'highlight' | 'note' | 'bookmark';
export type ReaderAnnotationColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

/** Highlight rectangle normalized to 0..1 relative to the page image (top-left origin). */
export interface ReaderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReaderAnnotation {
  id: string;
  productId: string;
  kind: ReaderAnnotationKind;
  page: number;
  color: string;
  note: string;
  quote: string;
  rects: ReaderRect[];
  createdAt: string | null;
  updatedAt: string | null;
}

export const READER_HIGHLIGHT_COLORS: readonly {
  id: ReaderAnnotationColor;
  label: string;
  hex: string;
}[] = [
  { id: 'yellow', label: 'Yellow', hex: '#fde047' },
  { id: 'green', label: 'Green', hex: '#86efac' },
  { id: 'blue', label: 'Blue', hex: '#93c5fd' },
  { id: 'pink', label: 'Pink', hex: '#f9a8d4' },
  { id: 'purple', label: 'Purple', hex: '#d8b4fe' },
];

export function readerHighlightHex(color: string): string {
  return READER_HIGHLIGHT_COLORS.find((entry) => entry.id === color)?.hex ?? READER_HIGHLIGHT_COLORS[0].hex;
}

export interface ReaderSearchResult {
  page: number;
  count: number;
  snippet: string;
}

export interface ReaderSearchResponse {
  query: string;
  results: ReaderSearchResult[];
  totalPages: number;
  truncated: boolean;
}

export interface CreateReaderAnnotationFields {
  kind: ReaderAnnotationKind;
  page: number;
  color?: ReaderAnnotationColor;
  note?: string;
  quote?: string;
  rects?: ReaderRect[];
}

export interface UpdateReaderAnnotationFields {
  color?: ReaderAnnotationColor;
  note?: string;
  quote?: string;
  rects?: ReaderRect[];
}

export interface PdfValidation {
  ok: true;
  pageCount: number;
  title: string | null;
  author: string | null;
}

export class ReaderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ReaderError';
  }
}

async function authHeader(required: boolean): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    if (required) throw new ReaderError('Sign in required', 401, 'UNAUTHORIZED');
    return {};
  }
  try {
    return { Authorization: `Bearer ${await user.getIdToken()}` };
  } catch {
    if (required) throw new ReaderError('Sign in required', 401, 'UNAUTHORIZED');
    return {};
  }
}

async function readError(res: Response, fallback: string): Promise<ReaderError> {
  const data = await res.json().catch(() => null);
  const message =
    data && typeof data.error === 'string' && data.error ? data.error : fallback;
  const code =
    data && typeof data.code === 'string' && data.code ? data.code : 'READER_FAILED';
  return new ReaderError(message, res.status, code);
}

async function requestJson<T>(
  path: string,
  init: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    required?: boolean;
    keepalive?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers = await authHeader(init.required ?? true);
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    keepalive: init.keepalive,
    signal: init.signal,
  });
  if (!res.ok) throw await readError(res, 'Reader request failed. Please try again.');
  return (await res.json()) as T;
}

/** Inspects a freshly uploaded PDF before saving the listing. */
export async function validateReaderPdf(fileUrl: string): Promise<PdfValidation> {
  return requestJson<PdfValidation>('/api/reader/validate', {
    method: 'POST',
    body: { fileUrl },
  });
}

/** Owner-only: builds the reader document for a saved listing. */
export async function prepareReaderPdf(productId: string): Promise<ReaderPublicDoc> {
  const data = await requestJson<{ prepared: boolean; doc: ReaderPublicDoc }>('/api/reader/prepare', {
    method: 'POST',
    body: { productId },
  });
  return data.doc;
}

/** Public capabilities for the product page; works signed out too. */
export async function getReaderInfo(productId: string): Promise<ReaderInfo> {
  return requestJson<ReaderInfo>(
    '/api/reader/info?productId=' + encodeURIComponent(productId),
    { required: false },
  );
}

/** Opens the reader: document metadata, page sizes and saved progress. */
export async function openReaderBook(productId: string): Promise<ReaderBook> {
  return requestJson<ReaderBook>('/api/reader/book?productId=' + encodeURIComponent(productId));
}

/** Fetches one rendered page (or thumbnail) as a Blob for an object URL. */
export async function fetchReaderPage(
  productId: string,
  page: number,
  variant: ReaderVariant = 'page',
): Promise<Blob> {
  const headers = await authHeader(true);
  const res = await fetch(
    '/api/reader/page?productId=' +
      encodeURIComponent(productId) +
      '&page=' +
      encodeURIComponent(String(page)) +
      '&variant=' +
      encodeURIComponent(variant),
    { headers },
  );
  if (!res.ok) throw await readError(res, 'This page could not be loaded.');
  return res.blob();
}

/** Saves the current page; the server clamps it to the document and computes percent. */
export async function saveReaderProgress(
  productId: string,
  page: number,
): Promise<ReadingProgress> {
  const data = await requestJson<{ progress: ReadingProgress }>('/api/reader/progress', {
    method: 'POST',
    body: { productId, page },
    keepalive: true,
  });
  return data.progress;
}

/** Full-text search inside the document's extracted page text. */
export async function searchReader(
  productId: string,
  query: string,
  signal?: AbortSignal,
): Promise<ReaderSearchResponse> {
  return requestJson<ReaderSearchResponse>(
    '/api/reader/search?productId=' +
      encodeURIComponent(productId) +
      '&q=' +
      encodeURIComponent(query),
    { signal },
  );
}

/** The signed-in reader's bookmarks, highlights and notes for one product. */
export async function listReaderAnnotations(productId: string): Promise<ReaderAnnotation[]> {
  const data = await requestJson<{ annotations: ReaderAnnotation[] }>(
    '/api/reader/annotations?productId=' + encodeURIComponent(productId),
  );
  return data.annotations;
}

export async function createReaderAnnotation(
  productId: string,
  input: CreateReaderAnnotationFields,
): Promise<ReaderAnnotation> {
  const data = await requestJson<{ annotation: ReaderAnnotation }>('/api/reader/annotations', {
    method: 'POST',
    body: { productId, ...input },
  });
  return data.annotation;
}

export async function updateReaderAnnotation(
  id: string,
  patch: UpdateReaderAnnotationFields,
): Promise<ReaderAnnotation> {
  const data = await requestJson<{ annotation: ReaderAnnotation }>('/api/reader/annotations', {
    method: 'PATCH',
    body: { id, ...patch },
  });
  return data.annotation;
}

export async function deleteReaderAnnotation(id: string): Promise<void> {
  await requestJson<{ deleted: true; id: string }>(
    '/api/reader/annotations?id=' + encodeURIComponent(id),
    { method: 'DELETE' },
  );
}
