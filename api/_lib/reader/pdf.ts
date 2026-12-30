/**
 * Server-side PDF inspection and page rendering.
 *
 * PDFium runs as WebAssembly (`@hyzyla/pdfium/inline` embeds the WASM as base64 so Vercel's
 * bundler never loses the binary); Sharp converts the RGBA bitmap to WebP. The original PDF never
 * leaves the server.
 */
import { PDFiumLibrary, type PDFiumDocument } from '@hyzyla/pdfium/inline';
import sharp from 'sharp';
import { ReaderError } from './errors.js';
import type {
  PdfEngine,
  PdfInspection,
  PdfRenderOptions,
  ReaderOutlineItem,
  ReaderPageMeta,
  RenderedPage,
} from './types.js';

/** Refuse absurdly long PDFs during validation/preparation. */
const MAX_PAGES = 5000;
const MAX_META_LENGTH = 300;
const MAX_PAGE_TEXT_LENGTH = 100_000;
const MAX_OUTLINE_DEPTH = 8;
const MAX_OUTLINE_ITEMS = 500;

/**
 * Raw WASM helpers on the PDFium module used for PDF features the wrapper does not expose:
 * the document bookmark tree and (indirectly) page text. Handles passed to these exports are
 * `documentIdx` / bookmark / destination pointers — never the malloc'd `documentPtr`.
 */
interface PdfiumModuleRaw {
  HEAPU8: Uint8Array;
  wasmExports: { malloc(size: number): number; free(ptr: number): void };
  _FPDFBookmark_GetFirstChild(docIdx: number, parent: number): number;
  _FPDFBookmark_GetNextSibling(docIdx: number, bookmark: number): number;
  _FPDFBookmark_GetTitle(bookmark: number, buffer: number, length: number): number;
  _FPDFBookmark_GetDest(docIdx: number, bookmark: number): number;
  _FPDFBookmark_GetAction(bookmark: number): number;
  _FPDFAction_GetDest(docIdx: number, action: number): number;
  _FPDFDest_GetDestPageIndex(docIdx: number, dest: number): number;
}

let libraryPromise: Promise<PDFiumLibrary> | null = null;

function library(): Promise<PDFiumLibrary> {
  if (!libraryPromise) {
    libraryPromise = PDFiumLibrary.init({ disableBase64Warning: true }).catch((error) => {
      libraryPromise = null;
      throw error;
    });
  }
  return libraryPromise;
}

function hasPdfHeader(bytes: Buffer): boolean {
  if (bytes.length < 5) return false;
  // Some generators prepend whitespace or a BOM; the header is always near the start.
  return bytes.subarray(0, 1024).toString('latin1').includes('%PDF-');
}

function mapLoadError(error: unknown): ReaderError {
  if (error instanceof ReaderError) return error;
  const message = error instanceof Error ? error.message : '';
  if (/password/i.test(message)) {
    return new ReaderError(
      400,
      'PDF_PASSWORD',
      'This PDF is password-protected and cannot be opened in the reader.',
    );
  }
  if (/security/i.test(message)) {
    return new ReaderError(
      400,
      'PDF_SECURITY',
      'This PDF uses security settings that are not supported in the reader.',
    );
  }
  return new ReaderError(400, 'INVALID_PDF', 'That file is not a valid PDF.');
}

async function openDocument(bytes: Buffer): Promise<PDFiumDocument> {
  if (!hasPdfHeader(bytes)) {
    throw new ReaderError(400, 'INVALID_PDF', 'That file is not a valid PDF.');
  }
  try {
    const pdfium = await library();
    // A fresh Uint8Array copy keeps PDFium away from Node's pooled Buffer memory.
    return await pdfium.loadDocument(new Uint8Array(bytes));
  } catch (error) {
    throw mapLoadError(error);
  }
}

function cleanMeta(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\0/g, '').trim();
  return trimmed ? trimmed.slice(0, MAX_META_LENGTH) : null;
}

function roundSize(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanPageText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\0/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_PAGE_TEXT_LENGTH);
}

function rawPdfium(doc: PDFiumDocument): { module: PdfiumModuleRaw; docIndex: number } | null {
  const internal = doc as unknown as { module?: Partial<PdfiumModuleRaw>; documentIdx?: unknown };
  if (!internal.module || typeof internal.documentIdx !== 'number') return null;
  return { module: internal.module as PdfiumModuleRaw, docIndex: internal.documentIdx };
}

function readBookmarkTitle(module: PdfiumModuleRaw, bookmark: number): string {
  // The title is UTF-16LE; the returned byte length includes the terminating NUL.
  const required = module._FPDFBookmark_GetTitle(bookmark, 0, 0);
  if (!Number.isFinite(required) || required <= 2) return '';
  const byteLength = Math.min(required, (MAX_META_LENGTH + 1) * 2);
  const ptr = module.wasmExports.malloc(byteLength);
  if (!ptr) return '';
  try {
    const written = module._FPDFBookmark_GetTitle(bookmark, ptr, byteLength);
    if (!Number.isFinite(written) || written <= 0) return '';
    const bytes = new Uint8Array(module.HEAPU8.buffer, ptr, Math.min(written, byteLength));
    return new TextDecoder('utf-16le')
      .decode(bytes)
      .replace(/\0/g, '')
      .trim()
      .slice(0, MAX_META_LENGTH);
  } finally {
    module.wasmExports.free(ptr);
  }
}

function readBookmarkPage(
  module: PdfiumModuleRaw,
  docIndex: number,
  bookmark: number,
  pageCount: number,
): number | null {
  let dest = module._FPDFBookmark_GetDest(docIndex, bookmark);
  if (!dest && typeof module._FPDFBookmark_GetAction === 'function') {
    const action = module._FPDFBookmark_GetAction(bookmark);
    if (action && typeof module._FPDFAction_GetDest === 'function') {
      dest = module._FPDFAction_GetDest(docIndex, action);
    }
  }
  if (!dest) return null;
  const pageIndex = module._FPDFDest_GetDestPageIndex(docIndex, dest);
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pageCount) return null;
  return pageIndex + 1;
}

/** Reads the PDF bookmark tree as nested, 1-based page links. Best-effort: never throws. */
function readOutline(doc: PDFiumDocument, pageCount: number): ReaderOutlineItem[] {
  const raw = rawPdfium(doc);
  if (!raw) return [];
  const { module, docIndex } = raw;
  if (
    typeof module._FPDFBookmark_GetFirstChild !== 'function' ||
    typeof module._FPDFBookmark_GetNextSibling !== 'function' ||
    typeof module._FPDFBookmark_GetTitle !== 'function' ||
    typeof module._FPDFBookmark_GetDest !== 'function' ||
    typeof module._FPDFDest_GetDestPageIndex !== 'function' ||
    !module.wasmExports
  ) {
    return [];
  }

  let count = 0;
  const visited = new Set<number>();

  const readSiblings = (first: number, depth: number): ReaderOutlineItem[] => {
    const items: ReaderOutlineItem[] = [];
    if (depth > MAX_OUTLINE_DEPTH) return items;
    let bookmark = first;
    while (bookmark && count < MAX_OUTLINE_ITEMS) {
      if (visited.has(bookmark)) break;
      visited.add(bookmark);
      count += 1;

      let title = '';
      let page: number | null = null;
      let children: ReaderOutlineItem[] = [];
      try {
        title = readBookmarkTitle(module, bookmark);
        page = readBookmarkPage(module, docIndex, bookmark, pageCount);
        const child = module._FPDFBookmark_GetFirstChild(docIndex, bookmark);
        if (child && depth < MAX_OUTLINE_DEPTH) {
          children = readSiblings(child, depth + 1);
        }
      } catch (error) {
        console.warn('[reader] skipping unreadable bookmark:', error);
      }

      if (title || page !== null || children.length > 0) {
        items.push({ title: title || 'Untitled', page, children });
      }

      try {
        bookmark = module._FPDFBookmark_GetNextSibling(docIndex, bookmark);
      } catch {
        break;
      }
    }
    return items;
  };

  try {
    const first = module._FPDFBookmark_GetFirstChild(docIndex, 0);
    if (!first) return [];
    return readSiblings(first, 1);
  } catch (error) {
    console.warn('[reader] could not read PDF outline:', error);
    return [];
  }
}

export async function inspectPdf(bytes: Buffer): Promise<PdfInspection> {
  const doc = await openDocument(bytes);
  try {
    const pageCount = doc.getPageCount();
    if (!Number.isInteger(pageCount) || pageCount < 1) {
      throw new ReaderError(400, 'INVALID_PDF', 'This PDF has no pages.');
    }
    if (pageCount > MAX_PAGES) {
      throw new ReaderError(400, 'PDF_TOO_LONG', `This PDF has too many pages (limit ${MAX_PAGES}).`);
    }

    const pages: ReaderPageMeta[] = [];
    const pageTexts: string[] = [];
    for (let index = 0; index < pageCount; index += 1) {
      const page = doc.getPage(index);
      try {
        const { originalWidth, originalHeight } = page.getOriginalSize();
        if (
          !Number.isFinite(originalWidth) ||
          !Number.isFinite(originalHeight) ||
          originalWidth <= 0 ||
          originalHeight <= 0
        ) {
          throw new ReaderError(400, 'INVALID_PDF', 'This PDF has a page with invalid dimensions.');
        }
        pages.push({
          page: index + 1,
          width: roundSize(originalWidth),
          height: roundSize(originalHeight),
        });
        let text = '';
        try {
          text = cleanPageText(page.getText());
        } catch (error) {
          // Image-only or damaged text layers should not block reading the page.
          console.warn(`[reader] could not extract text from page ${index + 1}:`, error);
        }
        pageTexts.push(text);
      } finally {
        page.close();
      }
    }

    return {
      pageCount,
      pages,
      title: cleanMeta(doc.getMetaText('Title')),
      author: cleanMeta(doc.getMetaText('Author')),
      outline: readOutline(doc, pageCount),
      pageTexts,
    };
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    throw new ReaderError(400, 'INVALID_PDF', 'That file is not a valid PDF.');
  } finally {
    doc.destroy();
  }
}

export async function renderPdfPage(
  bytes: Buffer,
  pageNumber: number,
  options: PdfRenderOptions,
): Promise<RenderedPage> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new ReaderError(400, 'INVALID_PAGE', 'Page number is out of range.');
  }
  const maxEdge = Math.max(32, Math.round(options.maxEdge));
  const quality = Math.min(100, Math.max(1, Math.round(options.quality)));

  const doc = await openDocument(bytes);
  try {
    const pageCount = doc.getPageCount();
    if (pageNumber > pageCount) {
      throw new ReaderError(404, 'PAGE_NOT_FOUND', 'That page does not exist in this PDF.');
    }
    const page = doc.getPage(pageNumber - 1);
    try {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const longest = Math.max(originalWidth, originalHeight);
      if (!Number.isFinite(longest) || longest <= 0) {
        throw new ReaderError(422, 'RENDER_FAILED', 'This page could not be displayed.');
      }
      const scale = maxEdge / longest;
      const rendered = await page.render({ scale, colorSpace: 'RGBA', transparent: false });
      const width = Math.round(rendered.width);
      const height = Math.round(rendered.height);
      if (width < 1 || height < 1 || rendered.data.length < width * height * 4) {
        throw new ReaderError(422, 'RENDER_FAILED', 'This page could not be displayed.');
      }

      const raw = Buffer.from(
        rendered.data.buffer,
        rendered.data.byteOffset,
        rendered.data.byteLength,
      );
      const buffer = await sharp(raw, {
        raw: { width, height, channels: 4 },
      })
        .flatten({ background: '#ffffff' })
        .webp({ quality })
        .toBuffer();

      return { buffer, width, height, contentType: 'image/webp' };
    } finally {
      page.close();
    }
  } catch (error) {
    if (error instanceof ReaderError) throw error;
    throw new ReaderError(422, 'RENDER_FAILED', 'This page could not be displayed.');
  } finally {
    doc.destroy();
  }
}

export const pdfEngine: PdfEngine = {
  inspect: inspectPdf,
  renderPage: renderPdfPage,
};
