/** Shared contracts for the read-only PDF reader pipeline. */

export type ReaderVariant = 'page' | 'thumb';
export type ReaderDocStatus = 'ready' | 'failed';

export interface ReaderPageMeta {
  page: number;
  /** Page size in PDF points (1/72 inch), from the PDF's own page box. */
  width: number;
  height: number;
}

/**
 * One entry in the PDF's own table of contents.
 * `page` is 1-based, or null for a bookmark that only carries a link outside the document
 * (kept when it groups children so the tree stays readable).
 */
export interface ReaderOutlineItem {
  title: string;
  page: number | null;
  children: ReaderOutlineItem[];
}

export interface ReaderPageText {
  page: number;
  text: string;
}

export type ReaderAnnotationKind = 'highlight' | 'note' | 'bookmark';
export type ReaderAnnotationColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

/** Highlight rectangle normalized to 0..1 relative to the page image's top-left corner. */
export interface ReaderRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ReaderAnnotationRow {
  id: string;
  userId: string;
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

export interface CreateReaderAnnotationInput {
  userId: string;
  productId: string;
  kind: ReaderAnnotationKind;
  page: number;
  color: string;
  note: string;
  quote: string;
  rects: ReaderRect[];
}

export interface UpdateReaderAnnotationInput {
  color?: string;
  note?: string;
  quote?: string;
  rects?: ReaderRect[];
}

export interface ReaderProductRow {
  id: string;
  creatorUid: string;
  title: string;
  status: string;
  deliveryMode: string;
  readOnlySince: string | null;
  productType: string | null;
}

export interface ReaderFileRow {
  id: string;
  productId: string;
  storagePath: string;
  fileName: string;
  mimeType: string | null;
}

export interface ReaderPurchaseRow {
  id: string;
  createdAt: string | null;
}

export interface ReaderDocRow {
  productId: string;
  sourcePath: string;
  version: string;
  pageCount: number;
  pages: ReaderPageMeta[];
  title: string | null;
  author: string | null;
  outline: ReaderOutlineItem[];
  searchIndexed: boolean;
  status: ReaderDocStatus;
  error: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface SaveReaderDocInput {
  productId: string;
  sourcePath: string;
  version: string;
  pageCount: number;
  pages: ReaderPageMeta[];
  title: string | null;
  author: string | null;
  outline: ReaderOutlineItem[];
  searchIndexed: boolean;
  status: ReaderDocStatus;
  error: string | null;
}

export interface ReaderProgressRow {
  userId: string;
  productId: string;
  page: number;
  percent: number;
  updatedAt: string | null;
}

export interface ReaderRepository {
  getProduct(productId: string): Promise<ReaderProductRow | null>;
  getFirstFile(productId: string): Promise<ReaderFileRow | null>;
  getPurchase(userId: string, productId: string): Promise<ReaderPurchaseRow | null>;
  getDoc(productId: string): Promise<ReaderDocRow | null>;
  saveDoc(input: SaveReaderDocInput): Promise<ReaderDocRow>;
  getPageTexts(productId: string): Promise<ReaderPageText[]>;
  replacePageTexts(productId: string, pages: ReaderPageText[]): Promise<void>;
  getProgress(userId: string, productId: string): Promise<ReaderProgressRow | null>;
  saveProgress(
    userId: string,
    productId: string,
    page: number,
    percent: number,
  ): Promise<ReaderProgressRow>;
  listAnnotations(userId: string, productId: string): Promise<ReaderAnnotationRow[]>;
  getAnnotation(id: string): Promise<ReaderAnnotationRow | null>;
  getBookmark(userId: string, productId: string, page: number): Promise<ReaderAnnotationRow | null>;
  createAnnotation(input: CreateReaderAnnotationInput): Promise<ReaderAnnotationRow>;
  updateAnnotation(
    id: string,
    patch: UpdateReaderAnnotationInput,
  ): Promise<ReaderAnnotationRow | null>;
  deleteAnnotation(id: string): Promise<void>;
}

export interface ReaderStorage {
  /** Reads the original uploaded PDF from `private_products` (or legacy Firebase storage). */
  downloadSource(storagePath: string): Promise<Buffer>;
  /** Reads a cached WebP from the private `reader_assets` bucket, or null when absent. */
  downloadAsset(path: string): Promise<Buffer | null>;
  uploadAsset(path: string, data: Buffer, contentType: string): Promise<void>;
}

export interface PdfInspection {
  pageCount: number;
  pages: ReaderPageMeta[];
  title: string | null;
  author: string | null;
  outline: ReaderOutlineItem[];
  /** Extracted page text, index 0 = page 1. Empty string for image-only pages. */
  pageTexts: string[];
}

export interface PdfRenderOptions {
  /** Longest edge of the rendered image in pixels. */
  maxEdge: number;
  /** WebP quality (1–100). */
  quality: number;
}

export interface RenderedPage {
  buffer: Buffer;
  width: number;
  height: number;
  contentType: string;
}

export interface PdfEngine {
  inspect(bytes: Buffer): Promise<PdfInspection>;
  renderPage(bytes: Buffer, pageNumber: number, options: PdfRenderOptions): Promise<RenderedPage>;
}

export interface ReaderDeps {
  repository: ReaderRepository;
  storage: ReaderStorage;
  pdf: PdfEngine;
}
