import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { ReaderError } from '../api/_lib/reader/errors';
import { inspectPdf, renderPdfPage } from '../api/_lib/reader/pdf';
import { PAGE_IMAGE_OPTIONS, THUMB_IMAGE_OPTIONS } from '../api/_lib/reader/service';

/**
 * Builds a small, valid PDF (one page object + one content stream per page) with a correct
 * cross-reference table so PDFium parses it the same way it parses a real upload.
 */
function buildPdf(pageSizes: Array<[number, number]>): Buffer {
  const pageCount = pageSizes.length;
  const infoId = 3 + pageCount * 2;
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pageSizes.map((_, index) => `${3 + index} 0 R`).join(' ');
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`;

  pageSizes.forEach(([width, height], index) => {
    const pageId = 3 + index;
    const contentId = 3 + pageCount + index;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      `/Resources << >> /Contents ${contentId} 0 R >>`;
    // A filled blue rectangle plus a white stripe gives the page real pixels to rasterize.
    const stream = `q 0.1 0.3 0.8 rg 20 20 ${Math.max(40, width - 40)} ${Math.max(40, height - 40)} re f 1 1 1 rg 40 40 ${Math.max(20, width - 80)} 12 re f Q`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  objects[infoId] = '<< /Title (Kith Test Book) /Author (Ada Lovelace) >>';

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  let length = Buffer.byteLength(chunks[0], 'latin1');
  const offsets: number[] = new Array(infoId + 1).fill(0);
  for (let id = 1; id <= infoId; id += 1) {
    offsets[id] = length;
    const chunk = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    chunks.push(chunk);
    length += Buffer.byteLength(chunk, 'latin1');
  }

  const xrefOffset = length;
  let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoId; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);
  return Buffer.from(chunks.join(''), 'latin1');
}

const portraitLandscape = () => buildPdf([[612, 792], [792, 612]]);

/**
 * Builds a three-page PDF with a real font and text on pages 1–2 (page 3 is image-only) plus a
 * `/Outlines` tree covering a nested child, a named destination, a `GoTo` action and a URI
 * bookmark whose page is null.
 */
function buildRichPdf(): Buffer {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  add(''); // 1: catalog
  add(''); // 2: pages

  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const streams = [
    'BT /F1 18 Tf 72 700 Td (Hello Searchable World) Tj ET q 0.1 0.3 0.8 rg 20 20 100 100 re f Q',
    'BT /F1 14 Tf 72 700 Td (Another Page Here) Tj ET',
    'q 0.8 0.2 0.1 rg 20 20 100 100 re f Q',
  ];
  const pageIds: number[] = [];
  const pageBodies: string[] = [];
  for (const stream of streams) {
    const contentId = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = add('');
    pageIds.push(pageId);
    pageBodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
  }
  pageIds.forEach((id, index) => {
    objects[id - 1] = pageBodies[index];
  });

  const rootId = add('');
  const chapter1Id = add('');
  const sectionId = add('');
  const chapter2Id = add('');
  const websiteId = add('');
  const unicodeId = add('');

  objects[0] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${rootId} 0 R /PageMode /UseOutlines >>`;
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  objects[rootId - 1] =
    `<< /Type /Outlines /First ${chapter1Id} 0 R /Last ${unicodeId} 0 R /Count 4 >>`;
  objects[chapter1Id - 1] =
    `<< /Title (Chapter One) /Parent ${rootId} 0 R /Next ${chapter2Id} 0 R ` +
    `/First ${sectionId} 0 R /Last ${sectionId} 0 R /Count 1 /Dest [${pageIds[0]} 0 R /Fit] >>`;
  objects[sectionId - 1] =
    `<< /Title (Section A) /Parent ${chapter1Id} 0 R /Dest [${pageIds[1]} 0 R /XYZ 0 792 null] >>`;
  objects[chapter2Id - 1] =
    `<< /Title (Chapter Two) /Parent ${rootId} 0 R /Prev ${chapter1Id} 0 R /Next ${websiteId} 0 R ` +
    `/A << /S /GoTo /D [${pageIds[0]} 0 R /Fit] >> >>`;
  objects[websiteId - 1] =
    `<< /Title (Website) /Parent ${rootId} 0 R /Prev ${chapter2Id} 0 R /Next ${unicodeId} 0 R ` +
    `/A << /S /URI /URI (https://example.com) >> >>`;
  // UTF-16BE with BOM: "Überblick".
  objects[unicodeId - 1] =
    `<< /Title <FEFF00DC0062006500720062006C00690063006B> /Parent ${rootId} 0 R /Prev ${websiteId} 0 R ` +
    `/Dest [${pageIds[2]} 0 R /Fit] >>`;

  const infoId = add('<< /Title (Rich Book) /Author (Grace Hopper) >>');

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  let length = Buffer.byteLength(chunks[0], 'latin1');
  const offsets: number[] = new Array(infoId + 1).fill(0);
  for (let id = 1; id <= infoId; id += 1) {
    offsets[id] = length;
    const chunk = `${id} 0 obj\n${objects[id - 1]}\nendobj\n`;
    chunks.push(chunk);
    length += Buffer.byteLength(chunk, 'latin1');
  }

  const xrefOffset = length;
  let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoId; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);
  return Buffer.from(chunks.join(''), 'latin1');
}

describe('PDF inspection', () => {
  let bytes: Buffer;
  beforeAll(() => {
    bytes = portraitLandscape();
  });

  it('reads the page count, page sizes in PDF points and metadata', async () => {
    const result = await inspectPdf(bytes);
    expect(result.pageCount).toBe(2);
    expect(result.pages).toEqual([
      { page: 1, width: 612, height: 792 },
      { page: 2, width: 792, height: 612 },
    ]);
    expect(result.title).toBe('Kith Test Book');
    expect(result.author).toBe('Ada Lovelace');
    // The rectangle-only fixture has no text layer and no outline.
    expect(result.pageTexts).toEqual(['', '']);
    expect(result.outline).toEqual([]);
  });

  it('extracts page text and the nested bookmark tree', async () => {
    const rich = buildRichPdf();
    const result = await inspectPdf(rich);
    expect(result.pageCount).toBe(3);
    expect(result.title).toBe('Rich Book');
    expect(result.author).toBe('Grace Hopper');
    expect(result.pageTexts).toHaveLength(3);
    expect(result.pageTexts[0]).toContain('Hello Searchable World');
    expect(result.pageTexts[1]).toContain('Another Page Here');
    expect(result.pageTexts[2]).toBe('');
    expect(result.outline).toEqual([
      {
        title: 'Chapter One',
        page: 1,
        children: [{ title: 'Section A', page: 2, children: [] }],
      },
      { title: 'Chapter Two', page: 1, children: [] },
      { title: 'Website', page: null, children: [] },
      { title: 'Überblick', page: 3, children: [] },
    ]);
  });

  it('renders pages of a rich text PDF the same as plain pages', async () => {
    const rendered = await renderPdfPage(buildRichPdf(), 2, THUMB_IMAGE_OPTIONS);
    expect(rendered.contentType).toBe('image/webp');
    const meta = await sharp(rendered.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(rendered.width, rendered.height)).toBe(THUMB_IMAGE_OPTIONS.maxEdge);
  });

  it('handles a single-page PDF', async () => {
    const result = await inspectPdf(buildPdf([[300, 400]]));
    expect(result.pageCount).toBe(1);
    expect(result.pages).toEqual([{ page: 1, width: 300, height: 400 }]);
  });

  it('rejects files without a PDF header', async () => {
    await expect(inspectPdf(Buffer.from('not a pdf at all'))).rejects.toMatchObject({
      name: 'ReaderError',
      status: 400,
      code: 'INVALID_PDF',
    });
  });

  it('rejects truncated PDF data with INVALID_PDF', async () => {
    const broken = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('garbage that is not a document')]);
    const error = await inspectPdf(broken).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ReaderError);
    expect((error as ReaderError).status).toBe(400);
    expect(['INVALID_PDF', 'PDF_SECURITY']).toContain((error as ReaderError).code);
  });

  it('rejects empty input', async () => {
    await expect(inspectPdf(Buffer.alloc(0))).rejects.toMatchObject({ status: 400, code: 'INVALID_PDF' });
  });
});

describe('PDF page rendering', () => {
  let bytes: Buffer;
  beforeAll(() => {
    bytes = portraitLandscape();
  });

  it('renders a portrait page to WebP bounded by the max edge', async () => {
    const rendered = await renderPdfPage(bytes, 1, PAGE_IMAGE_OPTIONS);
    expect(rendered.contentType).toBe('image/webp');
    expect(rendered.buffer.length).toBeGreaterThan(100);
    // WebP files start with RIFF....WEBP.
    expect(rendered.buffer.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(rendered.buffer.subarray(8, 12).toString('latin1')).toBe('WEBP');

    const meta = await sharp(rendered.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(rendered.width);
    expect(meta.height).toBe(rendered.height);
    expect(Math.max(rendered.width, rendered.height)).toBe(PAGE_IMAGE_OPTIONS.maxEdge);
    expect(rendered.height).toBeGreaterThan(rendered.width);
  });

  it('renders a landscape page with the longer edge bounded', async () => {
    const rendered = await renderPdfPage(bytes, 2, PAGE_IMAGE_OPTIONS);
    expect(Math.max(rendered.width, rendered.height)).toBe(PAGE_IMAGE_OPTIONS.maxEdge);
    expect(rendered.width).toBeGreaterThan(rendered.height);
  });

  it('renders thumbnails smaller than full pages', async () => {
    const full = await renderPdfPage(bytes, 1, PAGE_IMAGE_OPTIONS);
    const thumb = await renderPdfPage(bytes, 1, THUMB_IMAGE_OPTIONS);
    expect(Math.max(thumb.width, thumb.height)).toBe(THUMB_IMAGE_OPTIONS.maxEdge);
    expect(thumb.width).toBeLessThan(full.width);
    expect(thumb.buffer.length).toBeLessThan(full.buffer.length);
    const meta = await sharp(thumb.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(thumb.width);
    expect(meta.height).toBe(thumb.height);
  });

  it('clamps absurd render options instead of crashing', async () => {
    const rendered = await renderPdfPage(bytes, 1, { maxEdge: 1, quality: 500 });
    expect(Math.max(rendered.width, rendered.height)).toBeGreaterThanOrEqual(32);
    const meta = await sharp(rendered.buffer).metadata();
    expect(meta.format).toBe('webp');
  });

  it('rejects invalid page numbers', async () => {
    await expect(renderPdfPage(bytes, 0, PAGE_IMAGE_OPTIONS)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PAGE',
    });
    await expect(renderPdfPage(bytes, 1.5, PAGE_IMAGE_OPTIONS)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PAGE',
    });
  });

  it('returns PAGE_NOT_FOUND past the last page', async () => {
    await expect(renderPdfPage(bytes, 3, PAGE_IMAGE_OPTIONS)).rejects.toMatchObject({
      status: 404,
      code: 'PAGE_NOT_FOUND',
    });
  });

  it('rejects non-PDF bytes', async () => {
    await expect(renderPdfPage(Buffer.from('hello world'), 1, PAGE_IMAGE_OPTIONS)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PDF',
    });
  });
});
