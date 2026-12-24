import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronLeft, ChevronRight, ImageOff, Loader2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { largestFeedVariantUrl } from '../../lib/media/delivery';
import type { FeedPostMedia } from '../../lib/media/types';
import { useImagePreviewGestures } from '../../hooks/useImagePreviewGestures';

/**
 * Full-screen image viewer.
 *
 * Opens the largest pre-generated variant rather than the original, so the picture is
 * usually already cached from the feed and appears immediately. The tiny blur placeholder
 * fills the frame while it decodes.
 *
 * When the post has several images the viewer pages through them with a touch swipe, a
 * mouse drag, the on-screen arrows or the keyboard's left/right arrows. Wheel, pinch or
 * double-click/double-tap zooms in, and dragging/swiping moves the zoomed image around.
 */
export default function MediaLightbox({
  item,
  current,
  items = [],
  onNavigate,
  onClose,
}: {
  /** Single-image API: the image to show, or null when closed. */
  item?: FeedPostMedia | null;
  /** Gallery API: the image currently shown, or null when closed. */
  current?: FeedPostMedia | null;
  /** All media on the post, so the viewer can page through its images. */
  items?: FeedPostMedia[];
  /** Called when the viewer swipes, drags or keys to another image. */
  onNavigate?: (item: FeedPostMedia) => void;
  onClose: () => void;
}) {
  const openItem = current !== undefined ? current : item ?? null;
  const openMediaId = openItem && openItem.type === 'image' ? openItem.mediaId : undefined;

  const images = useMemo(() => {
    const list = items.filter((entry) => entry && entry.type === 'image' && !!entry.url);
    if (openItem && openItem.url) {
      const present = list.some(
        (entry) =>
          entry === openItem ||
          (!!openMediaId && entry.type === 'image' && entry.mediaId === openMediaId) ||
          entry.url === openItem.url,
      );
      // Keep the clicked image viewable even if the post's media list changed underneath it.
      if (!present) return [...list, openItem];
    }
    return list;
  }, [items, openItem, openMediaId]);

  const activeIndex = useMemo(() => {
    if (!openItem) return 0;
    const exact = images.indexOf(openItem);
    if (exact >= 0) return exact;
    const match = images.findIndex(
      (entry) =>
        (!!openMediaId && entry.type === 'image' && entry.mediaId === openMediaId) ||
        entry.url === openItem.url,
    );
    return match >= 0 ? match : 0;
  }, [images, openItem, openMediaId]);

  const activeItem = openItem ? images[activeIndex] ?? openItem : null;
  const originalUrl = activeItem?.url ?? null;
  const variantUrl = useMemo(
    () => (activeItem && activeItem.type === 'image' ? largestFeedVariantUrl(activeItem) : null),
    [activeItem],
  );
  const initialSrc = variantUrl ?? originalUrl;

  const canBrowse = images.length > 1 && !!onNavigate;

  const go = useCallback(
    (step: number) => {
      if (!onNavigate || images.length < 2) return;
      const next = Math.max(0, Math.min(images.length - 1, activeIndex + step));
      if (next !== activeIndex) onNavigate(images[next]);
    },
    [activeIndex, images, onNavigate],
  );

  const {
    scale,
    pan,
    dragX,
    dragging,
    zoomed,
    elementRef,
    zoomIn,
    zoomOut,
    resetZoom,
    handlers,
  } = useImagePreviewGestures({
    imageCount: canBrowse ? images.length : 1,
    imageIndex: activeIndex,
    onNavigate: (next) => {
      if (onNavigate) onNavigate(images[next]);
    },
    resetKey: openItem && activeItem ? `${activeIndex}-${originalUrl ?? ''}` : null,
  });

  useEffect(() => {
    if (!openItem) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        go(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        go(1);
      } else if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        zoomIn();
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        zoomOut();
      } else if (event.key === '0') {
        event.preventDefault();
        resetZoom();
      }
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [openItem, onClose, go, zoomIn, zoomOut, resetZoom]);

  const placeholder = activeItem && activeItem.type === 'image' ? activeItem.placeholder : null;
  const alt = (activeItem && activeItem.type === 'image' && activeItem.alt?.trim()) || 'Enlarged image';

  return createPortal(
    <AnimatePresence>
      {openItem && activeItem && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="keep-dark fixed inset-0 z-[9999] flex items-center justify-center bg-black/95 p-4 backdrop-blur-md"
          onClick={(event) => {
            // React portals bubble through the PostCard tree; keep the card from reacting.
            event.stopPropagation();
            onClose();
          }}
        >
          <div
            className="absolute right-4 top-4 z-20 flex items-center gap-1.5"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={zoomOut}
              disabled={!zoomed}
              aria-label="Zoom out"
              title="Zoom out"
              className="rounded-full border border-white/30 bg-black/50 p-2 text-white/70 transition-colors hover:bg-white/20 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-black/50"
            >
              <ZoomOut size={20} />
            </button>
            <button
              type="button"
              onClick={zoomIn}
              disabled={scale >= 3.99}
              aria-label="Zoom in"
              title="Zoom in"
              className="rounded-full border border-white/30 bg-black/50 p-2 text-white/70 transition-colors hover:bg-white/20 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-black/50"
            >
              <ZoomIn size={20} />
            </button>
            <button
              type="button"
              onClick={resetZoom}
              disabled={!zoomed}
              aria-label="Reset zoom"
              title="Reset zoom"
              className="rounded-full border border-white/30 bg-black/50 p-2 text-white/70 transition-colors hover:bg-white/20 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-black/50"
            >
              <RotateCcw size={18} />
            </button>
            <span className="mx-0.5 h-5 w-px bg-white/30" aria-hidden="true" />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close image"
              className="rounded-full border border-white/30 bg-black/50 p-2 text-white/70 transition-colors hover:bg-white/20 hover:text-white"
            >
              <X size={22} />
            </button>
          </div>

          {canBrowse && (
            <div
              className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center"
              aria-hidden="true"
            >
              <span className="rounded-full border border-white/30 bg-black/50 px-3 py-1 text-xs font-medium tabular-nums text-white backdrop-blur-sm">
                {activeIndex + 1} / {images.length}
              </span>
            </div>
          )}

          {canBrowse && activeIndex > 0 && (
            <button
              type="button"
              aria-label="Previous image"
              onClick={(event) => {
                event.stopPropagation();
                go(-1);
              }}
              className="absolute left-3 top-1/2 z-20 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-white/30 bg-black/50 text-white/80 backdrop-blur-sm transition-colors hover:bg-white/20 hover:text-white sm:left-6 sm:h-12 sm:w-12"
            >
              <ChevronLeft size={24} />
            </button>
          )}
          {canBrowse && activeIndex < images.length - 1 && (
            <button
              type="button"
              aria-label="Next image"
              onClick={(event) => {
                event.stopPropagation();
                go(1);
              }}
              className="absolute right-3 top-1/2 z-20 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-white/30 bg-black/50 text-white/80 backdrop-blur-sm transition-colors hover:bg-white/20 hover:text-white sm:right-6 sm:h-12 sm:w-12"
            >
              <ChevronRight size={24} />
            </button>
          )}

          <motion.div
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            className="relative flex max-h-[95vh] max-w-[95vw] items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >
            <div
              key={openItem && activeItem ? `${activeIndex}-${originalUrl ?? ''}` : 'closed'}
              ref={elementRef}
              {...handlers}
              onDragStart={(event) => event.preventDefault()}
              style={{
                transform: `translate3d(${pan.x + dragX}px, ${pan.y}px, 0) scale(${scale})`,
              }}
              className={`flex max-h-[95vh] max-w-[95vw] touch-none select-none items-center justify-center ${
                dragging
                  ? 'cursor-grabbing'
                  : zoomed || canBrowse
                    ? 'cursor-grab'
                    : 'cursor-zoom-in'
              } ${
                dragging ? '' : 'transition-transform duration-200 ease-out motion-reduce:transition-none'
              }`}
            >
              <LightboxPicture
                key={`${activeIndex}-${originalUrl ?? initialSrc ?? ''}`}
                initialSrc={initialSrc}
                originalUrl={originalUrl}
                placeholder={placeholder}
                alt={alt}
              />
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

function LightboxPicture({
  initialSrc,
  originalUrl,
  placeholder,
  alt,
}: {
  initialSrc: string | null;
  originalUrl: string | null;
  placeholder: string | null | undefined;
  alt: string;
}) {
  const [src, setSrc] = useState<string | null>(initialSrc);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [usingOriginal, setUsingOriginal] = useState(initialSrc === originalUrl);

  if (failed) {
    return (
      <div className="flex h-48 w-72 flex-col items-center justify-center gap-2 rounded-2xl border border-white/30 bg-white/10 text-white/70">
        <ImageOff size={26} />
        <span className="text-sm">Image unavailable</span>
      </div>
    );
  }

  return (
    <div className="relative flex items-center justify-center">
      {placeholder && !loaded && (
        <img
          src={placeholder}
          alt=""
          aria-hidden
          draggable={false}
          className="absolute max-h-[90vh] max-w-[95vw] scale-105 rounded-2xl object-contain opacity-60 blur-2xl"
        />
      )}
      {!loaded && (
        <Loader2 size={24} className="absolute animate-spin text-white/60" aria-hidden />
      )}
      {src && (
        <img
          src={src}
          alt={alt}
          draggable={false}
          referrerPolicy="no-referrer"
          className="relative max-h-[90vh] max-w-full rounded-2xl border border-white/30 object-contain shadow-2xl transition-opacity duration-200"
          style={{ opacity: loaded ? 1 : 0 }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            // A missing variant falls back once to the original file.
            if (!usingOriginal && originalUrl) {
              setUsingOriginal(true);
              setSrc(originalUrl);
              return;
            }
            setFailed(true);
          }}
        />
      )}
    </div>
  );
}
