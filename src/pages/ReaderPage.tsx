import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Highlighter,
  List,
  ListTree,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Star,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { downloadProduct } from '../lib/payments';
import {
  READER_HIGHLIGHT_COLORS,
  ReaderError,
  createReaderAnnotation,
  deleteReaderAnnotation,
  fetchReaderPage,
  listReaderAnnotations,
  openReaderBook,
  readerHighlightHex,
  saveReaderProgress,
  searchReader,
  updateReaderAnnotation,
  type ReaderAnnotation,
  type ReaderAnnotationColor,
  type ReaderBook,
  type ReaderOutlineItem,
  type ReaderPageMeta,
  type ReaderRect,
  type ReaderSearchResponse,
  type ReaderVariant,
} from '../lib/reader';

type ViewMode = 'single' | 'continuous';
type ZoomMode = 'fit-width' | 'fit-page' | 'custom';
type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error';
type SideTab = 'contents' | 'search' | 'notes';

const NO_ANNOTATIONS: ReaderAnnotation[] = [];

const CSS_PX_PER_POINT = 96 / 72;
const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const ZOOM_STEP = 15;
const FALLBACK_PAGE: Omit<ReaderPageMeta, 'page'> = { width: 612, height: 792 };

function useIsDesktop(): boolean {
  const [desktop, setDesktop] = useState(() =>
    typeof window === 'undefined' ? true : window.matchMedia('(min-width: 768px)').matches,
  );
  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const onChange = () => setDesktop(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return desktop;
}

// ============================================================
// Blob URL cache (one per open book, revoked on unmount)
// ============================================================

class ReaderImageCache {
  private entries = new Map<string, Promise<string>>();
  private urls = new Set<string>();
  private generation = 0;

  private key(productId: string, page: number, variant: ReaderVariant) {
    return `${productId}:${variant}:${page}`;
  }

  load(productId: string, page: number, variant: ReaderVariant): Promise<string> {
    const key = this.key(productId, page, variant);
    const existing = this.entries.get(key);
    if (existing) return existing;

    const generation = this.generation;
    const promise = fetchReaderPage(productId, page, variant)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (generation !== this.generation) {
          URL.revokeObjectURL(url);
          throw new Error('Reader closed');
        }
        this.urls.add(url);
        return url;
      })
      .catch((error) => {
        if (this.entries.get(key) === promise) this.entries.delete(key);
        throw error;
      });
    this.entries.set(key, promise);
    return promise;
  }

  invalidate(productId: string, page: number, variant: ReaderVariant) {
    const key = this.key(productId, page, variant);
    const existing = this.entries.get(key);
    this.entries.delete(key);
    if (existing) {
      void existing
        .then((url) => {
          this.urls.delete(url);
          URL.revokeObjectURL(url);
        })
        .catch(() => {});
    }
  }

  clear() {
    this.generation += 1;
    for (const url of this.urls) URL.revokeObjectURL(url);
    this.urls.clear();
    this.entries.clear();
  }
}

function usePageImage(
  cache: ReaderImageCache,
  productId: string,
  page: number,
  variant: ReaderVariant,
  attempt: number,
): { url: string | null; loading: boolean; error: string | null } {
  const key = `${page}:${variant}:${attempt}`;
  const [result, setResult] = useState<{ key: string; url?: string; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    cache
      .load(productId, page, variant)
      .then((url) => {
        if (!cancelled) setResult({ key, url });
      })
      .catch((error) => {
        if (cancelled) return;
        const message =
          error instanceof ReaderError
            ? error.message
            : error instanceof Error && error.message
              ? error.message
              : 'This page could not be loaded.';
        setResult({ key, error: message });
      });
    return () => {
      cancelled = true;
    };
  }, [cache, productId, page, variant, key, attempt]);

  if (result?.key === key) {
    return {
      url: result.url ?? null,
      error: result.error ?? null,
      loading: !result.url && !result.error,
    };
  }
  return { url: null, error: null, loading: true };
}

// ============================================================
// Page image
// ============================================================

interface PageImageProps {
  productId: string;
  page: number;
  cache: ReaderImageCache;
}

function PageImage({ productId, page, cache }: PageImageProps) {
  const [attempt, setAttempt] = useState(0);
  const { url, loading, error } = usePageImage(cache, productId, page, 'page', attempt);

  if (error) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-100 p-4 text-center text-slate-700">
        <AlertTriangle size={22} className="text-amber-500" />
        <p className="max-w-[28ch] text-xs font-medium">{error}</p>
        <button
          type="button"
          onClick={() => {
            cache.invalidate(productId, page, 'page');
            setAttempt((value) => value + 1);
          }}
          className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-700"
        >
          <RefreshCw size={12} />
          Try again
        </button>
      </div>
    );
  }

  if (loading || !url) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-slate-200">
        <Loader2 size={24} className="animate-spin text-slate-500" />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={`Page ${page}`}
      draggable={false}
      className="absolute inset-0 h-full w-full select-none bg-white"
    />
  );
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function rectFromPoints(ax: number, ay: number, bx: number, by: number): ReaderRect {
  return {
    x: round4(Math.min(ax, bx)),
    y: round4(Math.min(ay, by)),
    width: round4(Math.abs(bx - ax)),
    height: round4(Math.abs(by - ay)),
  };
}

interface PageSlotProps {
  productId: string;
  page: number;
  width: number;
  height: number;
  cache: ReaderImageCache;
  /** Single-page mode mounts immediately; continuous mode loads near the viewport. */
  immediate: boolean;
  rootRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  annotations: ReaderAnnotation[];
  highlightMode: boolean;
  onCreateHighlight?: (page: number, rect: ReaderRect) => void;
  onOpenNotes?: () => void;
}

interface HighlightDrag {
  pointerId: number;
  startX: number;
  startY: number;
}

function PageSlot({
  productId,
  page,
  width,
  height,
  cache,
  immediate,
  rootRef,
  className,
  annotations,
  highlightMode,
  onCreateHighlight,
  onOpenNotes,
}: PageSlotProps) {
  const ref = useRef<HTMLDivElement>(null);
  const dragRef = useRef<HighlightDrag | null>(null);
  const [visible, setVisible] = useState(immediate);
  const [draft, setDraft] = useState<ReaderRect | null>(null);

  useEffect(() => {
    if (!highlightMode) {
      dragRef.current = null;
      setDraft(null);
    }
  }, [highlightMode]);

  useEffect(() => {
    if (immediate) {
      setVisible(true);
      return;
    }
    if (visible) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: rootRef?.current ?? null, rootMargin: '1200px 0px', threshold: 0.01 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [immediate, visible, rootRef]);

  const pointFromEvent = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el) return null;
    const bounds = el.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return {
      x: clamp01((event.clientX - bounds.left) / bounds.width),
      y: clamp01((event.clientY - bounds.top) / bounds.height),
    };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!highlightMode) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = pointFromEvent(event);
    if (!point) return;
    event.preventDefault();
    dragRef.current = { pointerId: event.pointerId, startX: point.x, startY: point.y };
    setDraft(null);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional; dragging still works while over the page.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = pointFromEvent(event);
    if (!point) return;
    setDraft(rectFromPoints(drag.startX, drag.startY, point.x, point.y));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (commit) {
      const point = pointFromEvent(event);
      if (point) {
        const rect = rectFromPoints(drag.startX, drag.startY, point.x, point.y);
        // Ignore tiny accidental taps; a highlight should span a readable area.
        if (rect.width >= 0.01 && rect.height >= 0.004) {
          onCreateHighlight?.(page, rect);
        }
      }
    }
    setDraft(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore capture cleanup failures.
    }
  };

  const highlights = annotations.filter((annotation) => annotation.kind === 'highlight');
  const bookmarks = annotations.filter((annotation) => annotation.kind === 'bookmark');
  const notes = annotations.filter((annotation) => annotation.kind === 'note');

  return (
    <div
      ref={ref}
      data-page={page}
      className={cn(
        'relative overflow-hidden rounded-sm bg-white shadow-[0_10px_40px_rgba(0,0,0,0.45)] ring-1 ring-black/30',
        className,
      )}
      style={{ width, height }}
    >
      {visible ? (
        <PageImage productId={productId} page={page} cache={cache} />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-200">
          <span className="text-xs font-medium text-slate-500">Page {page}</span>
        </div>
      )}

      {/* Saved highlights, notes and bookmark markers */}
      <div className="pointer-events-none absolute inset-0 z-10">
        {highlights.map((annotation) => {
          const hex = readerHighlightHex(annotation.color);
          return annotation.rects.map((rect, index) => (
            <div
              key={`${annotation.id}-${index}`}
              className="absolute rounded-[2px]"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`,
                backgroundColor: `${hex}66`,
                boxShadow: `inset 0 0 0 1px ${hex}`,
                mixBlendMode: 'multiply',
              }}
            />
          ));
        })}

        {(bookmarks.length > 0 || notes.length > 0) && (
          <div className="absolute right-2 top-2 flex flex-col items-end gap-1">
            {bookmarks.length > 0 && (
              <span
                className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-amber-300 shadow"
                title="Bookmarked page"
              >
                <Star size={13} fill="currentColor" />
              </span>
            )}
            {notes.length > 0 && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenNotes?.();
                }}
                className="pointer-events-auto inline-flex h-6 items-center gap-1 rounded-full bg-black/65 px-2 text-[10px] font-semibold shadow transition hover:bg-black/80"
                style={{ color: readerHighlightHex(notes[0].color) }}
                aria-label={`View ${notes.length} ${notes.length === 1 ? 'note' : 'notes'} on page ${page}`}
                title={`${notes.length} ${notes.length === 1 ? 'note' : 'notes'} on this page`}
              >
                <StickyNote size={12} />
                {notes.length > 1 ? notes.length : null}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Highlight drawing surface */}
      {highlightMode && (
        <div
          className="absolute inset-0 z-20 cursor-crosshair touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => endDrag(event, true)}
          onPointerCancel={(event) => endDrag(event, false)}
        >
          {draft && (
            <div
              className="pointer-events-none absolute rounded-[2px] border border-amber-300 bg-amber-300/30"
              style={{
                left: `${draft.x * 100}%`,
                top: `${draft.y * 100}%`,
                width: `${draft.width * 100}%`,
                height: `${draft.height * 100}%`,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================
// Thumbnails
// ============================================================

interface ThumbImageProps {
  productId: string;
  page: number;
  cache: ReaderImageCache;
}

function ThumbImage({ productId, page, cache }: ThumbImageProps) {
  const { url, loading, error } = usePageImage(cache, productId, page, 'thumb', 0);

  if (error) {
    return (
      <div className="absolute inset-0 flex items-center justify-center bg-slate-200 text-slate-500">
        <AlertTriangle size={16} />
      </div>
    );
  }
  if (loading || !url) {
    return <div className="absolute inset-0 flex items-center justify-center bg-slate-200" />;
  }
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      className="absolute inset-0 h-full w-full select-none object-contain"
    />
  );
}

interface ThumbItemProps {
  productId: string;
  meta: ReaderPageMeta;
  active: boolean;
  cache: ReaderImageCache;
  rootRef: RefObject<HTMLDivElement | null>;
  onSelect: (page: number) => void;
}

function ThumbItem({ productId, meta, active, cache, rootRef, onSelect }: ThumbItemProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visible) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: rootRef.current, rootMargin: '400px 0px', threshold: 0.01 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, rootRef]);

  return (
    <button
      ref={ref}
      type="button"
      data-thumb={meta.page}
      onClick={() => onSelect(meta.page)}
      aria-label={`Go to page ${meta.page}`}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative block w-full rounded-lg p-1 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
        active ? 'bg-primary/15 ring-1 ring-primary/50' : 'hover:bg-white/5',
      )}
    >
      <div
        className="relative w-full overflow-hidden rounded-sm bg-white/90 shadow-sm ring-1 ring-black/20"
        style={{ aspectRatio: `${meta.width} / ${meta.height}` }}
      >
        {visible ? (
          <ThumbImage productId={productId} page={meta.page} cache={cache} />
        ) : (
          <div className="absolute inset-0 animate-pulse bg-slate-300/80" />
        )}
      </div>
      <span
        className={cn(
          'absolute bottom-2 right-2 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none',
          active ? 'bg-primary text-primary-foreground' : 'bg-black/75 text-white',
        )}
      >
        {meta.page}
      </span>
    </button>
  );
}

interface ThumbnailPanelProps {
  productId: string;
  pages: ReaderPageMeta[];
  currentPage: number;
  cache: ReaderImageCache;
  onSelect: (page: number) => void;
  onClose?: () => void;
}

function ThumbnailPanel({
  productId,
  pages,
  currentPage,
  cache,
  onSelect,
  onClose,
}: ThumbnailPanelProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(`[data-thumb="${currentPage}"]`);
    active?.scrollIntoView({ block: 'nearest' });
  }, [currentPage]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Pages · {pages.length}
        </span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close thumbnails"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        )}
      </div>
      <div
        ref={listRef}
        className="custom-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto p-2"
      >
        {pages.map((meta) => (
          <ThumbItem
            key={meta.page}
            productId={productId}
            meta={meta}
            active={meta.page === currentPage}
            cache={cache}
            rootRef={listRef}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
}

// ============================================================
// Small UI helpers
// ============================================================

const ICON_BUTTON =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-35';
const CHIP_BUTTON =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-35';
const CHIP_IDLE = 'text-slate-300 hover:bg-white/10 hover:text-white';
const CHIP_ACTIVE = 'bg-white/15 text-white ring-1 ring-white/10';

function ToolbarDivider() {
  return <span className="mx-0.5 h-5 w-px shrink-0 bg-white/10" aria-hidden="true" />;
}

function ErrorState({
  message,
  status,
  code,
  productId,
  onRetry,
}: {
  message: string;
  status: number;
  code: string;
  productId: string;
  onRetry?: () => void;
}) {
  const location = useLocation();
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#0b0d12] p-6 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#151821] p-6 text-center shadow-2xl">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
          <AlertTriangle size={22} />
        </div>
        <h1 className="text-base font-semibold text-white">Can&apos;t open the reader</h1>
        <p className="mt-2 text-sm text-slate-400">{message}</p>

        {code === 'PURCHASE_REQUIRED' && (
          <p className="mt-2 text-xs text-slate-500">
            The reader is available to buyers and to the seller of this listing.
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {status === 401 ? (
            <Link
              to="/login"
              state={{ from: location }}
              className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
            >
              Sign in
            </Link>
          ) : onRetry && status !== 403 ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
            >
              <RefreshCw size={14} />
              Try again
            </button>
          ) : null}
          <Link
            to={productId ? `/products/${productId}` : '/library'}
            className="inline-flex h-9 items-center justify-center rounded-lg border border-white/15 px-4 text-sm font-semibold text-slate-200 transition hover:bg-white/10"
          >
            {productId ? 'Back to product' : 'Go to library'}
          </Link>
        </div>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-3 bg-[#0b0d12] text-slate-200">
      <Loader2 size={28} className="animate-spin text-primary" />
      <p className="text-sm font-medium text-slate-400">Opening in Kith Reader…</p>
    </div>
  );
}

// ============================================================
// Side panel: contents, search and annotations
// ============================================================

function HighlightedSnippet({ text, query }: { text: string; query: string }) {
  const terms = Array.from(new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean)));
  if (terms.length === 0) return <>{text}</>;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  let regex: RegExp;
  try {
    regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  } catch {
    return <>{text}</>;
  }
  const parts = text.split(regex);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded bg-amber-300/30 px-0.5 text-amber-100">
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function SearchPanel({
  productId,
  onSelectPage,
}: {
  productId: string;
  onSelectPage: (page: number) => void;
}) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<ReaderSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < 2) {
      setResult(null);
      setError(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    setError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchReader(productId, trimmed, controller.signal)
        .then((response) => {
          if (controller.signal.aborted) return;
          setResult(response);
          setSearching(false);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setError(err instanceof Error && err.message ? err.message : 'Search failed. Please try again.');
          setResult(null);
          setSearching(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [productId, trimmed]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-white/10 p-2">
        <div className="relative">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
          />
          <input
            type="text"
            inputMode="search"
            enterKeyHint="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search inside this book"
            aria-label="Search inside this book"
            className="h-9 w-full rounded-lg border border-white/10 bg-black/30 pl-8 pr-8 text-xs text-white outline-none transition placeholder:text-slate-500 focus:border-primary"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResult(null);
                setError(null);
              }}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-white"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
        {trimmed.length < 2 ? (
          <p className="px-1 py-3 text-xs leading-relaxed text-slate-500">
            Type at least two characters to search the text of this PDF.
          </p>
        ) : searching && !result ? (
          <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
            <Loader2 size={14} className="animate-spin" />
            Searching…
          </div>
        ) : error ? (
          <p className="px-1 py-3 text-xs leading-relaxed text-amber-300">{error}</p>
        ) : result ? (
          result.results.length === 0 ? (
            <p className="px-1 py-3 text-xs text-slate-500">
              No matches for “{result.query}”.
            </p>
          ) : (
            <>
              <p className="flex items-center gap-2 px-1 pb-2 text-[11px] text-slate-500">
                <span>
                  {result.totalPages} {result.totalPages === 1 ? 'page' : 'pages'} with matches
                  {result.truncated ? ` · showing first ${result.results.length}` : ''}
                </span>
                {searching && <Loader2 size={11} className="animate-spin" />}
              </p>
              <ul className="space-y-1.5">
                {result.results.map((entry) => (
                  <li key={entry.page}>
                    <button
                      type="button"
                      onClick={() => onSelectPage(entry.page)}
                      className="block w-full rounded-lg border border-white/5 bg-white/[0.03] p-2 text-left transition hover:border-white/15 hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <span className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-300">
                        <span>Page {entry.page}</span>
                        <span className="text-[10px] font-normal text-slate-500">
                          {entry.count} {entry.count === 1 ? 'match' : 'matches'}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs leading-relaxed text-slate-400">
                        <HighlightedSnippet text={entry.snippet} query={result.query} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {result.truncated && (
                <p className="px-1 pt-2 text-[11px] leading-relaxed text-slate-500">
                  Refine your search to narrow down the pages.
                </p>
              )}
            </>
          )
        ) : null}
      </div>
    </div>
  );
}

function OutlineList({
  items,
  currentPage,
  onSelectPage,
  depth = 0,
}: {
  items: ReaderOutlineItem[];
  currentPage: number;
  onSelectPage: (page: number) => void;
  depth?: number;
}) {
  return (
    <ul className={cn(depth > 0 && 'ml-2.5 border-l border-white/10 pl-2')}>
      {items.map((item, index) => {
        const clickable = item.page !== null;
        const active = clickable && item.page === currentPage;
        return (
          <li key={`${depth}-${index}-${item.title}`}>
            <button
              type="button"
              disabled={!clickable}
              onClick={() => {
                if (item.page !== null) onSelectPage(item.page);
              }}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                clickable
                  ? active
                    ? 'bg-primary/15 text-white ring-1 ring-primary/40'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  : 'cursor-default text-slate-500',
              )}
            >
              <span className={cn('min-w-0 break-words', depth > 0 && 'text-[11px]')}>
                {item.title}
              </span>
              {item.page !== null && (
                <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
                  {item.page}
                </span>
              )}
            </button>
            {item.children.length > 0 && (
              <OutlineList
                items={item.children}
                currentPage={currentPage}
                onSelectPage={onSelectPage}
                depth={depth + 1}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function annotationLabel(kind: ReaderAnnotation['kind']): string {
  if (kind === 'bookmark') return 'Bookmark';
  if (kind === 'note') return 'Note';
  return 'Highlight';
}

function AnnotationCard({
  annotation,
  currentPage,
  deleting,
  onJump,
  onSaveNote,
  onDelete,
}: {
  annotation: ReaderAnnotation;
  currentPage: number;
  deleting: boolean;
  onJump: (page: number) => void;
  onSaveNote: (id: string, note: string) => Promise<boolean>;
  onDelete: (annotation: ReaderAnnotation) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(annotation.note);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(annotation.note);
  }, [annotation.note, editing]);

  const Icon =
    annotation.kind === 'bookmark'
      ? Star
      : annotation.kind === 'note'
        ? StickyNote
        : Highlighter;
  const hex = annotation.kind === 'bookmark' ? undefined : readerHighlightHex(annotation.color);
  const isPageActive = annotation.page === currentPage;
  const saveDisabled = saving || (annotation.kind === 'note' && !draft.trim());

  const save = async () => {
    if (saveDisabled) return;
    setSaving(true);
    const ok = await onSaveNote(annotation.id, draft);
    setSaving(false);
    if (ok) setEditing(false);
  };

  return (
    <div
      className={cn(
        'rounded-lg border bg-white/[0.03] p-2.5 transition',
        isPageActive ? 'border-primary/40' : 'border-white/10',
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onJump(annotation.page)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          title={`Go to page ${annotation.page}`}
        >
          <span
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
            style={
              hex
                ? { backgroundColor: `${hex}33`, color: hex }
                : { backgroundColor: 'rgba(251, 191, 36, 0.15)', color: '#fcd34d' }
            }
          >
            <Icon size={13} fill={annotation.kind === 'bookmark' ? 'currentColor' : 'none'} />
          </span>
          <span className="truncate text-[11px] font-semibold uppercase tracking-wide text-slate-300">
            {annotationLabel(annotation.kind)}
          </span>
          <span className="shrink-0 text-[11px] text-slate-500">Page {annotation.page}</span>
        </button>
        <button
          type="button"
          onClick={() => onDelete(annotation)}
          disabled={deleting}
          aria-label={`Delete ${annotationLabel(annotation.kind).toLowerCase()} on page ${annotation.page}`}
          title="Delete"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition hover:bg-white/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
        </button>
      </div>

      {annotation.kind !== 'bookmark' && annotation.quote && (
        <p className="mt-1.5 border-l-2 border-white/15 pl-2 text-[11px] italic leading-relaxed text-slate-400">
          “{annotation.quote}”
        </p>
      )}

      {annotation.kind !== 'bookmark' &&
        (editing ? (
          <div className="mt-2">
            <textarea
              autoFocus
              rows={3}
              maxLength={4000}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setDraft(annotation.note);
                  setEditing(false);
                }
              }}
              placeholder="Write a note…"
              className="w-full resize-y rounded-md border border-white/10 bg-black/30 p-2 text-xs text-white outline-none transition placeholder:text-slate-500 focus:border-primary"
            />
            <div className="mt-1.5 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDraft(annotation.note);
                  setEditing(false);
                }}
                disabled={saving}
                className="inline-flex h-7 items-center rounded-md border border-white/15 px-2.5 text-[11px] font-semibold text-slate-300 transition hover:bg-white/10 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void save();
                }}
                disabled={saveDisabled}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-[11px] font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {saving && <Loader2 size={11} className="animate-spin" />}
                Save
              </button>
            </div>
          </div>
        ) : (
          <>
            {annotation.note && (
              <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-300">
                {annotation.note}
              </p>
            )}
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="mt-1.5 text-[11px] font-medium text-primary transition hover:underline"
            >
              {annotation.note ? 'Edit note' : 'Add note'}
            </button>
          </>
        ))}
    </div>
  );
}

interface ReaderSidebarProps {
  productId: string;
  outline: ReaderOutlineItem[];
  currentPage: number;
  annotations: ReaderAnnotation[];
  annotationsLoading: boolean;
  annotationsError: string | null;
  onRetryAnnotations: () => void;
  activeTab: SideTab;
  onTabChange: (tab: SideTab) => void;
  onSelectPage: (page: number) => void;
  onSaveNote: (id: string, note: string) => Promise<boolean>;
  onDeleteAnnotation: (annotation: ReaderAnnotation) => void;
  deletingId: string | null;
  onClose?: () => void;
}

function ReaderSidebar({
  productId,
  outline,
  currentPage,
  annotations,
  annotationsLoading,
  annotationsError,
  onRetryAnnotations,
  activeTab,
  onTabChange,
  onSelectPage,
  onSaveNote,
  onDeleteAnnotation,
  deletingId,
  onClose,
}: ReaderSidebarProps) {
  const sorted = useMemo(
    () =>
      [...annotations].sort(
        (a, b) =>
          a.page - b.page ||
          (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
          a.id.localeCompare(b.id),
      ),
    [annotations],
  );
  const bookmarks = sorted.filter((annotation) => annotation.kind === 'bookmark');
  const marked = sorted.filter((annotation) => annotation.kind !== 'bookmark');

  const tabs: Array<{ id: SideTab; label: string; icon: typeof Search; count?: number }> = [
    { id: 'contents', label: 'Contents', icon: ListTree },
    { id: 'search', label: 'Search', icon: Search },
    { id: 'notes', label: 'Notes', icon: StickyNote, count: annotations.length },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-2 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1" role="tablist" aria-label="Reader panel">
          {tabs.map((tab) => {
            const TabIcon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  'inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  active
                    ? 'bg-white/10 text-white ring-1 ring-white/10'
                    : 'text-slate-400 hover:bg-white/5 hover:text-white',
                )}
              >
                <TabIcon size={13} className="shrink-0" />
                <span className="truncate">{tab.label}</span>
                {tab.count !== undefined && tab.count > 0 && (
                  <span className="ml-0.5 rounded-full bg-white/10 px-1.5 text-[10px] font-semibold tabular-nums text-slate-300">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={15} />
          </button>
        )}
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          className={cn(
            'custom-scrollbar h-full overflow-y-auto p-2',
            activeTab !== 'contents' && 'hidden',
          )}
          role="tabpanel"
          aria-label="Contents"
        >
          {outline.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-slate-500">
              <ListTree size={20} />
              <p className="text-xs leading-relaxed">
                This PDF has no table of contents. Use the page thumbnails to jump around.
              </p>
            </div>
          ) : (
            <OutlineList
              items={outline}
              currentPage={currentPage}
              onSelectPage={onSelectPage}
            />
          )}
        </div>

        <div
          className={cn(
            'h-full min-h-0',
            activeTab === 'search' ? 'flex flex-col' : 'hidden',
          )}
          role="tabpanel"
          aria-label="Search"
        >
          <SearchPanel productId={productId} onSelectPage={onSelectPage} />
        </div>

        <div
          className={cn(
            'custom-scrollbar h-full overflow-y-auto p-2',
            activeTab !== 'notes' && 'hidden',
          )}
          role="tabpanel"
          aria-label="Notes and bookmarks"
        >
          {annotationsLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
              <Loader2 size={14} className="animate-spin" />
              Loading your notes…
            </div>
          ) : annotationsError ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
              <AlertTriangle size={18} className="text-amber-400" />
              <p className="text-xs leading-relaxed text-slate-400">{annotationsError}</p>
              <button
                type="button"
                onClick={onRetryAnnotations}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-semibold text-white transition hover:bg-white/20"
              >
                <RefreshCw size={12} />
                Try again
              </button>
            </div>
          ) : annotations.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-slate-500">
              <StickyNote size={20} />
              <p className="text-xs leading-relaxed">
                No bookmarks, highlights or notes yet. Star a page, drag across it with the
                highlighter, or add a page note. Only you can see them.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {bookmarks.length > 0 && (
                <section>
                  <h3 className="px-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Bookmarks · {bookmarks.length}
                  </h3>
                  <div className="space-y-1.5">
                    {bookmarks.map((annotation) => (
                      <AnnotationCard
                        key={annotation.id}
                        annotation={annotation}
                        currentPage={currentPage}
                        deleting={deletingId === annotation.id}
                        onJump={onSelectPage}
                        onSaveNote={onSaveNote}
                        onDelete={onDeleteAnnotation}
                      />
                    ))}
                  </div>
                </section>
              )}
              {marked.length > 0 && (
                <section>
                  <h3 className="px-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Highlights &amp; notes · {marked.length}
                  </h3>
                  <div className="space-y-1.5">
                    {marked.map((annotation) => (
                      <AnnotationCard
                        key={annotation.id}
                        annotation={annotation}
                        currentPage={currentPage}
                        deleting={deletingId === annotation.id}
                        onJump={onSelectPage}
                        onSaveNote={onSaveNote}
                        onDelete={onDeleteAnnotation}
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// Reader page
// ============================================================

export default function ReaderPage() {
  const { id = '' } = useParams<{ id: string }>();
  const isDesktop = useIsDesktop();

  const [book, setBook] = useState<ReaderBook | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; status: number; code: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [page, setPage] = useState(1);
  const pageRef = useRef(1);
  pageRef.current = page;

  const [pageInput, setPageInput] = useState('1');
  const pageInputFocusedRef = useRef(false);

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches
      ? 'continuous'
      : 'single',
  );
  const [zoomMode, setZoomMode] = useState<ZoomMode>('fit-width');
  const [customZoom, setCustomZoom] = useState(100);
  const [thumbsOpen, setThumbsOpen] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');

  // Phase 2: contents / search / annotations side panel.
  const [sideOpen, setSideOpen] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1280px)').matches : true,
  );
  const [sideTab, setSideTab] = useState<SideTab>('contents');
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(false);
  const [annotationsError, setAnnotationsError] = useState<string | null>(null);
  const [annotationsNonce, setAnnotationsNonce] = useState(0);
  const [highlightMode, setHighlightMode] = useState(false);
  const [highlightColor, setHighlightColor] = useState<ReaderAnnotationColor>('yellow');
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [noteColor, setNoteColor] = useState<ReaderAnnotationColor>('yellow');
  const [noteSaving, setNoteSaving] = useState(false);
  const [bookmarkPending, setBookmarkPending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const scrollLockRef = useRef(0);
  const savedPageRef = useRef<number | null>(null);

  const cache = useMemo(() => new ReaderImageCache(), [id]);
  useEffect(() => () => cache.clear(), [cache]);

  const [viewerSize, setViewerSize] = useState(() => ({
    width: typeof window === 'undefined' ? 1024 : window.innerWidth,
    height: typeof window === 'undefined' ? 700 : Math.max(240, window.innerHeight - 120),
  }));

  // ---- load the book ----
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setBook(null);
    setSaveState('idle');
    savedPageRef.current = null;
    setAnnotations([]);
    setAnnotationsError(null);
    setHighlightMode(false);
    setHighlightColor('yellow');
    setNoteOpen(false);
    setNoteText('');
    setDeletingId(null);
    setSideTab('contents');

    if (!id) {
      setError({ message: 'This product could not be found.', status: 404, code: 'NOT_FOUND' });
      setLoading(false);
      return;
    }

    openReaderBook(id)
      .then((data) => {
        if (cancelled) return;
        const first = Math.min(Math.max(1, data.progress?.page ?? 1), Math.max(1, data.doc.pageCount));
        savedPageRef.current = first;
        setPage(first);
        setPageInput(String(first));
        setBook(data);
        setSaveState('idle');
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ReaderError) {
          setError({ message: err.message, status: err.status, code: err.code });
        } else if (err instanceof TypeError) {
          setError({
            message: 'Could not reach the reader. Check your connection and try again.',
            status: 0,
            code: 'NETWORK',
          });
        } else {
          setError({
            message: err instanceof Error && err.message ? err.message : 'Could not open this book.',
            status: 0,
            code: 'READER_FAILED',
          });
        }
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadNonce]);

  const pageCount = book?.doc.pageCount ?? 0;

  const pages = useMemo<ReaderPageMeta[]>(() => {
    if (!book) return [];
    const byNumber = new Map<number, ReaderPageMeta>();
    for (const meta of book.doc.pages) {
      if (Number.isInteger(meta.page) && meta.page >= 1) byNumber.set(meta.page, meta);
    }
    const list: ReaderPageMeta[] = [];
    for (let number = 1; number <= book.doc.pageCount; number += 1) {
      list.push(byNumber.get(number) ?? { page: number, ...FALLBACK_PAGE });
    }
    return list;
  }, [book]);

  // ---- measure the viewer ----
  useEffect(() => {
    const el = viewerRef.current;
    if (!el) return;
    const update = () =>
      setViewerSize({
        width: el.clientWidth,
        height: el.clientHeight,
      });
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [book]);

  // ---- fullscreen tracking ----
  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.();
      } else {
        void rootRef.current?.requestFullscreen?.();
      }
    } catch {
      // Fullscreen can be blocked by the browser (e.g. iOS Safari); the reader still works.
    }
  }, []);

  // ---- navigation ----
  const goToPage = useCallback(
    (target: number) => {
      if (pageCount < 1) return;
      const next = Math.min(Math.max(1, Math.round(target)), pageCount);
      setPage(next);
      setPageInput(String(next));
      if (viewMode === 'continuous') {
        const el = viewerRef.current?.querySelector<HTMLElement>(`[data-page="${next}"]`);
        if (el) {
          scrollLockRef.current = Date.now() + 200;
          el.scrollIntoView({ block: 'start' });
        }
      }
    },
    [pageCount, viewMode],
  );

  const handleScroll = useCallback(() => {
    if (viewMode !== 'continuous' || !book) return;
    if (Date.now() < scrollLockRef.current) return;
    const root = viewerRef.current;
    if (!root) return;
    const max = book.doc.pageCount;
    if (max < 1) return;
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
      setPage(max);
      return;
    }
    const anchor = root.getBoundingClientRect().top + root.clientHeight * 0.35;
    let current = 1;
    const nodes = root.querySelectorAll<HTMLElement>('[data-page]');
    for (const node of nodes) {
      if (node.getBoundingClientRect().top <= anchor) {
        const value = Number(node.dataset.page);
        if (Number.isFinite(value) && value > 0) current = value;
      } else {
        break;
      }
    }
    setPage((previous) => (previous === current ? previous : current));
  }, [book, viewMode]);

  const onViewerScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      handleScroll();
    });
  }, [handleScroll]);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  // Keep the page input in step while the reader scrolls.
  useEffect(() => {
    if (!pageInputFocusedRef.current) setPageInput(String(page));
  }, [page]);

  // Jump to the current page when the book opens or when switching into continuous mode.
  useEffect(() => {
    if (!book || viewMode !== 'continuous') return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        const el = viewerRef.current?.querySelector<HTMLElement>(`[data-page="${pageRef.current}"]`);
        if (el) {
          scrollLockRef.current = Date.now() + 200;
          el.scrollIntoView({ block: 'start' });
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(first);
      if (second) window.cancelAnimationFrame(second);
    };
  }, [book, viewMode]);

  // ---- zoom ----
  const pad = isDesktop ? 24 : 12;
  const availWidth = Math.max(120, viewerSize.width - pad * 2);
  const availHeight = Math.max(120, viewerSize.height - pad * 2);

  const factorFor = useCallback(
    (meta: ReaderPageMeta): number => {
      if (zoomMode === 'custom') return customZoom / 100;
      const baseWidth = meta.width * CSS_PX_PER_POINT;
      const baseHeight = meta.height * CSS_PX_PER_POINT;
      if (zoomMode === 'fit-page') {
        return Math.min(availWidth / baseWidth, availHeight / baseHeight);
      }
      return availWidth / baseWidth;
    },
    [zoomMode, customZoom, availWidth, availHeight],
  );

  const currentMeta = pages[Math.min(Math.max(1, page), pages.length) - 1] ?? null;
  const displayZoom = Math.max(
    10,
    Math.round((currentMeta ? factorFor(currentMeta) : 1) * 100),
  );

  const zoomToCustom = useCallback(
    (nextPercent: number) => {
      setZoomMode('custom');
      setCustomZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(nextPercent))));
    },
    [],
  );

  const zoomIn = useCallback(() => {
    const base = zoomMode === 'custom' ? customZoom : displayZoom;
    zoomToCustom(base + ZOOM_STEP);
  }, [zoomMode, customZoom, displayZoom, zoomToCustom]);

  const zoomOut = useCallback(() => {
    const base = zoomMode === 'custom' ? customZoom : displayZoom;
    zoomToCustom(base - ZOOM_STEP);
  }, [zoomMode, customZoom, displayZoom, zoomToCustom]);

  // ---- progress saving (debounced) ----
  useEffect(() => {
    if (!book) return;
    if (savedPageRef.current === null) {
      savedPageRef.current = page;
      return;
    }
    if (savedPageRef.current === page) return;
    setSaveState('pending');
    const timer = window.setTimeout(() => {
      setSaveState('saving');
      saveReaderProgress(book.productId, page)
        .then(() => {
          savedPageRef.current = page;
          setSaveState('saved');
        })
        .catch(() => {
          setSaveState('error');
        });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [book, page]);

  // Flush the last page on unmount so leaving right after a jump doesn't lose progress.
  useEffect(
    () => () => {
      const last = savedPageRef.current;
      const latest = pageRef.current;
      if (last !== null && last !== latest) {
        void saveReaderProgress(id, latest).catch(() => {});
      }
    },
    [id],
  );

  // ---- prefetch neighbours in single-page mode ----
  useEffect(() => {
    if (!book || viewMode !== 'single') return;
    for (const neighbour of [page + 1, page - 1]) {
      if (neighbour >= 1 && neighbour <= book.doc.pageCount) {
        void cache.load(book.productId, neighbour, 'page').catch(() => {});
      }
    }
  }, [book, page, viewMode, cache]);

  // ---- load the reader's annotations for this book ----
  const annotationsProductId = book?.productId ?? null;
  useEffect(() => {
    if (!annotationsProductId) return;
    let cancelled = false;
    setAnnotationsLoading(true);
    setAnnotationsError(null);
    listReaderAnnotations(annotationsProductId)
      .then((list) => {
        if (cancelled) return;
        setAnnotations(Array.isArray(list) ? list : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAnnotations([]);
        setAnnotationsError(
          err instanceof Error && err.message
            ? err.message
            : 'Could not load your notes and bookmarks.',
        );
      })
      .finally(() => {
        if (!cancelled) setAnnotationsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [annotationsProductId, reloadNonce, annotationsNonce]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, ReaderAnnotation[]>();
    for (const annotation of annotations) {
      const list = map.get(annotation.page);
      if (list) list.push(annotation);
      else map.set(annotation.page, [annotation]);
    }
    return map;
  }, [annotations]);

  const bookmarkByPage = useMemo(() => {
    const map = new Map<number, ReaderAnnotation>();
    for (const annotation of annotations) {
      if (annotation.kind === 'bookmark') map.set(annotation.page, annotation);
    }
    return map;
  }, [annotations]);

  const addAnnotation = useCallback((annotation: ReaderAnnotation) => {
    setAnnotations((previous) => {
      if (previous.some((item) => item.id === annotation.id)) {
        return previous.map((item) => (item.id === annotation.id ? annotation : item));
      }
      return [...previous, annotation];
    });
  }, []);

  const toggleBookmark = useCallback(async () => {
    if (!book || bookmarkPending) return;
    const existing = bookmarkByPage.get(page);
    setBookmarkPending(true);
    try {
      if (existing) {
        await deleteReaderAnnotation(existing.id);
        setAnnotations((previous) => previous.filter((item) => item.id !== existing.id));
      } else {
        const created = await createReaderAnnotation(book.productId, {
          kind: 'bookmark',
          page,
        });
        addAnnotation(created);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not update bookmark.');
    } finally {
      setBookmarkPending(false);
    }
  }, [book, bookmarkPending, bookmarkByPage, page, addAnnotation]);

  const handleCreateHighlight = useCallback(
    async (targetPage: number, rect: ReaderRect) => {
      if (!book) return;
      try {
        const created = await createReaderAnnotation(book.productId, {
          kind: 'highlight',
          page: targetPage,
          color: highlightColor,
          rects: [rect],
        });
        addAnnotation(created);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not save highlight.');
      }
    },
    [book, highlightColor, addAnnotation],
  );

  const openNoteComposer = useCallback(() => {
    setNoteText('');
    setNoteColor(highlightColor);
    setNoteOpen(true);
  }, [highlightColor]);

  const handleSaveNote = useCallback(async () => {
    if (!book || noteSaving) return;
    const text = noteText.trim();
    if (!text) return;
    setNoteSaving(true);
    try {
      const created = await createReaderAnnotation(book.productId, {
        kind: 'note',
        page,
        color: noteColor,
        note: text,
      });
      addAnnotation(created);
      setNoteOpen(false);
      setNoteText('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save note.');
    } finally {
      setNoteSaving(false);
    }
  }, [book, noteSaving, noteText, page, noteColor, addAnnotation]);

  const handleUpdateAnnotationNote = useCallback(
    async (annotationId: string, note: string): Promise<boolean> => {
      try {
        const updated = await updateReaderAnnotation(annotationId, { note });
        addAnnotation(updated);
        return true;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not update note.');
        return false;
      }
    },
    [addAnnotation],
  );

  const handleDeleteAnnotation = useCallback(
    async (annotation: ReaderAnnotation) => {
      if (deletingId) return;
      setDeletingId(annotation.id);
      try {
        await deleteReaderAnnotation(annotation.id);
        setAnnotations((previous) => previous.filter((item) => item.id !== annotation.id));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not delete annotation.');
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId],
  );

  const toggleSidePanel = useCallback(() => {
    setSideOpen((value) => {
      const next = !value;
      if (next && !isDesktop) setThumbsOpen(false);
      return next;
    });
  }, [isDesktop]);

  const toggleThumbsPanel = useCallback(() => {
    setThumbsOpen((value) => {
      const next = !value;
      if (next && !isDesktop) setSideOpen(false);
      return next;
    });
  }, [isDesktop]);

  const openNotesPanel = useCallback(() => {
    setSideTab('notes');
    setSideOpen(true);
    if (!isDesktop) setThumbsOpen(false);
  }, [isDesktop]);

  const jumpToPage = useCallback(
    (target: number) => {
      goToPage(target);
      if (!isDesktop) {
        setThumbsOpen(false);
        setSideOpen(false);
      }
    },
    [goToPage, isDesktop],
  );

  // ---- keyboard shortcuts ----
  useEffect(() => {
    if (!book) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      switch (event.key) {
        case 'ArrowRight':
        case 'ArrowDown':
        case 'PageDown':
          event.preventDefault();
          goToPage(pageRef.current + 1);
          break;
        case 'ArrowLeft':
        case 'ArrowUp':
        case 'PageUp':
          event.preventDefault();
          goToPage(pageRef.current - 1);
          break;
        case 'Home':
          event.preventDefault();
          goToPage(1);
          break;
        case 'End':
          event.preventDefault();
          goToPage(book.doc.pageCount);
          break;
        case '+':
        case '=':
          event.preventDefault();
          zoomIn();
          break;
        case '-':
        case '_':
          event.preventDefault();
          zoomOut();
          break;
        case '0':
          event.preventDefault();
          setZoomMode('fit-width');
          break;
        case 'f':
        case 'F':
          event.preventDefault();
          toggleFullscreen();
          break;
        case 'b':
        case 'B':
          event.preventDefault();
          void toggleBookmark();
          break;
        case 'h':
        case 'H':
          event.preventDefault();
          setHighlightMode((value) => !value);
          break;
        case 'Escape':
          if (noteOpen) setNoteOpen(false);
          else if (highlightMode) setHighlightMode(false);
          else if (thumbsOpen && !isDesktop) setThumbsOpen(false);
          else if (sideOpen && !isDesktop) setSideOpen(false);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    book,
    goToPage,
    zoomIn,
    zoomOut,
    toggleFullscreen,
    toggleBookmark,
    noteOpen,
    highlightMode,
    thumbsOpen,
    sideOpen,
    isDesktop,
  ]);

  const choosePage = useCallback(
    (target: number) => {
      goToPage(target);
      if (!isDesktop) setThumbsOpen(false);
    },
    [goToPage, isDesktop],
  );

  const commitPageInput = useCallback(() => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isFinite(parsed)) {
      goToPage(parsed);
    } else {
      setPageInput(String(pageRef.current));
    }
  }, [pageInput, goToPage]);

  const handleDownload = useCallback(async () => {
    if (!book || downloading) return;
    setDownloading(true);
    try {
      await downloadProduct(book.productId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download failed. Please try again.');
    } finally {
      setDownloading(false);
    }
  }, [book, downloading]);

  // ---- render ----
  if (loading) return <LoadingState />;

  if (error || !book) {
    return (
      <ErrorState
        message={error?.message ?? 'Could not open this book.'}
        status={error?.status ?? 0}
        code={error?.code ?? 'READER_FAILED'}
        productId={id}
        onRetry={() => setReloadNonce((value) => value + 1)}
      />
    );
  }

  const doc = book.doc;
  const title = doc.title || book.title || 'Untitled';
  const isSingle = viewMode === 'single';
  const activeMeta = currentMeta ?? { page, ...FALLBACK_PAGE };
  const activeFactor = factorFor(activeMeta);
  const activeWidth = Math.max(60, Math.round(activeMeta.width * CSS_PX_PER_POINT * activeFactor));
  const activeHeight = Math.max(60, Math.round(activeMeta.height * CSS_PX_PER_POINT * activeFactor));
  const isBookmarked = bookmarkByPage.has(page);
  const pageHasNotes = (annotationsByPage.get(page) ?? NO_ANNOTATIONS).some(
    (annotation) => annotation.kind === 'note',
  );

  const renderSidebar = (onClose?: () => void) => (
    <ReaderSidebar
      productId={book.productId}
      outline={book.outline ?? []}
      currentPage={page}
      annotations={annotations}
      annotationsLoading={annotationsLoading}
      annotationsError={annotationsError}
      onRetryAnnotations={() => setAnnotationsNonce((value) => value + 1)}
      activeTab={sideTab}
      onTabChange={setSideTab}
      onSelectPage={jumpToPage}
      onSaveNote={handleUpdateAnnotationNote}
      onDeleteAnnotation={handleDeleteAnnotation}
      deletingId={deletingId}
      onClose={onClose}
    />
  );

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[70] flex flex-col overflow-hidden bg-[#0b0d12] text-slate-100"
    >
      {/* Toolbar */}
      <header className="shrink-0 border-b border-white/10 bg-[#151821]">
        <div className="flex h-12 items-center gap-1.5 px-2 sm:gap-2 sm:px-3">
          <Link
            to={`/products/${book.productId}`}
            aria-label="Back to product"
            title="Back to product"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowLeft size={18} />
          </Link>
          <button
            type="button"
            onClick={toggleThumbsPanel}
            aria-label="Toggle page thumbnails"
            aria-pressed={thumbsOpen}
            title="Thumbnails"
            className={cn(ICON_BUTTON, thumbsOpen && 'bg-white/10 text-white')}
          >
            <PanelLeft size={18} />
          </button>

          <div className="min-w-0 flex-1 px-1">
            <p className="truncate text-sm font-semibold text-white">{title}</p>
            <p className="truncate text-[11px] leading-tight text-slate-400">
              {doc.author ? `${doc.author} · ` : ''}
              {pageCount} {pageCount === 1 ? 'page' : 'pages'}
              {book.deliveryMode === 'read_only' ? ' · Read only in Kith' : ''}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              void toggleBookmark();
            }}
            disabled={bookmarkPending}
            aria-label={isBookmarked ? 'Remove bookmark from this page' : 'Bookmark this page'}
            aria-pressed={isBookmarked}
            title={isBookmarked ? 'Remove bookmark (B)' : 'Bookmark this page (B)'}
            className={cn(
              ICON_BUTTON,
              isBookmarked && 'text-amber-300 hover:text-amber-200',
            )}
          >
            {bookmarkPending ? (
              <Loader2 size={17} className="animate-spin" />
            ) : (
              <Star size={17} fill={isBookmarked ? 'currentColor' : 'none'} />
            )}
          </button>

          <button
            type="button"
            onClick={toggleSidePanel}
            aria-label="Toggle contents, search and notes panel"
            aria-pressed={sideOpen}
            title="Contents, search and notes"
            className={cn(ICON_BUTTON, sideOpen && 'bg-white/10 text-white')}
          >
            <PanelRight size={18} />
          </button>

          {book.canDownload && (
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              title="Download file"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-semibold text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <Download size={15} />
              )}
              <span className="hidden sm:inline">{downloading ? 'Preparing…' : 'Download'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
            className={ICON_BUTTON}
          >
            {isFullscreen ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
          </button>
        </div>

        {/* Second row: page navigation, zoom, fit and view mode */}
        <div className="custom-scrollbar flex min-h-11 items-center gap-1 overflow-x-auto border-t border-white/5 px-2 py-1 sm:gap-1.5 sm:px-3">
          <button
            type="button"
            onClick={() => goToPage(page - 1)}
            disabled={page <= 1}
            aria-label="Previous page"
            title="Previous page (←)"
            className={ICON_BUTTON}
          >
            <ChevronLeft size={18} />
          </button>
          <div className="flex shrink-0 items-center gap-1 text-xs text-slate-400">
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
              onFocus={(event) => {
                pageInputFocusedRef.current = true;
                event.currentTarget.select();
              }}
              onBlur={() => {
                pageInputFocusedRef.current = false;
                commitPageInput();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  setPageInput(String(pageRef.current));
                  event.currentTarget.blur();
                }
              }}
              aria-label="Page number"
              className="h-8 w-12 rounded-md border border-white/10 bg-black/30 text-center text-sm font-semibold text-white outline-none transition focus:border-primary"
            />
            <span className="whitespace-nowrap">of {pageCount}</span>
          </div>
          <button
            type="button"
            onClick={() => goToPage(page + 1)}
            disabled={page >= pageCount}
            aria-label="Next page"
            title="Next page (→)"
            className={ICON_BUTTON}
          >
            <ChevronRight size={18} />
          </button>

          <ToolbarDivider />

          <button
            type="button"
            onClick={zoomOut}
            disabled={zoomMode === 'custom' && customZoom <= MIN_ZOOM}
            aria-label="Zoom out"
            title="Zoom out (-)"
            className={ICON_BUTTON}
          >
            <Minus size={17} />
          </button>
          <button
            type="button"
            onClick={() => zoomToCustom(100)}
            title="Reset zoom to 100%"
            aria-label={`Zoom ${displayZoom} percent`}
            className="h-8 w-14 shrink-0 rounded-md text-center text-xs font-semibold tabular-nums text-slate-200 transition hover:bg-white/10"
          >
            {displayZoom}%
          </button>
          <button
            type="button"
            onClick={zoomIn}
            disabled={zoomMode === 'custom' && customZoom >= MAX_ZOOM}
            aria-label="Zoom in"
            title="Zoom in (+)"
            className={ICON_BUTTON}
          >
            <Plus size={17} />
          </button>

          <ToolbarDivider />

          <button
            type="button"
            onClick={() => setZoomMode('fit-width')}
            aria-pressed={zoomMode === 'fit-width'}
            title="Fit width (0)"
            className={cn(CHIP_BUTTON, zoomMode === 'fit-width' ? CHIP_ACTIVE : CHIP_IDLE)}
          >
            Width
          </button>
          <button
            type="button"
            onClick={() => setZoomMode('fit-page')}
            aria-pressed={zoomMode === 'fit-page'}
            title="Fit page"
            className={cn(CHIP_BUTTON, zoomMode === 'fit-page' ? CHIP_ACTIVE : CHIP_IDLE)}
          >
            Page
          </button>

          <ToolbarDivider />

          <button
            type="button"
            onClick={() => setViewMode('single')}
            aria-pressed={isSingle}
            aria-label="Single page view"
            title="Single page"
            className={cn(CHIP_BUTTON, isSingle ? CHIP_ACTIVE : CHIP_IDLE)}
          >
            <FileText size={14} />
            <span className="hidden sm:inline">Single</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('continuous')}
            aria-pressed={!isSingle}
            aria-label="Continuous scroll view"
            title="Continuous scroll"
            className={cn(CHIP_BUTTON, !isSingle ? CHIP_ACTIVE : CHIP_IDLE)}
          >
            <List size={14} />
            <span className="hidden sm:inline">Scroll</span>
          </button>

          <ToolbarDivider />

          <button
            type="button"
            onClick={() => setHighlightMode((value) => !value)}
            aria-pressed={highlightMode}
            aria-label="Highlight tool"
            title="Highlight tool (H) — drag across the page"
            className={cn(
              CHIP_BUTTON,
              highlightMode
                ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40'
                : CHIP_IDLE,
            )}
          >
            <Highlighter size={14} />
            <span className="hidden sm:inline">Highlight</span>
          </button>
          {highlightMode &&
            READER_HIGHLIGHT_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                onClick={() => setHighlightColor(color.id)}
                aria-label={`${color.label} highlight`}
                aria-pressed={highlightColor === color.id}
                title={`${color.label} highlight`}
                className={cn(
                  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  highlightColor === color.id ? 'bg-white/15 ring-2 ring-white/70' : 'hover:bg-white/10',
                )}
              >
                <span
                  className="h-4 w-4 rounded-full border border-black/20"
                  style={{ backgroundColor: color.hex }}
                />
              </button>
            ))}
          <button
            type="button"
            onClick={openNoteComposer}
            aria-label={`Add a note on page ${page}`}
            title={`Add a note on page ${page}`}
            className={cn(CHIP_BUTTON, pageHasNotes ? 'text-amber-200 hover:bg-white/10' : CHIP_IDLE)}
          >
            <StickyNote size={14} />
            <span className="hidden sm:inline">Note</span>
          </button>

          <span className="ml-auto hidden shrink-0 items-center gap-1 pl-2 text-[11px] text-slate-400 sm:inline-flex" aria-live="polite">
            {saveState === 'saved' && (
              <>
                <Check size={12} className="text-emerald-400" />
                Saved
              </>
            )}
            {(saveState === 'pending' || saveState === 'saving') && (
              <>
                <Loader2 size={12} className="animate-spin" />
                Saving…
              </>
            )}
            {saveState === 'error' && (
              <>
                <AlertTriangle size={12} className="text-amber-400" />
                Not saved
              </>
            )}
          </span>
        </div>
      </header>

      {/* Body: thumbnails + viewer */}
      <div className="relative flex min-h-0 flex-1">
        {isDesktop && thumbsOpen && (
          <aside className="flex w-56 shrink-0 flex-col border-r border-white/10 bg-[#11141b] lg:w-64">
            <ThumbnailPanel
              productId={book.productId}
              pages={pages}
              currentPage={page}
              cache={cache}
              onSelect={choosePage}
              onClose={() => setThumbsOpen(false)}
            />
          </aside>
        )}

        <div
          ref={viewerRef}
          onScroll={onViewerScroll}
          className="custom-scrollbar relative min-h-0 min-w-0 flex-1 overflow-auto bg-[#0b0d12]"
          tabIndex={-1}
        >
          {isSingle ? (
            <div className="flex min-h-full w-full p-3 sm:p-6">
              <div className="m-auto">
                <PageSlot
                  key={`single-${page}`}
                  productId={book.productId}
                  page={page}
                  width={activeWidth}
                  height={activeHeight}
                  cache={cache}
                  immediate
                  annotations={annotationsByPage.get(page) ?? NO_ANNOTATIONS}
                  highlightMode={highlightMode}
                  onCreateHighlight={handleCreateHighlight}
                  onOpenNotes={openNotesPanel}
                />
              </div>
            </div>
          ) : (
            <div className="w-full space-y-4 p-3 sm:p-6">
              {pages.map((meta) => {
                const factor = factorFor(meta);
                const width = Math.max(
                  60,
                  Math.round(meta.width * CSS_PX_PER_POINT * factor),
                );
                const height = Math.max(
                  60,
                  Math.round(meta.height * CSS_PX_PER_POINT * factor),
                );
                return (
                  <PageSlot
                    key={meta.page}
                    productId={book.productId}
                    page={meta.page}
                    width={width}
                    height={height}
                    cache={cache}
                    immediate={false}
                    rootRef={viewerRef}
                    className="mx-auto"
                    annotations={annotationsByPage.get(meta.page) ?? NO_ANNOTATIONS}
                    highlightMode={highlightMode}
                    onCreateHighlight={handleCreateHighlight}
                    onOpenNotes={openNotesPanel}
                  />
                );
              })}
            </div>
          )}
        </div>

        {isDesktop && sideOpen && (
          <aside className="flex w-72 shrink-0 flex-col border-l border-white/10 bg-[#11141b] xl:w-80">
            {renderSidebar(() => setSideOpen(false))}
          </aside>
        )}

        {!isDesktop && thumbsOpen && (
          <div
            className="fixed inset-0 z-[80] flex"
            role="dialog"
            aria-modal="true"
            aria-label="Page thumbnails"
          >
            <button
              type="button"
              aria-label="Close thumbnails"
              className="absolute inset-0 bg-black/60"
              onClick={() => setThumbsOpen(false)}
            />
            <aside className="relative flex h-full w-64 max-w-[80vw] flex-col border-r border-white/10 bg-[#11141b] shadow-2xl">
              <ThumbnailPanel
                productId={book.productId}
                pages={pages}
                currentPage={page}
                cache={cache}
                onSelect={choosePage}
                onClose={() => setThumbsOpen(false)}
              />
            </aside>
          </div>
        )}

        {!isDesktop && sideOpen && (
          <div
            className="fixed inset-0 z-[80] flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="Contents, search and notes"
          >
            <button
              type="button"
              aria-label="Close panel"
              className="absolute inset-0 bg-black/60"
              onClick={() => setSideOpen(false)}
            />
            <aside className="relative flex h-full w-80 max-w-[88vw] flex-col border-l border-white/10 bg-[#11141b] shadow-2xl">
              {renderSidebar(() => setSideOpen(false))}
            </aside>
          </div>
        )}
      </div>

      {noteOpen && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/65 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Add a note on page ${page}`}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setNoteOpen(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#151821] p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                <StickyNote size={15} className="text-amber-300" />
                Note on page {page}
              </h2>
              <button
                type="button"
                onClick={() => setNoteOpen(false)}
                aria-label="Close note"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <X size={15} />
              </button>
            </div>
            <textarea
              autoFocus
              rows={4}
              maxLength={4000}
              value={noteText}
              onChange={(event) => setNoteText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setNoteOpen(false);
                } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void handleSaveNote();
                }
              }}
              placeholder="Write a note for this page…"
              className="mt-3 w-full resize-y rounded-lg border border-white/10 bg-black/30 p-2.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-primary"
            />
            <div className="mt-3 flex items-center gap-2">
              <span className="text-[11px] text-slate-400">Color</span>
              {READER_HIGHLIGHT_COLORS.map((color) => (
                <button
                  key={color.id}
                  type="button"
                  onClick={() => setNoteColor(color.id)}
                  aria-label={`${color.label} note`}
                  aria-pressed={noteColor === color.id}
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                    noteColor === color.id ? 'bg-white/15 ring-2 ring-white/70' : 'hover:bg-white/10',
                  )}
                >
                  <span
                    className="h-4 w-4 rounded-full border border-black/20"
                    style={{ backgroundColor: color.hex }}
                  />
                </button>
              ))}
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setNoteOpen(false)}
                className="inline-flex h-9 items-center rounded-lg border border-white/15 px-3 text-xs font-semibold text-slate-200 transition hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleSaveNote();
                }}
                disabled={noteSaving || !noteText.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {noteSaving && <Loader2 size={13} className="animate-spin" />}
                Save note
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
