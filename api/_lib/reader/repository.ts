/**
 * Supabase-backed repository for the reader tables. Server-only (service role): all reader
 * tables have RLS enabled with no client policies, so every read and write goes through here.
 */
import { supabaseAdmin } from '../supabaseAdmin.js';
import type {
  CreateReaderAnnotationInput,
  ReaderAnnotationKind,
  ReaderAnnotationRow,
  ReaderDocRow,
  ReaderFileRow,
  ReaderOutlineItem,
  ReaderPageMeta,
  ReaderPageText,
  ReaderProductRow,
  ReaderProgressRow,
  ReaderPurchaseRow,
  ReaderRect,
  ReaderRepository,
  SaveReaderDocInput,
  UpdateReaderAnnotationInput,
} from './types.js';

type Row = Record<string, unknown>;

const MAX_OUTLINE_ITEMS = 500;
const MAX_OUTLINE_DEPTH = 8;
const MAX_STORED_RECTS = 200;
const PAGE_TEXT_CHUNK = 200;

function asPages(value: unknown): ReaderPageMeta[] {
  if (!Array.isArray(value)) return [];
  const pages: ReaderPageMeta[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Row;
    const page = Number(raw.page);
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (!Number.isFinite(page) || !Number.isFinite(width) || !Number.isFinite(height)) continue;
    pages.push({ page, width, height });
  }
  return pages;
}

function asOutline(value: unknown, depth = 0): ReaderOutlineItem[] {
  if (!Array.isArray(value) || depth > MAX_OUTLINE_DEPTH) return [];
  const items: ReaderOutlineItem[] = [];
  for (const item of value) {
    if (items.length >= MAX_OUTLINE_ITEMS) break;
    if (!item || typeof item !== 'object') continue;
    const raw = item as Row;
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) continue;
    const pageNumber = raw.page === null || raw.page === undefined ? NaN : Number(raw.page);
    const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : null;
    items.push({ title, page, children: asOutline(raw.children, depth + 1) });
  }
  return items;
}

function asRects(value: unknown): ReaderRect[] {
  if (!Array.isArray(value)) return [];
  const rects: ReaderRect[] = [];
  for (const item of value) {
    if (rects.length >= MAX_STORED_RECTS) break;
    if (!item || typeof item !== 'object') continue;
    const raw = item as Row;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (![x, y, width, height].every(Number.isFinite)) continue;
    rects.push({ x, y, width, height });
  }
  return rects;
}

function asKind(value: unknown): ReaderAnnotationKind {
  return value === 'highlight' || value === 'note' ? value : 'bookmark';
}

function mapProduct(row: Row): ReaderProductRow {
  return {
    id: String(row.id),
    creatorUid: String(row.creator_uid ?? ''),
    title: String(row.title ?? 'Untitled'),
    status: String(row.status ?? 'draft'),
    deliveryMode: String(row.delivery_mode ?? 'download'),
    readOnlySince: row.read_only_since ? String(row.read_only_since) : null,
    productType: row.product_type ? String(row.product_type) : null,
  };
}

function mapFile(row: Row): ReaderFileRow {
  return {
    id: String(row.id),
    productId: String(row.product_id),
    storagePath: String(row.storage_path),
    fileName: String(row.file_name ?? ''),
    mimeType: row.mime_type ? String(row.mime_type) : null,
  };
}

function mapPurchase(row: Row): ReaderPurchaseRow {
  return {
    id: String(row.id),
    createdAt: row.created_at ? String(row.created_at) : null,
  };
}

function mapDoc(row: Row): ReaderDocRow {
  return {
    productId: String(row.product_id),
    sourcePath: String(row.source_path),
    version: String(row.version),
    pageCount: Number(row.page_count) || 0,
    pages: asPages(row.pages),
    title: row.title ? String(row.title) : null,
    author: row.author ? String(row.author) : null,
    outline: asOutline(row.outline),
    searchIndexed: row.search_indexed === true,
    status: row.status === 'failed' ? 'failed' : 'ready',
    error: row.error ? String(row.error) : null,
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

function mapProgress(row: Row): ReaderProgressRow {
  return {
    userId: String(row.user_id),
    productId: String(row.product_id),
    page: Number(row.page) || 1,
    percent: Number(row.percent) || 0,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

function mapAnnotation(row: Row): ReaderAnnotationRow {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    productId: String(row.product_id),
    kind: asKind(row.kind),
    page: Number(row.page) || 1,
    color: String(row.color ?? 'yellow'),
    note: String(row.note ?? ''),
    quote: String(row.quote ?? ''),
    rects: asRects(row.rects),
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

const DOC_COLUMNS =
  'product_id, source_path, version, page_count, pages, title, author, outline, search_indexed, status, error, created_at, updated_at';
const PROGRESS_COLUMNS = 'user_id, product_id, page, percent, updated_at';
const ANNOTATION_COLUMNS =
  'id, user_id, product_id, kind, page, color, note, quote, rects, created_at, updated_at';

export const supabaseReaderRepository: ReaderRepository = {
  async getProduct(productId) {
    const { data, error } = await supabaseAdmin()
      .from('products')
      .select('id, creator_uid, title, status, delivery_mode, read_only_since, product_type')
      .eq('id', productId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapProduct(data as Row) : null;
  },

  async getFirstFile(productId) {
    const { data, error } = await supabaseAdmin()
      .from('product_files')
      .select('id, product_id, storage_path, file_name, mime_type')
      .eq('product_id', productId)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? mapFile(data as Row) : null;
  },

  async getPurchase(userId, productId) {
    const { data, error } = await supabaseAdmin()
      .from('purchases')
      .select('id, created_at')
      .eq('buyer_id', userId)
      .eq('product_id', productId)
      .eq('status', 'completed')
      .maybeSingle();
    if (error) throw error;
    return data ? mapPurchase(data as Row) : null;
  },

  async getDoc(productId) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_docs')
      .select(DOC_COLUMNS)
      .eq('product_id', productId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapDoc(data as Row) : null;
  },

  async saveDoc(input: SaveReaderDocInput) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_docs')
      .upsert(
        {
          product_id: input.productId,
          source_path: input.sourcePath,
          version: input.version,
          page_count: input.pageCount,
          pages: input.pages,
          title: input.title,
          author: input.author,
          outline: input.outline,
          search_indexed: input.searchIndexed,
          status: input.status,
          error: input.error,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'product_id' },
      )
      .select(DOC_COLUMNS)
      .single();
    if (error) throw error;
    return mapDoc(data as Row);
  },

  async getPageTexts(productId) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_pages')
      .select('page, text')
      .eq('product_id', productId)
      .order('page', { ascending: true });
    if (error) throw error;
    const rows: ReaderPageText[] = [];
    for (const item of data ?? []) {
      const raw = item as Row;
      const page = Number(raw.page);
      const text = typeof raw.text === 'string' ? raw.text : '';
      if (Number.isInteger(page) && page >= 1 && text) rows.push({ page, text });
    }
    return rows;
  },

  async replacePageTexts(productId, pages) {
    const { error: deleteError } = await supabaseAdmin()
      .from('product_reader_pages')
      .delete()
      .eq('product_id', productId);
    if (deleteError) throw deleteError;
    if (pages.length === 0) return;

    for (let offset = 0; offset < pages.length; offset += PAGE_TEXT_CHUNK) {
      const chunk = pages.slice(offset, offset + PAGE_TEXT_CHUNK).map((page) => ({
        product_id: productId,
        page: page.page,
        text: page.text,
      }));
      const { error: insertError } = await supabaseAdmin()
        .from('product_reader_pages')
        .insert(chunk);
      if (insertError) throw insertError;
    }
  },

  async getProgress(userId, productId) {
    const { data, error } = await supabaseAdmin()
      .from('product_reading_progress')
      .select(PROGRESS_COLUMNS)
      .eq('user_id', userId)
      .eq('product_id', productId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapProgress(data as Row) : null;
  },

  async saveProgress(userId, productId, page, percent) {
    const { data, error } = await supabaseAdmin()
      .from('product_reading_progress')
      .upsert(
        {
          user_id: userId,
          product_id: productId,
          page,
          percent,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,product_id' },
      )
      .select(PROGRESS_COLUMNS)
      .single();
    if (error) throw error;
    return mapProgress(data as Row);
  },

  async listAnnotations(userId, productId) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .select(ANNOTATION_COLUMNS)
      .eq('user_id', userId)
      .eq('product_id', productId)
      .order('page', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data ?? []).map((row) => mapAnnotation(row as Row));
  },

  async getAnnotation(id) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .select(ANNOTATION_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapAnnotation(data as Row) : null;
  },

  async getBookmark(userId, productId, page) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .select(ANNOTATION_COLUMNS)
      .eq('user_id', userId)
      .eq('product_id', productId)
      .eq('kind', 'bookmark')
      .eq('page', page)
      .maybeSingle();
    if (error) throw error;
    return data ? mapAnnotation(data as Row) : null;
  },

  async createAnnotation(input: CreateReaderAnnotationInput) {
    const { data, error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .insert({
        user_id: input.userId,
        product_id: input.productId,
        kind: input.kind,
        page: input.page,
        color: input.color,
        note: input.note,
        quote: input.quote,
        rects: input.rects,
      })
      .select(ANNOTATION_COLUMNS)
      .single();
    if (error) throw error;
    return mapAnnotation(data as Row);
  },

  async updateAnnotation(id, patch: UpdateReaderAnnotationInput) {
    const update: Row = { updated_at: new Date().toISOString() };
    if (patch.color !== undefined) update.color = patch.color;
    if (patch.note !== undefined) update.note = patch.note;
    if (patch.quote !== undefined) update.quote = patch.quote;
    if (patch.rects !== undefined) update.rects = patch.rects;

    const { data, error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .update(update)
      .eq('id', id)
      .select(ANNOTATION_COLUMNS)
      .maybeSingle();
    if (error) throw error;
    return data ? mapAnnotation(data as Row) : null;
  },

  async deleteAnnotation(id) {
    const { error } = await supabaseAdmin()
      .from('product_reader_annotations')
      .delete()
      .eq('id', id);
    if (error) throw error;
  },
};
