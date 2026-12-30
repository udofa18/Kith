import { beforeEach, describe, expect, it } from 'vitest';
import {
  handleReaderAnnotationCreate,
  handleReaderAnnotationDelete,
  handleReaderAnnotations,
  handleReaderAnnotationUpdate,
  handleReaderBook,
  handleReaderInfo,
  handleReaderPage,
  handleReaderPrepare,
  handleReaderProgress,
  handleReaderSearch,
  handleReaderValidate,
  type ReaderHandlerDeps,
} from '../api/_lib/reader/handlers';
import { ReaderError } from '../api/_lib/reader/errors';
import { isPrivatePathOwnedBy, parsePrivateStoragePath } from '../api/_lib/reader/paths';
import {
  ANNOTATION_COLORS,
  createReaderAnnotation,
  deleteReaderAnnotation,
  getReaderBook,
  getReaderInfo,
  getReaderPage,
  listReaderAnnotations,
  PAGE_IMAGE_OPTIONS,
  prepareReaderPdf,
  readerAssetPath,
  readerVersion,
  saveReaderProgress,
  searchReader,
  THUMB_IMAGE_OPTIONS,
  updateReaderAnnotation,
  validateReaderPdf,
} from '../api/_lib/reader/service';
import type {
  CreateReaderAnnotationInput,
  PdfEngine,
  PdfInspection,
  PdfRenderOptions,
  ReaderAnnotationRow,
  ReaderDocRow,
  ReaderFileRow,
  ReaderOutlineItem,
  ReaderPageMeta,
  ReaderPageText,
  ReaderProductRow,
  ReaderProgressRow,
  ReaderPurchaseRow,
  ReaderRepository,
  ReaderStorage,
  SaveReaderDocInput,
  UpdateReaderAnnotationInput,
} from '../api/_lib/reader/types';

const OWNER = 'owner-1';
const BUYER = 'buyer-1';
const STRANGER = 'stranger-1';
const PRODUCT_ID = 'prod-1';
const FILE_ID = 'file-1';
const STORAGE_PATH = `supabase://private_products/${OWNER}/book.pdf`;
const CUTOFF = '2026-12-29T10:00:00.000Z';
const BEFORE = '2026-12-29T09:00:00.000Z';
const AFTER = '2026-12-29T11:00:00.000Z';

const PAGES: ReaderPageMeta[] = [
  { page: 1, width: 612, height: 792 },
  { page: 2, width: 612, height: 792 },
  { page: 3, width: 595, height: 842 },
];

function cloneOutline(items: ReaderOutlineItem[]): ReaderOutlineItem[] {
  return items.map((item) => ({ ...item, children: cloneOutline(item.children) }));
}

function cloneAnnotation(row: ReaderAnnotationRow): ReaderAnnotationRow {
  return { ...row, rects: row.rects.map((rect) => ({ ...rect })) };
}

class MemoryRepository implements ReaderRepository {
  products = new Map<string, ReaderProductRow>();
  files = new Map<string, ReaderFileRow>();
  purchases: Array<{ userId: string; productId: string; row: ReaderPurchaseRow }> = [];
  docs = new Map<string, ReaderDocRow>();
  progress = new Map<string, ReaderProgressRow>();
  pageTexts = new Map<string, ReaderPageText[]>();
  annotations = new Map<string, ReaderAnnotationRow>();
  annotationSeq = 0;
  replacePageTextCalls = 0;
  saveDocCalls = 0;
  getDocCalls = 0;

  addPurchase(userId: string, productId: string, createdAt: string | null) {
    this.purchases.push({ userId, productId, row: { id: `p-${userId}`, createdAt } });
  }

  async getProduct(productId: string) {
    const row = this.products.get(productId);
    return row ? { ...row } : null;
  }

  async getFirstFile(productId: string) {
    for (const file of this.files.values()) {
      if (file.productId === productId) return { ...file };
    }
    return null;
  }

  async getPurchase(userId: string, productId: string) {
    const match = this.purchases.find((p) => p.userId === userId && p.productId === productId);
    return match ? { ...match.row } : null;
  }

  async getDoc(productId: string) {
    this.getDocCalls += 1;
    const row = this.docs.get(productId);
    if (!row) return null;
    return {
      ...row,
      pages: row.pages.map((page) => ({ ...page })),
      outline: cloneOutline(row.outline),
    };
  }

  async saveDoc(input: SaveReaderDocInput) {
    this.saveDocCalls += 1;
    const now = new Date().toISOString();
    const row: ReaderDocRow = {
      ...input,
      pages: input.pages.map((page) => ({ ...page })),
      outline: cloneOutline(input.outline),
      createdAt: this.docs.get(input.productId)?.createdAt ?? now,
      updatedAt: now,
    };
    this.docs.set(input.productId, row);
    return {
      ...row,
      pages: row.pages.map((page) => ({ ...page })),
      outline: cloneOutline(row.outline),
    };
  }

  async getPageTexts(productId: string) {
    return (this.pageTexts.get(productId) ?? [])
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.page - b.page);
  }

  async replacePageTexts(productId: string, pages: ReaderPageText[]) {
    this.replacePageTextCalls += 1;
    this.pageTexts.set(productId, pages.map((entry) => ({ ...entry })));
  }

  async getProgress(userId: string, productId: string) {
    const row = this.progress.get(`${userId}:${productId}`);
    return row ? { ...row } : null;
  }

  async saveProgress(userId: string, productId: string, page: number, percent: number) {
    const row: ReaderProgressRow = {
      userId,
      productId,
      page,
      percent,
      updatedAt: new Date().toISOString(),
    };
    this.progress.set(`${userId}:${productId}`, row);
    return { ...row };
  }

  async listAnnotations(userId: string, productId: string) {
    return [...this.annotations.values()]
      .filter((row) => row.userId === userId && row.productId === productId)
      .sort(
        (a, b) =>
          a.page - b.page ||
          (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
          a.id.localeCompare(b.id),
      )
      .map(cloneAnnotation);
  }

  async getAnnotation(id: string) {
    const row = this.annotations.get(id);
    return row ? cloneAnnotation(row) : null;
  }

  async getBookmark(userId: string, productId: string, page: number) {
    for (const row of this.annotations.values()) {
      if (
        row.userId === userId &&
        row.productId === productId &&
        row.page === page &&
        row.kind === 'bookmark'
      ) {
        return cloneAnnotation(row);
      }
    }
    return null;
  }

  async createAnnotation(input: CreateReaderAnnotationInput) {
    this.annotationSeq += 1;
    const now = new Date().toISOString();
    const row: ReaderAnnotationRow = {
      id: `00000000-0000-4000-8000-${String(this.annotationSeq).padStart(12, '0')}`,
      ...input,
      rects: input.rects.map((rect) => ({ ...rect })),
      createdAt: now,
      updatedAt: now,
    };
    this.annotations.set(row.id, row);
    return cloneAnnotation(row);
  }

  async updateAnnotation(id: string, patch: UpdateReaderAnnotationInput) {
    const row = this.annotations.get(id);
    if (!row) return null;
    const next: ReaderAnnotationRow = {
      ...row,
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.quote !== undefined ? { quote: patch.quote } : {}),
      ...(patch.rects !== undefined
        ? { rects: patch.rects.map((rect) => ({ ...rect })) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.annotations.set(id, next);
    return cloneAnnotation(next);
  }

  async deleteAnnotation(id: string) {
    this.annotations.delete(id);
  }
}

class MemoryStorage implements ReaderStorage {
  sources = new Map<string, Buffer>();
  assets = new Map<string, Buffer>();
  sourceDownloads = 0;
  assetDownloads = 0;
  assetUploads = 0;
  failUploads = false;
  missingSource = false;

  async downloadSource(storagePath: string) {
    this.sourceDownloads += 1;
    if (this.missingSource) throw new ReaderError(404, 'FILE_NOT_FOUND', 'Missing source');
    const bytes = this.sources.get(storagePath);
    if (!bytes) throw new ReaderError(404, 'FILE_NOT_FOUND', 'Missing source');
    return bytes;
  }

  async downloadAsset(path: string) {
    this.assetDownloads += 1;
    return this.assets.get(path) ?? null;
  }

  async uploadAsset(path: string, data: Buffer) {
    this.assetUploads += 1;
    if (this.failUploads) throw new Error('storage unavailable');
    this.assets.set(path, data);
  }
}

class FakePdf implements PdfEngine {
  inspection: PdfInspection = {
    pageCount: 3,
    pages: PAGES,
    title: 'The Book',
    author: 'Ada',
    outline: [
      { title: 'Start', page: 1, children: [{ title: 'Birds', page: 3, children: [] }] },
      { title: 'Appendix', page: 2, children: [] },
    ],
    pageTexts: ['Welcome to the field guide.', '', 'Closing notes about birds.'],
  };
  inspectCalls = 0;
  renders: Array<{ pageNumber: number; options: PdfRenderOptions }> = [];
  inspectError: Error | null = null;

  async inspect() {
    this.inspectCalls += 1;
    if (this.inspectError) throw this.inspectError;
    return {
      ...this.inspection,
      pages: this.inspection.pages.map((page) => ({ ...page })),
      outline: cloneOutline(this.inspection.outline),
      pageTexts: [...this.inspection.pageTexts],
    };
  }

  async renderPage(_bytes: Buffer, pageNumber: number, options: PdfRenderOptions) {
    this.renders.push({ pageNumber, options: { ...options } });
    const buffer = Buffer.from(`webp:${pageNumber}:${options.maxEdge}:${options.quality}`);
    return { buffer, width: options.maxEdge, height: options.maxEdge, contentType: 'image/webp' };
  }
}

interface Harness {
  repo: MemoryRepository;
  storage: MemoryStorage;
  pdf: FakePdf;
  deps: ReaderHandlerDeps;
}

function setup(): Harness {
  const repo = new MemoryRepository();
  const storage = new MemoryStorage();
  const pdf = new FakePdf();
  repo.products.set(PRODUCT_ID, {
    id: PRODUCT_ID,
    creatorUid: OWNER,
    title: 'Field Guide',
    status: 'published',
    deliveryMode: 'read_only',
    readOnlySince: CUTOFF,
    productType: 'ebook',
  });
  repo.files.set(FILE_ID, {
    id: FILE_ID,
    productId: PRODUCT_ID,
    storagePath: STORAGE_PATH,
    fileName: 'field-guide.pdf',
    mimeType: 'application/pdf',
  });
  storage.sources.set(STORAGE_PATH, Buffer.from('%PDF-1.7 fake'));
  const deps: ReaderHandlerDeps = { repository: repo, storage, pdf };
  return { repo, storage, pdf, deps };
}

async function expectReaderError(promise: Promise<unknown>, status: number, code: string) {
  const error = await promise.then(
    () => {
      throw new Error(`Expected ReaderError ${status} ${code}`);
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ReaderError);
  expect((error as ReaderError).status).toBe(status);
  expect((error as ReaderError).code).toBe(code);
}

describe('private storage paths', () => {
  it('parses current supabase paths and legacy firebase paths only', () => {
    expect(parsePrivateStoragePath('supabase://private_products/user-1/a.pdf')).toEqual({
      backend: 'supabase',
      bucket: 'private_products',
      key: 'user-1/a.pdf',
    });
    expect(parsePrivateStoragePath('private_products/user-1/a.pdf')).toEqual({
      backend: 'firebase',
      path: 'private_products/user-1/a.pdf',
    });
    expect(parsePrivateStoragePath('supabase://previews/user-1/a.png')).toBeNull();
    expect(parsePrivateStoragePath('https://example.com/a.pdf')).toBeNull();
    expect(parsePrivateStoragePath('private_products/other/a.pdf')).not.toBeNull();
    expect(parsePrivateStoragePath('')).toBeNull();
  });

  it('only accepts files under the caller own folder and rejects traversal', () => {
    expect(isPrivatePathOwnedBy('supabase://private_products/user-1/a.pdf', 'user-1')).toBe(true);
    expect(isPrivatePathOwnedBy('private_products/user-1/a.pdf', 'user-1')).toBe(true);
    expect(isPrivatePathOwnedBy('supabase://private_products/user-2/a.pdf', 'user-1')).toBe(false);
    expect(isPrivatePathOwnedBy('supabase://private_products/user-10/a.pdf', 'user-1')).toBe(false);
    expect(isPrivatePathOwnedBy('supabase://private_products/user-1/../user-2/a.pdf', 'user-1')).toBe(false);
    expect(isPrivatePathOwnedBy('private_products/user-1/../user-2/a.pdf', 'user-1')).toBe(false);
    expect(isPrivatePathOwnedBy('private_products/user-1/a.pdf', '')).toBe(false);
    expect(isPrivatePathOwnedBy('private_products/a.pdf', 'user-1')).toBe(false);
  });
});

describe('readerVersion and asset paths', () => {
  it('derives a stable 24-char version from file id + storage path', () => {
    const version = readerVersion(FILE_ID, STORAGE_PATH);
    expect(version).toMatch(/^[0-9a-f]{24}$/);
    expect(readerVersion(FILE_ID, STORAGE_PATH)).toBe(version);
    expect(readerVersion(FILE_ID, `${STORAGE_PATH}?v=2`)).not.toBe(version);
    expect(readerVersion('file-2', STORAGE_PATH)).not.toBe(version);
  });

  it('builds reader_assets paths by product, version, variant and page', () => {
    expect(readerAssetPath(PRODUCT_ID, 'abc123', 'thumb', 4)).toBe('prod-1/abc123/thumb-4.webp');
  });
});

describe('validateReaderPdf', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('requires an authenticated user and a file url', async () => {
    await expectReaderError(validateReaderPdf({ userId: '', fileUrl: STORAGE_PATH }, h.deps), 401, 'UNAUTHORIZED');
    await expectReaderError(validateReaderPdf({ userId: OWNER, fileUrl: '   ' }, h.deps), 400, 'FILE_REQUIRED');
  });

  it('rejects files outside the caller own folder without reading storage', async () => {
    await expectReaderError(
      validateReaderPdf({ userId: OWNER, fileUrl: `supabase://private_products/${BUYER}/book.pdf` }, h.deps),
      403,
      'FILE_NOT_OWNED',
    );
    await expectReaderError(
      validateReaderPdf({ userId: OWNER, fileUrl: `supabase://private_products/${OWNER}/../${BUYER}/book.pdf` }, h.deps),
      403,
      'FILE_NOT_OWNED',
    );
    expect(h.storage.sourceDownloads).toBe(0);
    expect(h.pdf.inspectCalls).toBe(0);
  });

  it('inspects a PDF in the caller folder and returns page count and metadata', async () => {
    const result = await validateReaderPdf({ userId: OWNER, fileUrl: STORAGE_PATH }, h.deps);
    expect(result).toEqual({ ok: true, pageCount: 3, title: 'The Book', author: 'Ada' });
    expect(h.pdf.inspectCalls).toBe(1);
  });

  it('accepts legacy firebase paths in the caller folder', async () => {
    const legacy = `private_products/${OWNER}/legacy.pdf`;
    h.storage.sources.set(legacy, Buffer.from('%PDF-1.4'));
    const result = await validateReaderPdf({ userId: OWNER, fileUrl: legacy }, h.deps);
    expect(result.pageCount).toBe(3);
  });

  it('maps inspect failures to INVALID_PDF', async () => {
    h.pdf.inspectError = new Error('corrupt');
    await expectReaderError(validateReaderPdf({ userId: OWNER, fileUrl: STORAGE_PATH }, h.deps), 400, 'INVALID_PDF');
  });

  it('rejects PDFs with no pages or with mismatched page metadata', async () => {
    h.pdf.inspection = {
      pageCount: 0,
      pages: [],
      title: null,
      author: null,
      outline: [],
      pageTexts: [],
    };
    await expectReaderError(validateReaderPdf({ userId: OWNER, fileUrl: STORAGE_PATH }, h.deps), 400, 'INVALID_PDF');

    h.pdf.inspection = {
      pageCount: 2,
      pages: [PAGES[0]],
      title: null,
      author: null,
      outline: [],
      pageTexts: ['', ''],
    };
    const result = await validateReaderPdf({ userId: OWNER, fileUrl: STORAGE_PATH }, h.deps);
    expect(result.pageCount).toBe(2);
  });
});

describe('prepareReaderPdf', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('requires the product owner', async () => {
    await expectReaderError(prepareReaderPdf({ userId: '', productId: PRODUCT_ID }, h.deps), 401, 'UNAUTHORIZED');
    await expectReaderError(prepareReaderPdf({ userId: BUYER, productId: PRODUCT_ID }, h.deps), 403, 'NOT_OWNER');
    h.repo.addPurchase(BUYER, PRODUCT_ID, BEFORE);
    await expectReaderError(prepareReaderPdf({ userId: BUYER, productId: PRODUCT_ID }, h.deps), 403, 'NOT_OWNER');
    expect(h.pdf.inspectCalls).toBe(0);
  });

  it('validates the product id and existence', async () => {
    await expectReaderError(prepareReaderPdf({ userId: OWNER, productId: 'bad id!' }, h.deps), 400, 'INVALID_PRODUCT');
    await expectReaderError(prepareReaderPdf({ userId: OWNER, productId: 'missing' }, h.deps), 404, 'PRODUCT_NOT_FOUND');
  });

  it('rejects listings whose first file is not a PDF or is missing', async () => {
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, fileName: 'pack.zip', mimeType: 'application/zip' });
    await expectReaderError(prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps), 400, 'NOT_A_PDF');

    h.repo.files.clear();
    await expectReaderError(prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps), 404, 'FILE_NOT_FOUND');
  });

  it('inspects the PDF once and stores a ready doc', async () => {
    const { doc } = await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(doc).toEqual({
      productId: PRODUCT_ID,
      version: readerVersion(FILE_ID, STORAGE_PATH),
      pageCount: 3,
      pages: PAGES,
      title: 'The Book',
      author: 'Ada',
      status: 'ready',
    });
    expect(h.pdf.inspectCalls).toBe(1);
    expect(h.storage.sourceDownloads).toBe(1);
    expect(h.repo.docs.get(PRODUCT_ID)?.status).toBe('ready');
  });

  it('is idempotent for an unchanged file', async () => {
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    const second = await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(second.doc.pageCount).toBe(3);
    expect(h.pdf.inspectCalls).toBe(1);
    expect(h.storage.sourceDownloads).toBe(1);
    // First prepare writes the doc twice (before/after the page-text index); the second is a no-op.
    expect(h.repo.saveDocCalls).toBe(2);
    expect(h.repo.replacePageTextCalls).toBe(1);
    expect(h.repo.pageTexts.get(PRODUCT_ID)).toEqual([
      { page: 1, text: 'Welcome to the field guide.' },
      { page: 3, text: 'Closing notes about birds.' },
    ]);
  });

  it('re-prepares when the stored file changes (new version)', async () => {
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    const nextPath = `supabase://private_products/${OWNER}/book-v2.pdf`;
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, id: 'file-2', storagePath: nextPath });
    h.storage.sources.set(nextPath, Buffer.from('%PDF-1.7 v2'));
    h.pdf.inspection = {
      pageCount: 1,
      pages: [PAGES[0]],
      title: 'Second',
      author: null,
      outline: [],
      pageTexts: ['Second edition text'],
    };

    const { doc } = await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(doc.version).toBe(readerVersion('file-2', nextPath));
    expect(doc.pageCount).toBe(1);
    expect(doc.title).toBe('Second');
    expect(h.pdf.inspectCalls).toBe(2);
  });

  it('records a failed row when inspection fails, then retries on the next call', async () => {
    h.pdf.inspectError = new Error('corrupt pdf');
    await expectReaderError(prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps), 500, 'PREPARE_FAILED');
    const failed = h.repo.docs.get(PRODUCT_ID);
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toContain('corrupt pdf');

    h.pdf.inspectError = null;
    const { doc } = await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(doc.status).toBe('ready');
    expect(h.pdf.inspectCalls).toBe(2);
    expect(h.repo.docs.get(PRODUCT_ID)?.error).toBeNull();
  });

  it('does not treat a stored doc with the wrong page list or old version as current', async () => {
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    const stored = h.repo.docs.get(PRODUCT_ID)!;
    h.repo.docs.set(PRODUCT_ID, { ...stored, pages: stored.pages.slice(0, 1) });
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(h.pdf.inspectCalls).toBe(2);

    h.repo.docs.set(PRODUCT_ID, { ...stored, version: 'stale' });
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(h.pdf.inspectCalls).toBe(3);
  });
});

describe('getReaderInfo', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
  });

  it('shows guest capabilities for a published read-only PDF', async () => {
    const info = await getReaderInfo({ productId: PRODUCT_ID }, h.deps);
    expect(info).toEqual({
      productId: PRODUCT_ID,
      title: 'Field Guide',
      isPdf: true,
      deliveryMode: 'read_only',
      fileAvailable: true,
      prepared: true,
      pageCount: 3,
      isOwner: false,
      owned: false,
      canRead: false,
      canDownload: false,
    });
  });

  it('gives the owner read and download access', async () => {
    const info = await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(info.isOwner).toBe(true);
    expect(info.owned).toBe(true);
    expect(info.canRead).toBe(true);
    expect(info.canDownload).toBe(true);
  });

  it('lets a read-only buyer read but not download; grandfathered buyers keep download', async () => {
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    const buyer = await getReaderInfo({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(buyer.owned).toBe(true);
    expect(buyer.canRead).toBe(true);
    expect(buyer.canDownload).toBe(false);

    const oldBuyer = 'old-buyer';
    h.repo.addPurchase(oldBuyer, PRODUCT_ID, BEFORE);
    const grandfathered = await getReaderInfo({ userId: oldBuyer, productId: PRODUCT_ID }, h.deps);
    expect(grandfathered.canRead).toBe(true);
    expect(grandfathered.canDownload).toBe(true);
  });

  it('hides non-published listings from guests and strangers but shows them to buyers', async () => {
    h.repo.products.set(PRODUCT_ID, { ...h.repo.products.get(PRODUCT_ID)!, status: 'draft' });
    await expectReaderError(getReaderInfo({ productId: PRODUCT_ID }, h.deps), 404, 'PRODUCT_NOT_FOUND');
    await expectReaderError(getReaderInfo({ userId: STRANGER, productId: PRODUCT_ID }, h.deps), 404, 'PRODUCT_NOT_FOUND');
    expect((await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps)).pageCount).toBe(3);

    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    const buyer = await getReaderInfo({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(buyer.owned).toBe(true);
    expect(buyer.pageCount).toBe(3);
  });

  it('reports non-PDF files as not readable and not prepared', async () => {
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, fileName: 'pack.zip', mimeType: 'application/zip' });
    const info = await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(info.isPdf).toBe(false);
    expect(info.prepared).toBe(false);
    expect(info.pageCount).toBe(0);
    expect(info.canRead).toBe(false);
    // Owners can still download their own non-PDF uploads.
    expect(info.canDownload).toBe(true);
  });

  it('reports prepared=false when the file changed after preparation', async () => {
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, storagePath: `${STORAGE_PATH}.v2` });
    const info = await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(info.prepared).toBe(false);
    expect(info.pageCount).toBe(0);
  });

  it('treats legacy rows without delivery_mode as download', async () => {
    h.repo.products.set(PRODUCT_ID, { ...h.repo.products.get(PRODUCT_ID)!, deliveryMode: 'download', readOnlySince: null });
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    const info = await getReaderInfo({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(info.deliveryMode).toBe('download');
    expect(info.canDownload).toBe(true);
  });
});

describe('getReaderBook', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('requires sign-in and purchase/ownership', async () => {
    await expectReaderError(getReaderBook({ userId: '', productId: PRODUCT_ID }, h.deps), 401, 'UNAUTHORIZED');
    await expectReaderError(getReaderBook({ userId: STRANGER, productId: PRODUCT_ID }, h.deps), 403, 'PURCHASE_REQUIRED');
    expect(h.pdf.inspectCalls).toBe(0);
    expect(h.storage.sourceDownloads).toBe(0);
  });

  it('lazily prepares the PDF on first open and reports canDownload=false for read-only buyers', async () => {
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    const book = await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(book.productId).toBe(PRODUCT_ID);
    expect(book.title).toBe('Field Guide');
    expect(book.deliveryMode).toBe('read_only');
    expect(book.canDownload).toBe(false);
    expect(book.doc.pageCount).toBe(3);
    expect(book.doc.pages).toEqual(PAGES);
    expect(book.progress).toBeNull();
    expect(h.pdf.inspectCalls).toBe(1);
  });

  it('lets the owner open an unpublished listing and keeps their download right', async () => {
    h.repo.products.set(PRODUCT_ID, { ...h.repo.products.get(PRODUCT_ID)!, status: 'draft' });
    const book = await getReaderBook({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(book.canDownload).toBe(true);
  });

  it('returns resumed progress and clamps stale page numbers to the current page count', async () => {
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    await h.repo.saveProgress(BUYER, PRODUCT_ID, 2, 66.67);
    let book = await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(book.progress).toMatchObject({ page: 2, percent: 66.67 });

    await h.repo.saveProgress(BUYER, PRODUCT_ID, 99, 100);
    book = await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(book.progress?.page).toBe(3);
    expect(book.progress?.percent).toBe(100);
  });

  it('surfaces prepare failures while leaving a failed row', async () => {
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    h.storage.missingSource = true;
    await expectReaderError(getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps), 404, 'FILE_NOT_FOUND');
    expect(h.repo.docs.get(PRODUCT_ID)?.status).toBe('failed');
  });

  it('rejects non-PDF listings', async () => {
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, fileName: 'pack.zip', mimeType: 'application/zip' });
    await expectReaderError(getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps), 400, 'NOT_A_PDF');
  });
});

describe('getReaderPage', () => {
  let h: Harness;
  let version: string;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    h.storage.sourceDownloads = 0;
    h.storage.assetDownloads = 0;
    h.storage.assetUploads = 0;
    version = readerVersion(FILE_ID, STORAGE_PATH);
  });

  it('requires sign-in, purchase access and a valid page/variant', async () => {
    await expectReaderError(getReaderPage({ userId: '', productId: PRODUCT_ID, page: 1 }, h.deps), 401, 'UNAUTHORIZED');
    await expectReaderError(getReaderPage({ userId: STRANGER, productId: PRODUCT_ID, page: 1 }, h.deps), 403, 'PURCHASE_REQUIRED');
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 0 }, h.deps), 400, 'INVALID_PAGE');
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 'abc' }, h.deps), 400, 'INVALID_PAGE');
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1.5 }, h.deps), 400, 'INVALID_PAGE');
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: undefined }, h.deps), 400, 'INVALID_PAGE');
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1, variant: 'huge' }, h.deps), 400, 'INVALID_VARIANT');
    expect(h.storage.sourceDownloads).toBe(0);
    expect(h.pdf.renders).toHaveLength(0);
  });

  it('returns PAGE_NOT_FOUND for pages past the document', async () => {
    await expectReaderError(getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 4 }, h.deps), 404, 'PAGE_NOT_FOUND');
    expect(h.storage.sourceDownloads).toBe(0);
    expect(h.pdf.renders).toHaveLength(0);
  });

  it('renders a missing page with page options, caches it, and serves later hits from cache', async () => {
    const first = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 2 }, h.deps);
    expect(first.contentType).toBe('image/webp');
    expect(first.cached).toBe(false);
    expect(first.image.toString()).toBe('webp:2:1600:82');
    expect(h.pdf.renders).toEqual([{ pageNumber: 2, options: PAGE_IMAGE_OPTIONS }]);
    const expectedPath = readerAssetPath(PRODUCT_ID, version, 'page', 2);
    expect(h.storage.assets.get(expectedPath)?.toString()).toBe('webp:2:1600:82');
    expect(h.storage.assetUploads).toBe(1);
    expect(h.storage.sourceDownloads).toBe(1);

    const second = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: '2' }, h.deps);
    expect(second.cached).toBe(true);
    expect(second.image.toString()).toBe('webp:2:1600:82');
    expect(h.pdf.renders).toHaveLength(1);
    expect(h.storage.sourceDownloads).toBe(1);
    expect(h.storage.assetUploads).toBe(1);
  });

  it('renders thumbnails with thumbnail options into the thumb namespace', async () => {
    const thumb = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1, variant: 'thumb' }, h.deps);
    expect(thumb.image.toString()).toBe('webp:1:280:72');
    expect(h.pdf.renders).toEqual([{ pageNumber: 1, options: THUMB_IMAGE_OPTIONS }]);
    expect(h.storage.assets.has(readerAssetPath(PRODUCT_ID, version, 'thumb', 1))).toBe(true);
    expect(h.storage.assets.has(readerAssetPath(PRODUCT_ID, version, 'page', 1))).toBe(false);
  });

  it('still returns the page when caching fails', async () => {
    h.storage.failUploads = true;
    const page = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    expect(page.image.toString()).toBe('webp:1:1600:82');
    expect(page.cached).toBe(false);
    const again = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    expect(again.cached).toBe(false);
    expect(h.pdf.renders).toHaveLength(2);
  });

  it('lets the owner render pages and lazily prepares when no doc exists', async () => {
    h.repo.docs.clear();
    h.pdf.renders = [];
    const page = await getReaderPage({ userId: OWNER, productId: PRODUCT_ID, page: 3 }, h.deps);
    expect(page.image.toString()).toBe('webp:3:1600:82');
    expect(h.repo.docs.get(PRODUCT_ID)?.status).toBe('ready');
  });

  it('uses a new cache namespace after the source file changes', async () => {
    await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    const nextPath = `supabase://private_products/${OWNER}/book-v2.pdf`;
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, storagePath: nextPath });
    h.storage.sources.set(nextPath, Buffer.from('%PDF-1.7 v2'));
    h.pdf.inspection = {
      pageCount: 1,
      pages: [PAGES[0]],
      title: 'V2',
      author: null,
      outline: [],
      pageTexts: ['Version two'],
    };

    const page = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    expect(page.cached).toBe(false);
    const nextVersion = readerVersion(FILE_ID, nextPath);
    expect(h.storage.assets.has(readerAssetPath(PRODUCT_ID, nextVersion, 'page', 1))).toBe(true);
    expect(h.storage.assets.has(readerAssetPath(PRODUCT_ID, version, 'page', 1))).toBe(true);
    expect(h.pdf.renders).toHaveLength(2);
  });
});

describe('saveReaderProgress', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
  });

  it('requires sign-in and reader access', async () => {
    await expectReaderError(saveReaderProgress({ userId: '', productId: PRODUCT_ID, page: 1 }, h.deps), 401, 'UNAUTHORIZED');
    await expectReaderError(saveReaderProgress({ userId: STRANGER, productId: PRODUCT_ID, page: 1 }, h.deps), 403, 'PURCHASE_REQUIRED');
    await expectReaderError(saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 0 }, h.deps), 400, 'INVALID_PAGE');
    await expectReaderError(saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 1.2 }, h.deps), 400, 'INVALID_PAGE');
    expect(h.repo.progress.size).toBe(0);
  });

  it('clamps pages to the document and stores rounded percent', async () => {
    const first = await saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 99 }, h.deps);
    expect(first.progress.page).toBe(3);
    expect(first.progress.percent).toBe(100);
    expect(first.progress.updatedAt).toBeTruthy();

    const mid = await saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    expect(mid.progress.page).toBe(1);
    expect(mid.progress.percent).toBe(33.33);

    const two = await saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 2 }, h.deps);
    expect(two.progress.percent).toBe(66.67);
    expect(h.repo.progress.get(`${BUYER}:${PRODUCT_ID}`)?.page).toBe(2);
  });

  it('rejects pages below 1 instead of clamping up', async () => {
    await expectReaderError(saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: -3 }, h.deps), 400, 'INVALID_PAGE');
  });

  it('keeps progress per user', async () => {
    h.repo.addPurchase('other-buyer', PRODUCT_ID, AFTER);
    await saveReaderProgress({ userId: BUYER, productId: PRODUCT_ID, page: 2 }, h.deps);
    const other = await getReaderBook({ userId: 'other-buyer', productId: PRODUCT_ID }, h.deps);
    expect(other.progress).toBeNull();
  });
});

describe('reader HTTP handlers', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
    h.deps.resolveUid = async (authorization?: string) => {
      if (authorization === `Bearer ${OWNER}`) return OWNER;
      if (authorization === `Bearer ${BUYER}`) return BUYER;
      return null;
    };
    h.repo.addPurchase('buyer-1', PRODUCT_ID, AFTER);
  });

  it('maps missing or invalid auth to 401 for private routes', async () => {
    for (const result of [
      await handleReaderValidate({ fileUrl: STORAGE_PATH }, undefined, h.deps),
      await handleReaderPrepare({ productId: PRODUCT_ID }, 'Bearer nope', h.deps),
      await handleReaderBook(PRODUCT_ID, undefined, h.deps),
      await handleReaderPage({ productId: PRODUCT_ID, page: '1' }, undefined, h.deps),
      await handleReaderProgress({ productId: PRODUCT_ID, page: 1 }, undefined, h.deps),
    ]) {
      expect(result).toMatchObject({ status: 401, body: { code: 'UNAUTHORIZED' } });
    }
  });

  it('validate and prepare return JSON shaped for the client', async () => {
    const validated = await handleReaderValidate({ fileUrl: STORAGE_PATH }, `Bearer ${OWNER}`, h.deps);
    expect(validated).toEqual({
      status: 200,
      body: { ok: true, pageCount: 3, title: 'The Book', author: 'Ada' },
    });

    const prepared = await handleReaderPrepare({ productId: PRODUCT_ID }, `Bearer ${OWNER}`, h.deps);
    expect(prepared.status).toBe(200);
    expect(prepared.body.prepared).toBe(true);
    expect((prepared.body.doc as { pageCount: number }).pageCount).toBe(3);
  });

  it('info works for guests and signed-in users', async () => {
    const guest = await handleReaderInfo(PRODUCT_ID, undefined, h.deps);
    expect(guest.status).toBe(200);
    expect(guest.body.canRead).toBe(false);

    const buyer = await handleReaderInfo(PRODUCT_ID, `Bearer ${BUYER}`, h.deps);
    expect(buyer.status).toBe(200);
    expect(buyer.body.canRead).toBe(true);
    expect(buyer.body.canDownload).toBe(false);
  });

  it('book and progress return expected JSON', async () => {
    const book = await handleReaderBook(PRODUCT_ID, `Bearer ${BUYER}`, h.deps);
    expect(book.status).toBe(200);
    expect((book.body.doc as { pageCount: number }).pageCount).toBe(3);
    expect(book.body.canDownload).toBe(false);

    const progress = await handleReaderProgress({ productId: PRODUCT_ID, page: 2 }, `Bearer ${BUYER}`, h.deps);
    expect(progress.status).toBe(200);
    expect(progress.body).toMatchObject({ progress: { page: 2, percent: 66.67 } });
  });

  it('page returns raw image bytes on success and JSON errors otherwise', async () => {
    const { handleReaderPage: pageHandler } = await import('../api/_lib/reader/handlers');
    const ok = await pageHandler({ productId: PRODUCT_ID, page: '2', variant: 'page' }, `Bearer ${BUYER}`, h.deps);
    expect(ok).toMatchObject({ status: 200, contentType: 'image/webp', cached: false });
    expect('image' in ok && Buffer.isBuffer(ok.image)).toBe(true);
    if ('image' in ok) expect(ok.image.toString()).toBe('webp:2:1600:82');

    const denied = await pageHandler({ productId: PRODUCT_ID, page: '2' }, undefined, h.deps);
    expect(denied).toEqual({ status: 401, body: { error: 'Sign in required', code: 'UNAUTHORIZED' } });

    const missing = await pageHandler({ productId: PRODUCT_ID, page: '9' }, `Bearer ${BUYER}`, h.deps);
    expect(missing).toMatchObject({ status: 404, body: { code: 'PAGE_NOT_FOUND' } });
  });

  it('maps unexpected errors to a generic 500 without leaking details', async () => {
    h.repo.getProduct = async () => {
      throw new Error('database password leaked');
    };
    const result = await handleReaderInfo(PRODUCT_ID, undefined, h.deps);
    expect(result).toEqual({
      status: 500,
      body: { error: 'Reader request failed. Please try again.', code: 'READER_FAILED' },
    });
  });
});

describe('reader Phase 2: outline and lazy search indexing', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
  });

  it('returns the stored outline when opening a book', async () => {
    const book = await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(book.outline).toEqual([
      { title: 'Start', page: 1, children: [{ title: 'Birds', page: 3, children: [] }] },
      { title: 'Appendix', page: 2, children: [] },
    ]);
  });

  it('treats a Phase 1 doc without search_indexed as not yet prepared without losing assets', async () => {
    const stored = h.repo.docs.get(PRODUCT_ID)!;
    h.repo.docs.set(PRODUCT_ID, { ...stored, searchIndexed: false, outline: [] });
    h.repo.pageTexts.set(PRODUCT_ID, []);

    const info = await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(info.prepared).toBe(false);
    expect(info.pageCount).toBe(0);

    // Opening the book re-indexes lazily, keeping the same version so cached page images stay valid.
    const book = await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(book.doc.version).toBe(readerVersion(FILE_ID, STORAGE_PATH));
    expect(book.outline).toHaveLength(2);
    expect(h.repo.docs.get(PRODUCT_ID)?.searchIndexed).toBe(true);
    expect(h.repo.pageTexts.get(PRODUCT_ID)).toHaveLength(2);
    expect(h.pdf.inspectCalls).toBe(2);

    const infoAfter = await getReaderInfo({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    expect(infoAfter.prepared).toBe(true);
    await getReaderBook({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(h.pdf.inspectCalls).toBe(2);
  });

  it('clears stale page text when a later prepare fails', async () => {
    // Mark the stored doc stale so the next prepare re-inspects and fails.
    const stored = h.repo.docs.get(PRODUCT_ID)!;
    h.repo.docs.set(PRODUCT_ID, { ...stored, searchIndexed: false });
    h.pdf.inspectError = new Error('corrupt');
    await expectReaderError(
      prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps),
      500,
      'PREPARE_FAILED',
    );
    expect(h.repo.pageTexts.get(PRODUCT_ID)).toEqual([]);
    expect(h.repo.docs.get(PRODUCT_ID)?.searchIndexed).toBe(false);
    expect(h.repo.docs.get(PRODUCT_ID)?.outline).toEqual([]);
  });

  it('keeps Phase 1 book behavior intact when re-indexing', async () => {
    const stored = h.repo.docs.get(PRODUCT_ID)!;
    h.repo.docs.set(PRODUCT_ID, { ...stored, searchIndexed: false });
    h.storage.sourceDownloads = 0;
    const page = await getReaderPage({ userId: BUYER, productId: PRODUCT_ID, page: 1 }, h.deps);
    expect(page.image.toString()).toBe('webp:1:1600:82');
    // One download to re-index the PDF and one to render the uncached page image.
    expect(h.storage.sourceDownloads).toBe(2);
    expect(h.repo.docs.get(PRODUCT_ID)?.searchIndexed).toBe(true);
  });
});

describe('searchReader', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
  });

  it('finds case-insensitive matches and returns page counts and snippets', async () => {
    const result = await searchReader({ userId: BUYER, productId: PRODUCT_ID, query: 'BIRDS' }, h.deps);
    expect(result.query).toBe('BIRDS');
    expect(result.totalPages).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({ page: 3, count: 1 });
    expect(result.results[0].snippet).toContain('Closing notes about birds.');
  });

  it('requires all whitespace-separated terms on the same page', async () => {
    const both = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: '  closing   BIRDS ' },
      h.deps,
    );
    expect(both.results.map((entry) => entry.page)).toEqual([3]);

    const split = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'welcome birds' },
      h.deps,
    );
    expect(split.results).toEqual([]);
    expect(split.totalPages).toBe(0);
  });

  it('counts repeated occurrences across terms and builds ellipsized snippets', async () => {
    h.repo.pageTexts.set(PRODUCT_ID, [
      {
        page: 1,
        text: `${'prefix '.repeat(20)}Alpha and alpha and beta ${'suffix '.repeat(20)}`,
      },
      { page: 2, text: 'Beta only' },
    ]);
    const result = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'alpha BETA' },
      h.deps,
    );
    expect(result.totalPages).toBe(1);
    expect(result.results[0].page).toBe(1);
    expect(result.results[0].count).toBe(3);
    expect(result.results[0].snippet.startsWith('…')).toBe(true);
    expect(result.results[0].snippet.endsWith('…')).toBe(true);
    expect(result.results[0].snippet.length).toBeLessThan(250);
  });

  it('applies limit and reports truncation while still counting total pages', async () => {
    h.repo.pageTexts.set(PRODUCT_ID, [
      { page: 1, text: 'alpha one' },
      { page: 2, text: 'alpha two' },
      { page: 3, text: 'alpha three' },
    ]);
    const limited = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'alpha', limit: '2' },
      h.deps,
    );
    expect(limited.results.map((entry) => entry.page)).toEqual([1, 2]);
    expect(limited.totalPages).toBe(3);
    expect(limited.truncated).toBe(true);

    const clampedLow = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'alpha', limit: '0' },
      h.deps,
    );
    expect(clampedLow.results).toHaveLength(1);
    expect(clampedLow.truncated).toBe(true);

    const fallback = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'alpha', limit: 'nonsense' },
      h.deps,
    );
    expect(fallback.results).toHaveLength(3);
    expect(fallback.truncated).toBe(false);
  });

  it('ignores page text beyond the document page count', async () => {
    h.repo.pageTexts.set(PRODUCT_ID, [
      { page: 1, text: 'alpha inside' },
      { page: 9, text: 'alpha outside' },
    ]);
    const result = await searchReader(
      { userId: BUYER, productId: PRODUCT_ID, query: 'alpha' },
      h.deps,
    );
    expect(result.results.map((entry) => entry.page)).toEqual([1]);
  });

  it('validates auth, access, query and PDF type', async () => {
    await expectReaderError(
      searchReader({ userId: '', productId: PRODUCT_ID, query: 'birds' }, h.deps),
      401,
      'UNAUTHORIZED',
    );
    await expectReaderError(
      searchReader({ userId: STRANGER, productId: PRODUCT_ID, query: 'birds' }, h.deps),
      403,
      'PURCHASE_REQUIRED',
    );
    await expectReaderError(
      searchReader({ userId: BUYER, productId: PRODUCT_ID, query: '   ' }, h.deps),
      400,
      'INVALID_QUERY',
    );
    await expectReaderError(
      searchReader({ userId: BUYER, productId: PRODUCT_ID, query: 'x'.repeat(201) }, h.deps),
      400,
      'INVALID_QUERY',
    );
    await expectReaderError(
      searchReader({ userId: BUYER, productId: 'bad id!', query: 'birds' }, h.deps),
      400,
      'INVALID_PRODUCT',
    );
    h.repo.files.set(FILE_ID, { ...h.repo.files.get(FILE_ID)!, fileName: 'pack.zip', mimeType: 'application/zip' });
    await expectReaderError(
      searchReader({ userId: BUYER, productId: PRODUCT_ID, query: 'birds' }, h.deps),
      400,
      'NOT_A_PDF',
    );
  });

  it('lets the owner search an unpublished, not-yet-indexed PDF', async () => {
    h.repo.products.set(PRODUCT_ID, { ...h.repo.products.get(PRODUCT_ID)!, status: 'draft' });
    h.repo.docs.clear();
    const result = await searchReader({ userId: OWNER, productId: PRODUCT_ID, query: 'field' }, h.deps);
    expect(result.results.map((entry) => entry.page)).toEqual([1]);
    expect(h.repo.docs.get(PRODUCT_ID)?.searchIndexed).toBe(true);
  });
});

describe('reader annotations', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    h.repo.addPurchase('other-buyer', PRODUCT_ID, AFTER);
  });

  it('exposes the supported annotation color palette', () => {
    expect(ANNOTATION_COLORS).toEqual(['yellow', 'green', 'blue', 'pink', 'purple']);
  });

  it('creates idempotent per-page bookmarks and lists them per user', async () => {
    const first = await createReaderAnnotation(
      { userId: BUYER, productId: PRODUCT_ID, kind: 'bookmark', page: 2 },
      h.deps,
    );
    expect(first.annotation).toMatchObject({
      productId: PRODUCT_ID,
      kind: 'bookmark',
      page: 2,
      color: 'yellow',
      note: '',
      quote: '',
      rects: [],
    });
    expect(first.annotation.id).toMatch(/^[0-9a-f-]{36}$/);

    const again = await createReaderAnnotation(
      { userId: BUYER, productId: PRODUCT_ID, kind: 'bookmark', page: '2' },
      h.deps,
    );
    expect(again.annotation.id).toBe(first.annotation.id);

    const otherPage = await createReaderAnnotation(
      { userId: BUYER, productId: PRODUCT_ID, kind: 'bookmark', page: 3 },
      h.deps,
    );
    expect(otherPage.annotation.id).not.toBe(first.annotation.id);

    const listed = await listReaderAnnotations({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(listed.annotations.map((entry) => entry.page)).toEqual([2, 3]);

    const otherUser = await listReaderAnnotations(
      { userId: 'other-buyer', productId: PRODUCT_ID },
      h.deps,
    );
    expect(otherUser.annotations).toEqual([]);
  });

  it('creates notes and highlights with trimmed text, validated colors and rects', async () => {
    const note = await createReaderAnnotation(
      {
        userId: BUYER,
        productId: PRODUCT_ID,
        kind: 'note',
        page: 1,
        color: 'green',
        note: '  remember this  ',
      },
      h.deps,
    );
    expect(note.annotation).toMatchObject({
      kind: 'note',
      page: 1,
      color: 'green',
      note: 'remember this',
      quote: '',
      rects: [],
    });

    const highlight = await createReaderAnnotation(
      {
        userId: BUYER,
        productId: PRODUCT_ID,
        kind: 'highlight',
        page: 2,
        color: 'blue',
        note: ' key passage ',
        quote: 'quoted text',
        rects: [{ x: 0.123456, y: 0.2, width: 0.333333, height: 0.05 }],
      },
      h.deps,
    );
    expect(highlight.annotation).toMatchObject({
      kind: 'highlight',
      page: 2,
      color: 'blue',
      note: 'key passage',
      quote: 'quoted text',
      rects: [{ x: 0.1235, y: 0.2, width: 0.3333, height: 0.05 }],
    });

    const defaulted = await createReaderAnnotation(
      {
        userId: BUYER,
        productId: PRODUCT_ID,
        kind: 'highlight',
        page: 3,
        rects: [{ x: 0, y: 0, width: 1, height: 1 }],
      },
      h.deps,
    );
    expect(defaulted.annotation.color).toBe('yellow');
  });

  it('rejects malformed annotation input and pages past the document', async () => {
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'sticker', page: 1 },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: '   ' },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 123 },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 'x'.repeat(4001) },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 'ok', color: 'orange' },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'highlight', page: 1, rects: [] },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        {
          userId: BUYER,
          productId: PRODUCT_ID,
          kind: 'highlight',
          page: 1,
          rects: [{ x: 0.5, y: 0.1, width: 0.6, height: 0.1 }],
        },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        {
          userId: BUYER,
          productId: PRODUCT_ID,
          kind: 'highlight',
          page: 1,
          rects: [{ x: -0.1, y: 0, width: 0.2, height: 0.02 }],
        },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'highlight', page: 1, rects: 'nope' },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        {
          userId: BUYER,
          productId: PRODUCT_ID,
          kind: 'highlight',
          page: 1,
          rects: Array.from({ length: 51 }, () => ({ x: 0, y: 0, width: 0.1, height: 0.1 })),
        },
        h.deps,
      ),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 0, note: 'bad page' },
        h.deps,
      ),
      400,
      'INVALID_PAGE',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 4, note: 'past end' },
        h.deps,
      ),
      400,
      'INVALID_PAGE',
    );
    expect(h.repo.annotations.size).toBe(0);
  });

  it('requires sign-in and reader access for all annotation operations', async () => {
    await expectReaderError(
      listReaderAnnotations({ userId: '', productId: PRODUCT_ID }, h.deps),
      401,
      'UNAUTHORIZED',
    );
    await expectReaderError(
      listReaderAnnotations({ userId: STRANGER, productId: PRODUCT_ID }, h.deps),
      403,
      'PURCHASE_REQUIRED',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: STRANGER, productId: PRODUCT_ID, kind: 'bookmark', page: 1 },
        h.deps,
      ),
      403,
      'PURCHASE_REQUIRED',
    );
    await expectReaderError(
      createReaderAnnotation(
        { userId: '', productId: PRODUCT_ID, kind: 'bookmark', page: 1 },
        h.deps,
      ),
      401,
      'UNAUTHORIZED',
    );
  });

  it('updates the owner annotations and ignores bookmark edits', async () => {
    const note = (
      await createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 'first' },
        h.deps,
      )
    ).annotation;
    const updatedNote = await updateReaderAnnotation(
      { userId: BUYER, id: note.id, note: '  second  ', color: 'pink' },
      h.deps,
    );
    expect(updatedNote.annotation).toMatchObject({ note: 'second', color: 'pink' });

    await expectReaderError(
      updateReaderAnnotation({ userId: BUYER, id: note.id, note: '  ' }, h.deps),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      updateReaderAnnotation({ userId: BUYER, id: note.id, color: 'teal' }, h.deps),
      400,
      'INVALID_ANNOTATION',
    );

    const highlight = (
      await createReaderAnnotation(
        {
          userId: BUYER,
          productId: PRODUCT_ID,
          kind: 'highlight',
          page: 2,
          rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.05 }],
        },
        h.deps,
      )
    ).annotation;
    const updatedHighlight = await updateReaderAnnotation(
      {
        userId: BUYER,
        id: highlight.id,
        color: 'purple',
        note: 'updated',
        quote: 'new quote',
        rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.1 }],
      },
      h.deps,
    );
    expect(updatedHighlight.annotation).toMatchObject({
      color: 'purple',
      note: 'updated',
      quote: 'new quote',
      rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.1 }],
    });
    await expectReaderError(
      updateReaderAnnotation({ userId: BUYER, id: highlight.id, rects: [] }, h.deps),
      400,
      'INVALID_ANNOTATION',
    );

    const bookmark = (
      await createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'bookmark', page: 3 },
        h.deps,
      )
    ).annotation;
    const unchanged = await updateReaderAnnotation(
      { userId: BUYER, id: bookmark.id, note: 'ignored', color: 'green' },
      h.deps,
    );
    expect(unchanged.annotation).toEqual(bookmark);
  });

  it('isolates annotations between users and rejects foreign or malformed ids', async () => {
    const mine = (
      await createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 'private' },
        h.deps,
      )
    ).annotation;

    await expectReaderError(
      updateReaderAnnotation({ userId: 'other-buyer', id: mine.id, note: 'hacked' }, h.deps),
      404,
      'ANNOTATION_NOT_FOUND',
    );
    await expectReaderError(
      deleteReaderAnnotation({ userId: 'other-buyer', id: mine.id }, h.deps),
      404,
      'ANNOTATION_NOT_FOUND',
    );
    await expectReaderError(
      updateReaderAnnotation({ userId: BUYER, id: 'not-a-uuid', note: 'x' }, h.deps),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      deleteReaderAnnotation({ userId: BUYER, id: undefined }, h.deps),
      400,
      'INVALID_ANNOTATION',
    );
    await expectReaderError(
      updateReaderAnnotation(
        { userId: BUYER, id: '00000000-0000-4000-8000-999999999999', note: 'missing' },
        h.deps,
      ),
      404,
      'ANNOTATION_NOT_FOUND',
    );

    // The failed foreign attempts left the owner's annotation intact.
    const listed = await listReaderAnnotations({ userId: BUYER, productId: PRODUCT_ID }, h.deps);
    expect(listed.annotations).toHaveLength(1);
    expect(listed.annotations[0].note).toBe('private');
  });

  it('deletes only the caller annotation and then reports it missing', async () => {
    const mine = (
      await createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'bookmark', page: 1 },
        h.deps,
      )
    ).annotation;
    const deleted = await deleteReaderAnnotation({ userId: BUYER, id: mine.id }, h.deps);
    expect(deleted).toEqual({ deleted: true, id: mine.id });
    expect(h.repo.annotations.size).toBe(0);

    await expectReaderError(
      deleteReaderAnnotation({ userId: BUYER, id: mine.id }, h.deps),
      404,
      'ANNOTATION_NOT_FOUND',
    );
  });

  it('still checks product access when updating an existing annotation', async () => {
    const mine = (
      await createReaderAnnotation(
        { userId: BUYER, productId: PRODUCT_ID, kind: 'note', page: 1, note: 'still mine' },
        h.deps,
      )
    ).annotation;
    h.repo.purchases = h.repo.purchases.filter((entry) => entry.userId !== BUYER);
    await expectReaderError(
      updateReaderAnnotation({ userId: BUYER, id: mine.id, note: 'no access' }, h.deps),
      403,
      'PURCHASE_REQUIRED',
    );
  });
});

describe('reader Phase 2 HTTP handlers', () => {
  let h: Harness;
  beforeEach(async () => {
    h = setup();
    await prepareReaderPdf({ userId: OWNER, productId: PRODUCT_ID }, h.deps);
    h.repo.addPurchase(BUYER, PRODUCT_ID, AFTER);
    h.deps.resolveUid = async (authorization?: string) => {
      if (authorization === `Bearer ${OWNER}`) return OWNER;
      if (authorization === `Bearer ${BUYER}`) return BUYER;
      return null;
    };
  });

  it('requires auth for search and annotation endpoints', async () => {
    for (const result of [
      await handleReaderSearch({ productId: PRODUCT_ID, q: 'birds' }, undefined, h.deps),
      await handleReaderAnnotations(PRODUCT_ID, undefined, h.deps),
      await handleReaderAnnotationCreate(
        { productId: PRODUCT_ID, kind: 'bookmark', page: 1 },
        'Bearer nope',
        h.deps,
      ),
      await handleReaderAnnotationUpdate({ id: 'x', note: 'y' }, undefined, h.deps),
      await handleReaderAnnotationDelete('x', undefined, h.deps),
    ]) {
      expect(result).toEqual({
        status: 401,
        body: { error: 'Sign in required', code: 'UNAUTHORIZED' },
      });
    }
  });

  it('search returns the result envelope and maps validation errors', async () => {
    const ok = await handleReaderSearch(
      { productId: PRODUCT_ID, q: 'birds', limit: '5' },
      `Bearer ${BUYER}`,
      h.deps,
    );
    expect(ok).toEqual({
      status: 200,
      body: {
        query: 'birds',
        results: [
          {
            page: 3,
            count: 1,
            snippet: 'Closing notes about birds.',
          },
        ],
        totalPages: 1,
        truncated: false,
      },
    });
    expect(ok.status).toBe(200);

    const missing = await handleReaderSearch({ productId: PRODUCT_ID }, `Bearer ${BUYER}`, h.deps);
    expect(missing).toMatchObject({ status: 400, body: { code: 'INVALID_QUERY' } });
    const denied = await handleReaderSearch(
      { productId: PRODUCT_ID, q: 'birds' },
      `Bearer ${OWNER.replace('owner', 'nobody')}`,
      h.deps,
    );
    expect(denied.status).toBe(401);
  });

  it('annotation endpoints round-trip create, list, patch and delete', async () => {
    const created = await handleReaderAnnotationCreate(
      {
        productId: PRODUCT_ID,
        kind: 'highlight',
        page: 2,
        color: 'green',
        quote: 'closing notes',
        rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
      },
      `Bearer ${BUYER}`,
      h.deps,
    );
    expect(created.status).toBe(200);
    const annotation = (created.body as { annotation: { id: string } }).annotation;
    expect(annotation.id).toBeTruthy();

    const listed = await handleReaderAnnotations(PRODUCT_ID, `Bearer ${BUYER}`, h.deps);
    expect(listed.status).toBe(200);
    expect((listed.body as { annotations: unknown[] }).annotations).toHaveLength(1);

    const patched = await handleReaderAnnotationUpdate(
      { id: annotation.id, note: 'my note', color: 'pink' },
      `Bearer ${BUYER}`,
      h.deps,
    );
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({
      annotation: { id: annotation.id, note: 'my note', color: 'pink' },
    });

    const forbidden = await handleReaderAnnotationUpdate(
      { id: annotation.id, note: 'not mine' },
      `Bearer ${OWNER}`,
      h.deps,
    );
    expect(forbidden).toMatchObject({ status: 404, body: { code: 'ANNOTATION_NOT_FOUND' } });

    const removed = await handleReaderAnnotationDelete(annotation.id, `Bearer ${BUYER}`, h.deps);
    expect(removed).toEqual({ status: 200, body: { deleted: true, id: annotation.id } });

    const again = await handleReaderAnnotationDelete(annotation.id, `Bearer ${BUYER}`, h.deps);
    expect(again).toMatchObject({ status: 404, body: { code: 'ANNOTATION_NOT_FOUND' } });
  });

  it('annotation create maps invalid bodies to INVALID_ANNOTATION', async () => {
    const bad = await handleReaderAnnotationCreate({ productId: PRODUCT_ID }, `Bearer ${BUYER}`, h.deps);
    expect(bad).toMatchObject({ status: 400, body: { code: 'INVALID_ANNOTATION' } });

    const ok = await handleReaderAnnotationCreate(
      { productId: PRODUCT_ID, kind: 'note', page: 1, note: 'ok' },
      `Bearer ${BUYER}`,
      h.deps,
    );
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ annotation: { kind: 'note', page: 1, note: 'ok' } });
  });
});
