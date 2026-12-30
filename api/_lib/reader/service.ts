/**
 * Read-only PDF reader domain logic.
 *
 * Everything that decides who may read, render or download lives here so the handlers stay thin
 * and the rules can be tested with in-memory dependencies. The original PDF never leaves the
 * server: callers receive page metadata or rendered WebP images through entitlement checks.
 */
import { createHash } from 'node:crypto';
import {
  canAccessReader,
  canDownloadPurchasedFile,
  deliveryModeOf,
  isPdfFile,
  type DeliveryPolicyProduct,
  type DeliveryPolicyPurchase,
} from '../../../src/lib/readerPolicy.js';
import { ReaderError } from './errors.js';
import { isPrivatePathOwnedBy } from './paths.js';
import type {
  PdfRenderOptions,
  ReaderAnnotationColor,
  ReaderAnnotationKind,
  ReaderAnnotationRow,
  ReaderDocRow,
  ReaderDeps,
  ReaderFileRow,
  ReaderOutlineItem,
  ReaderPageMeta,
  ReaderPageText,
  ReaderProductRow,
  ReaderProgressRow,
  ReaderPurchaseRow,
  ReaderRect,
  ReaderVariant,
  UpdateReaderAnnotationInput,
} from './types.js';

const PRODUCT_ID_RE = /^[\w-]{1,128}$/;

/** Rendered page settings: readable on desktop and retina, still small enough to stream quickly. */
export const PAGE_IMAGE_OPTIONS: PdfRenderOptions = { maxEdge: 1600, quality: 82 };
export const THUMB_IMAGE_OPTIONS: PdfRenderOptions = { maxEdge: 280, quality: 72 };

const MAX_ERROR_LENGTH = 500;
const MAX_PAGE_NUMBER = 1_000_000;

// Phase 2: search + annotations limits.
export const ANNOTATION_COLORS: readonly ReaderAnnotationColor[] = [
  'yellow',
  'green',
  'blue',
  'pink',
  'purple',
];
// Keep in sync with the CHECK constraints in 20261230000000_reader_phase2.sql.
const MAX_NOTE_LENGTH = 4000;
const MAX_QUOTE_LENGTH = 1000;
const MAX_RECTS = 50;
const SEARCH_DEFAULT_LIMIT = 40;
const SEARCH_MAX_LIMIT = 100;
const SEARCH_MAX_QUERY_LENGTH = 200;
const SNIPPET_BEFORE = 60;
const SNIPPET_AFTER = 100;

export interface PublicReaderDoc {
  productId: string;
  version: string;
  pageCount: number;
  pages: ReaderPageMeta[];
  title: string | null;
  author: string | null;
  status: 'ready' | 'failed';
}

export interface PublicReadingProgress {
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
  doc: PublicReaderDoc;
  outline: ReaderOutlineItem[];
  progress: PublicReadingProgress | null;
}

export interface ReaderPageImage {
  image: Buffer;
  contentType: string;
  cached: boolean;
}

export interface ReaderProgressInput {
  userId: string;
  productId: string;
  page: number;
}

export interface PublicReaderAnnotation {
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

export interface ReaderSearchResult {
  page: number;
  /** Total occurrences of the query terms on this page. */
  count: number;
  snippet: string;
}

export interface ReaderSearchResponse {
  query: string;
  results: ReaderSearchResult[];
  /** Total number of pages containing every query term (may exceed `results.length`). */
  totalPages: number;
  truncated: boolean;
}

export interface ReaderAnnotationInput {
  userId: string;
  productId: string;
  kind: unknown;
  page: unknown;
  color?: unknown;
  note?: unknown;
  quote?: unknown;
  rects?: unknown;
}

export interface ReaderAnnotationUpdateInput {
  userId: string;
  id: unknown;
  color?: unknown;
  note?: unknown;
  quote?: unknown;
  rects?: unknown;
}

/** Stable cache version for a specific uploaded file row + storage path. */
export function readerVersion(fileId: string, storagePath: string): string {
  return createHash('sha256').update(`${fileId}:${storagePath}`).digest('hex').slice(0, 24);
}

/** Path inside the private `reader_assets` bucket. */
export function readerAssetPath(
  productId: string,
  version: string,
  variant: ReaderVariant,
  page: number,
): string {
  return `${productId}/${version}/${variant}-${page}.webp`;
}

export function publicReaderDoc(doc: ReaderDocRow): PublicReaderDoc {
  return {
    productId: doc.productId,
    version: doc.version,
    pageCount: doc.pageCount,
    pages: doc.pages,
    title: doc.title,
    author: doc.author,
    status: doc.status,
  };
}

function publicProgress(progress: ReaderProgressRow | null, pageCount: number): PublicReadingProgress | null {
  if (!progress) return null;
  const page = Math.min(Math.max(1, progress.page), Math.max(1, pageCount));
  const percent = pageCount > 0 ? Math.round((page / pageCount) * 10000) / 100 : 0;
  return { page, percent, updatedAt: progress.updatedAt };
}

function requireUserId(userId: string | null | undefined): string {
  if (!userId) throw new ReaderError(401, 'UNAUTHORIZED', 'Sign in required');
  return userId;
}

export function validateProductId(productId: unknown): string {
  if (typeof productId !== 'string' || !PRODUCT_ID_RE.test(productId)) {
    throw new ReaderError(400, 'INVALID_PRODUCT', 'Invalid product');
  }
  return productId;
}

function parsePageNumber(value: unknown): number {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > MAX_PAGE_NUMBER) {
    throw new ReaderError(400, 'INVALID_PAGE', 'Invalid page number');
  }
  return numeric;
}

function parseVariant(value: unknown): ReaderVariant {
  if (value === undefined || value === null || value === '' || value === 'page') return 'page';
  if (value === 'thumb') return 'thumb';
  throw new ReaderError(400, 'INVALID_VARIANT', 'Invalid image variant');
}

function isCurrentDoc(doc: ReaderDocRow | null, file: ReaderFileRow): doc is ReaderDocRow {
  return (
    !!doc &&
    doc.status === 'ready' &&
    doc.sourcePath === file.storagePath &&
    doc.version === readerVersion(file.id, file.storagePath) &&
    doc.pageCount > 0 &&
    doc.pages.length === doc.pageCount &&
    // Phase 1 rows are re-prepared lazily so they gain extracted text + outline.
    doc.searchIndexed === true
  );
}

async function loadProduct(productId: string, deps: ReaderDeps): Promise<ReaderProductRow> {
  const product = await deps.repository.getProduct(productId);
  if (!product) throw new ReaderError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
  return product;
}

function isOwner(product: ReaderProductRow, userId: string | null | undefined): boolean {
  return !!userId && product.creatorUid === userId;
}

async function loadPurchase(
  productId: string,
  userId: string | null | undefined,
  deps: ReaderDeps,
): Promise<ReaderPurchaseRow | null> {
  if (!userId) return null;
  return deps.repository.getPurchase(userId, productId);
}

/** Adapt reader rows to the shared delivery policy's snake_case shape. */
function deliveryProduct(product: ReaderProductRow): DeliveryPolicyProduct {
  return {
    creator_uid: product.creatorUid,
    delivery_mode: product.deliveryMode,
    read_only_since: product.readOnlySince,
  };
}

function deliveryPurchase(purchase: ReaderPurchaseRow | null): DeliveryPolicyPurchase | null {
  return purchase ? { created_at: purchase.createdAt } : null;
}

/** Same gate as opening the reader book: owner or completed purchase. */
async function assertReaderAccess(
  product: ReaderProductRow,
  userId: string | null | undefined,
  deps: ReaderDeps,
): Promise<ReaderPurchaseRow | null> {
  const uid = requireUserId(userId);
  const purchase = await loadPurchase(product.id, uid, deps);
  if (!canAccessReader(deliveryProduct(product), deliveryPurchase(purchase), uid)) {
    throw new ReaderError(403, 'PURCHASE_REQUIRED', 'Buy this product to read it in Kith.');
  }
  return purchase;
}

async function requirePdfFile(productId: string, deps: ReaderDeps): Promise<ReaderFileRow> {
  const file = await deps.repository.getFirstFile(productId);
  if (!file) throw new ReaderError(404, 'FILE_NOT_FOUND', 'This product has no uploaded file.');
  if (!isPdfFile(file.fileName, file.mimeType)) {
    throw new ReaderError(400, 'NOT_A_PDF', 'This file is not a PDF and cannot be opened in the reader.');
  }
  return file;
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (message || 'The PDF could not be prepared.').slice(0, MAX_ERROR_LENGTH);
}

/** Inspects a PDF and stores its page dimensions, outline and search text; idempotent per file. */
async function ensurePrepared(
  product: ReaderProductRow,
  file: ReaderFileRow,
  deps: ReaderDeps,
): Promise<ReaderDocRow> {
  const version = readerVersion(file.id, file.storagePath);
  const existing = await deps.repository.getDoc(product.id);
  if (isCurrentDoc(existing, file)) return existing;

  try {
    const bytes = await deps.storage.downloadSource(file.storagePath);
    const inspection = await deps.pdf.inspect(bytes);
    if (!Number.isInteger(inspection.pageCount) || inspection.pageCount < 1) {
      throw new ReaderError(400, 'INVALID_PDF', 'This PDF has no pages.');
    }
    if (inspection.pages.length !== inspection.pageCount) {
      throw new ReaderError(400, 'INVALID_PDF', 'This PDF has unreadable pages.');
    }

    const pageTexts: ReaderPageText[] = [];
    for (let index = 0; index < inspection.pageCount; index += 1) {
      const raw = inspection.pageTexts?.[index];
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (text) pageTexts.push({ page: index + 1, text });
    }
    const outline = Array.isArray(inspection.outline) ? inspection.outline : [];

    const base = {
      productId: product.id,
      sourcePath: file.storagePath,
      version,
      pageCount: inspection.pageCount,
      pages: inspection.pages,
      title: inspection.title,
      author: inspection.author,
      outline,
      status: 'ready' as const,
      error: null,
    };
    // Save the doc row first (the page-text table references it), then swap in the index and
    // flip `searchIndexed` last so a failed index write is retried on the next open.
    await deps.repository.saveDoc({ ...base, searchIndexed: false });
    await deps.repository.replacePageTexts(product.id, pageTexts);
    return await deps.repository.saveDoc({ ...base, searchIndexed: true });
  } catch (error) {
    const failure =
      error instanceof ReaderError
        ? error
        : new ReaderError(500, 'PREPARE_FAILED', 'The PDF could not be prepared for reading.');
    try {
      await deps.repository.replacePageTexts(product.id, []);
    } catch (clearError) {
      console.error('[reader] could not clear stale page text:', clearError);
    }
    try {
      await deps.repository.saveDoc({
        productId: product.id,
        sourcePath: file.storagePath,
        version,
        pageCount: 0,
        pages: [],
        title: null,
        author: null,
        outline: [],
        searchIndexed: false,
        status: 'failed',
        error: cleanError(error),
      });
    } catch (saveError) {
      console.error('[reader] could not record prepare failure:', saveError);
    }
    throw failure;
  }
}

// ============================================================
// Validate (owner upload flow)
// ============================================================

export async function validateReaderPdf(
  input: { userId: string; fileUrl: string },
  deps: ReaderDeps,
): Promise<{ ok: true; pageCount: number; title: string | null; author: string | null }> {
  const userId = requireUserId(input.userId);
  const fileUrl = typeof input.fileUrl === 'string' ? input.fileUrl.trim() : '';
  if (!fileUrl) throw new ReaderError(400, 'FILE_REQUIRED', 'Upload a PDF first.');

  // Only allow reading objects inside the caller's own private folder.
  if (!isPrivatePathOwnedBy(fileUrl, userId)) {
    throw new ReaderError(403, 'FILE_NOT_OWNED', 'You can only validate files you uploaded.');
  }

  const bytes = await deps.storage.downloadSource(fileUrl);
  try {
    const inspection = await deps.pdf.inspect(bytes);
    if (!Number.isInteger(inspection.pageCount) || inspection.pageCount < 1) {
      throw new ReaderError(400, 'INVALID_PDF', 'This PDF has no pages.');
    }
    return {
      ok: true,
      pageCount: inspection.pageCount,
      title: inspection.title,
      author: inspection.author,
    };
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    throw new ReaderError(400, 'INVALID_PDF', 'That file is not a valid PDF.');
  }
}

// ============================================================
// Prepare (owner only)
// ============================================================

export async function prepareReaderPdf(
  input: { userId: string; productId: string },
  deps: ReaderDeps,
): Promise<{ doc: PublicReaderDoc }> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const product = await loadProduct(productId, deps);
  if (!isOwner(product, userId)) {
    throw new ReaderError(403, 'NOT_OWNER', 'Only the seller can prepare this PDF.');
  }
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);
  return { doc: publicReaderDoc(doc) };
}

// ============================================================
// Info (public metadata + viewer capabilities)
// ============================================================

export async function getReaderInfo(
  input: { userId?: string | null; productId: string },
  deps: ReaderDeps,
): Promise<ReaderInfo> {
  const productId = validateProductId(input.productId);
  const product = await loadProduct(productId, deps);
  const uid = input.userId ?? null;
  const owner = isOwner(product, uid);
  const purchase = owner ? null : await loadPurchase(productId, uid, deps);

  // Mirror the products RLS policy: drafts are only visible to the seller and buyers.
  if (!owner && !purchase && product.status !== 'published') {
    throw new ReaderError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
  }

  const file = await deps.repository.getFirstFile(productId);
  const isPdf = !!file && isPdfFile(file.fileName, file.mimeType);
  const doc = await deps.repository.getDoc(productId);
  const prepared = isPdf && !!file && isCurrentDoc(doc, file);

  return {
    productId,
    title: product.title,
    isPdf,
    deliveryMode: deliveryModeOf({ delivery_mode: product.deliveryMode }),
    fileAvailable: !!file,
    prepared,
    pageCount: prepared ? doc!.pageCount : 0,
    isOwner: owner,
    owned: owner || !!purchase,
    canRead: isPdf && canAccessReader(deliveryProduct(product), deliveryPurchase(purchase), uid),
    canDownload: canDownloadPurchasedFile(deliveryProduct(product), deliveryPurchase(purchase), uid),
  };
}

// ============================================================
// Book (open reader: metadata + doc + saved progress)
// ============================================================

export async function getReaderBook(
  input: { userId: string; productId: string },
  deps: ReaderDeps,
): Promise<ReaderBook> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const product = await loadProduct(productId, deps);
  const purchase = await assertReaderAccess(product, userId, deps);
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);
  const progress = await deps.repository.getProgress(userId, productId);

  return {
    productId,
    title: product.title,
    deliveryMode: deliveryModeOf({ delivery_mode: product.deliveryMode }),
    canDownload: canDownloadPurchasedFile(deliveryProduct(product), deliveryPurchase(purchase), userId),
    doc: publicReaderDoc(doc),
    outline: doc.outline ?? [],
    progress: publicProgress(progress, doc.pageCount),
  };
}

// ============================================================
// Page image (binary WebP, cached in reader_assets)
// ============================================================

export async function getReaderPage(
  input: { userId: string; productId: string; page: unknown; variant?: unknown },
  deps: ReaderDeps,
): Promise<ReaderPageImage> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const pageNumber = parsePageNumber(input.page);
  const variant = parseVariant(input.variant);

  const product = await loadProduct(productId, deps);
  await assertReaderAccess(product, userId, deps);
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);
  if (pageNumber > doc.pageCount) {
    throw new ReaderError(404, 'PAGE_NOT_FOUND', 'That page does not exist in this PDF.');
  }

  const path = readerAssetPath(productId, doc.version, variant, pageNumber);
  const cached = await deps.storage.downloadAsset(path);
  if (cached) {
    return { image: cached, contentType: 'image/webp', cached: true };
  }

  const bytes = await deps.storage.downloadSource(file.storagePath);
  const options = variant === 'thumb' ? THUMB_IMAGE_OPTIONS : PAGE_IMAGE_OPTIONS;
  const rendered = await deps.pdf.renderPage(bytes, pageNumber, options);

  // The cache is best-effort: a failed upload should never block the reader.
  try {
    await deps.storage.uploadAsset(path, rendered.buffer, rendered.contentType);
  } catch (error) {
    console.warn('[reader] could not cache rendered page:', error);
  }

  return { image: rendered.buffer, contentType: rendered.contentType, cached: false };
}

// ============================================================
// Progress (save / resume)
// ============================================================

export async function saveReaderProgress(
  input: ReaderProgressInput,
  deps: ReaderDeps,
): Promise<{ progress: PublicReadingProgress }> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const requestedPage = parsePageNumber(input.page);

  const product = await loadProduct(productId, deps);
  await assertReaderAccess(product, userId, deps);
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);

  const page = Math.min(Math.max(1, Math.floor(requestedPage)), doc.pageCount);
  const percent = Math.round((page / doc.pageCount) * 10000) / 100;
  const saved = await deps.repository.saveProgress(userId, productId, page, percent);

  return {
    progress: {
      page: saved.page,
      percent: saved.percent,
      updatedAt: saved.updatedAt,
    },
  };
}

// ============================================================
// Search inside the PDF (server-side index of extracted page text)
// ============================================================

function parseSearchQuery(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new ReaderError(400, 'INVALID_QUERY', 'Enter something to search for.');
  if (raw.length > SEARCH_MAX_QUERY_LENGTH) {
    throw new ReaderError(400, 'INVALID_QUERY', 'Search query is too long.');
  }
  return raw;
}

function parseSearchLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return SEARCH_DEFAULT_LIMIT;
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return SEARCH_DEFAULT_LIMIT;
  return Math.min(SEARCH_MAX_LIMIT, Math.max(1, Math.floor(numeric)));
}

function countOccurrences(haystackLower: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (from <= haystackLower.length - needle.length) {
    const index = haystackLower.indexOf(needle, from);
    if (index === -1) break;
    count += 1;
    from = index + needle.length;
  }
  return count;
}

function buildSnippet(text: string, terms: string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const lower = flat.toLowerCase();
  let firstIndex = -1;
  for (const term of terms) {
    const index = lower.indexOf(term);
    if (index !== -1 && (firstIndex === -1 || index < firstIndex)) firstIndex = index;
  }
  if (firstIndex === -1) return flat.slice(0, SNIPPET_BEFORE + SNIPPET_AFTER);
  const start = Math.max(0, firstIndex - SNIPPET_BEFORE);
  const end = Math.min(flat.length, firstIndex + SNIPPET_AFTER);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end).trim()}${end < flat.length ? '…' : ''}`;
}

export interface ReaderSearchInput {
  userId: string;
  productId: string;
  query: unknown;
  limit?: unknown;
}

export async function searchReader(
  input: ReaderSearchInput,
  deps: ReaderDeps,
): Promise<ReaderSearchResponse> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const query = parseSearchQuery(input.query);
  const limit = parseSearchLimit(input.limit);

  const product = await loadProduct(productId, deps);
  await assertReaderAccess(product, userId, deps);
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);

  const terms = Array.from(new Set(query.toLowerCase().split(/\s+/).filter(Boolean)));
  const pageTexts = (await deps.repository.getPageTexts(productId))
    .filter((entry) => entry.page >= 1 && entry.page <= doc.pageCount && entry.text)
    .sort((a, b) => a.page - b.page);

  const results: ReaderSearchResult[] = [];
  let totalPages = 0;
  for (const entry of pageTexts) {
    const haystack = entry.text.toLowerCase();
    if (!terms.every((term) => haystack.includes(term))) continue;
    totalPages += 1;
    if (results.length >= limit) continue;
    let count = 0;
    for (const term of terms) count += countOccurrences(haystack, term);
    results.push({ page: entry.page, count, snippet: buildSnippet(entry.text, terms) });
  }

  return {
    query,
    results,
    totalPages,
    truncated: totalPages > results.length,
  };
}

// ============================================================
// Per-buyer annotations: bookmarks, highlights and notes
// ============================================================

function publicAnnotation(row: ReaderAnnotationRow): PublicReaderAnnotation {
  return {
    id: row.id,
    productId: row.productId,
    kind: row.kind,
    page: row.page,
    color: row.color,
    note: row.note,
    quote: row.quote,
    rects: row.rects.map((rect) => ({ ...rect })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseAnnotationId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid annotation id.');
  }
  return id;
}

function parseAnnotationKind(value: unknown): ReaderAnnotationKind {
  if (value === 'highlight' || value === 'note' || value === 'bookmark') return value;
  throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid annotation type.');
}

function parseAnnotationColor(
  value: unknown,
  fallback: ReaderAnnotationColor = 'yellow',
): ReaderAnnotationColor {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string' && (ANNOTATION_COLORS as readonly string[]).includes(value)) {
    return value as ReaderAnnotationColor;
  }
  throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid annotation color.');
}

function parseAnnotationText(value: unknown, maxLength: number, label: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new ReaderError(400, 'INVALID_ANNOTATION', `Invalid ${label.toLowerCase()}.`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new ReaderError(400, 'INVALID_ANNOTATION', `${label} is too long.`);
  }
  return text;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function parseRects(value: unknown): ReaderRect[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid highlight area.');
  }
  if (value.length > MAX_RECTS) {
    throw new ReaderError(400, 'INVALID_ANNOTATION', 'Too many highlight areas.');
  }
  const rects: ReaderRect[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid highlight area.');
    }
    const raw = item as Record<string, unknown>;
    const x = typeof raw.x === 'number' ? raw.x : Number.NaN;
    const y = typeof raw.y === 'number' ? raw.y : Number.NaN;
    const width = typeof raw.width === 'number' ? raw.width : Number.NaN;
    const height = typeof raw.height === 'number' ? raw.height : Number.NaN;
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      x < 0 ||
      y < 0 ||
      width <= 0 ||
      height <= 0 ||
      x + width > 1.002 ||
      y + height > 1.002
    ) {
      throw new ReaderError(400, 'INVALID_ANNOTATION', 'Invalid highlight area.');
    }
    const safeWidth = clamp(width, 0.001, 1);
    const safeHeight = clamp(height, 0.001, 1);
    rects.push({
      x: round4(clamp(x, 0, Math.max(0, 1 - safeWidth))),
      y: round4(clamp(y, 0, Math.max(0, 1 - safeHeight))),
      width: round4(safeWidth),
      height: round4(safeHeight),
    });
  }
  return rects;
}

async function loadOwnedAnnotation(
  userId: string | null | undefined,
  idValue: unknown,
  deps: ReaderDeps,
): Promise<ReaderAnnotationRow> {
  const uid = requireUserId(userId);
  const id = parseAnnotationId(idValue);
  const annotation = await deps.repository.getAnnotation(id);
  if (!annotation || annotation.userId !== uid) {
    throw new ReaderError(404, 'ANNOTATION_NOT_FOUND', 'That annotation was not found.');
  }
  return annotation;
}

export async function listReaderAnnotations(
  input: { userId: string; productId: string },
  deps: ReaderDeps,
): Promise<{ annotations: PublicReaderAnnotation[] }> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const product = await loadProduct(productId, deps);
  await assertReaderAccess(product, userId, deps);
  await requirePdfFile(productId, deps);
  const rows = await deps.repository.listAnnotations(userId, productId);
  return { annotations: rows.map(publicAnnotation) };
}

export async function createReaderAnnotation(
  input: ReaderAnnotationInput,
  deps: ReaderDeps,
): Promise<{ annotation: PublicReaderAnnotation }> {
  const userId = requireUserId(input.userId);
  const productId = validateProductId(input.productId);
  const kind = parseAnnotationKind(input.kind);
  const pageNumber = parsePageNumber(input.page);

  const product = await loadProduct(productId, deps);
  await assertReaderAccess(product, userId, deps);
  const file = await requirePdfFile(productId, deps);
  const doc = await ensurePrepared(product, file, deps);
  if (pageNumber > doc.pageCount) {
    throw new ReaderError(400, 'INVALID_PAGE', 'That page does not exist in this document.');
  }

  if (kind === 'bookmark') {
    // Toggling a bookmark twice should be idempotent rather than a unique-index error.
    const existing = await deps.repository.getBookmark(userId, productId, pageNumber);
    if (existing) return { annotation: publicAnnotation(existing) };
    try {
      const created = await deps.repository.createAnnotation({
        userId,
        productId,
        kind,
        page: pageNumber,
        color: 'yellow',
        note: '',
        quote: '',
        rects: [],
      });
      return { annotation: publicAnnotation(created) };
    } catch (error) {
      const raced = await deps.repository.getBookmark(userId, productId, pageNumber).catch(() => null);
      if (raced) return { annotation: publicAnnotation(raced) };
      throw error;
    }
  }

  const color = parseAnnotationColor(input.color);
  if (kind === 'note') {
    const note = parseAnnotationText(input.note, MAX_NOTE_LENGTH, 'Note');
    if (!note) throw new ReaderError(400, 'INVALID_ANNOTATION', 'Write a note first.');
    const created = await deps.repository.createAnnotation({
      userId,
      productId,
      kind,
      page: pageNumber,
      color,
      note,
      quote: '',
      rects: [],
    });
    return { annotation: publicAnnotation(created) };
  }

  const rects = parseRects(input.rects);
  if (rects.length === 0) {
    throw new ReaderError(400, 'INVALID_ANNOTATION', 'Draw a highlight first.');
  }
  const note = parseAnnotationText(input.note, MAX_NOTE_LENGTH, 'Note');
  const quote = parseAnnotationText(input.quote, MAX_QUOTE_LENGTH, 'Quote');
  const created = await deps.repository.createAnnotation({
    userId,
    productId,
    kind,
    page: pageNumber,
    color,
    note,
    quote,
    rects,
  });
  return { annotation: publicAnnotation(created) };
}

export async function updateReaderAnnotation(
  input: ReaderAnnotationUpdateInput,
  deps: ReaderDeps,
): Promise<{ annotation: PublicReaderAnnotation }> {
  const userId = requireUserId(input.userId);
  const existing = await loadOwnedAnnotation(userId, input.id, deps);
  const product = await loadProduct(existing.productId, deps);
  await assertReaderAccess(product, userId, deps);

  if (existing.kind === 'bookmark') {
    return { annotation: publicAnnotation(existing) };
  }

  const patch: UpdateReaderAnnotationInput = {};
  if (input.color !== undefined && input.color !== null) {
    patch.color = parseAnnotationColor(input.color, existing.color as ReaderAnnotationColor);
  }
  if (input.note !== undefined) {
    const note = parseAnnotationText(input.note, MAX_NOTE_LENGTH, 'Note');
    if (existing.kind === 'note' && !note) {
      throw new ReaderError(400, 'INVALID_ANNOTATION', 'Write a note first.');
    }
    patch.note = note;
  }
  if (existing.kind === 'highlight') {
    if (input.quote !== undefined) {
      patch.quote = parseAnnotationText(input.quote, MAX_QUOTE_LENGTH, 'Quote');
    }
    if (input.rects !== undefined) {
      const rects = parseRects(input.rects);
      if (rects.length === 0) {
        throw new ReaderError(400, 'INVALID_ANNOTATION', 'Keep at least one highlight area.');
      }
      patch.rects = rects;
    }
  }

  if (Object.keys(patch).length === 0) {
    return { annotation: publicAnnotation(existing) };
  }
  const updated = await deps.repository.updateAnnotation(existing.id, patch);
  if (!updated) {
    throw new ReaderError(404, 'ANNOTATION_NOT_FOUND', 'That annotation was not found.');
  }
  return { annotation: publicAnnotation(updated) };
}

export async function deleteReaderAnnotation(
  input: { userId: string; id: unknown },
  deps: ReaderDeps,
): Promise<{ deleted: true; id: string }> {
  const userId = requireUserId(input.userId);
  const existing = await loadOwnedAnnotation(userId, input.id, deps);
  await deps.repository.deleteAnnotation(existing.id);
  return { deleted: true, id: existing.id };
}
