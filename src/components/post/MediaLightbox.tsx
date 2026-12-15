import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ImageOff, Loader2, X } from 'lucide-react';
import { largestFeedVariantUrl } from '../../lib/media/delivery';
import type { FeedPostMedia } from '../../lib/media/types';

/**
 * Full-screen image viewer.
 *
 * Opens the largest pre-generated variant rather than the original, so the picture is
 * usually already cached from the feed and appears immediately. The tiny blur placeholder
 * fills the frame while it decodes.
 */
export default function MediaLightbox({
  item,
  onClose,
}: {
  item: FeedPostMedia | null;
  onClose: () => void;
}) {
  const originalUrl = item?.url ?? null;
  const variantUrl = useMemo(
    () => (item && item.type === 'image' ? largestFeedVariantUrl(item) : null),
    [item],
  );
  const initialSrc = variantUrl ?? originalUrl;

  const [src, setSrc] = useState<string | null>(initialSrc);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [usingOriginal, setUsingOriginal] = useState(initialSrc === originalUrl);

  useEffect(() => {
    setSrc(initialSrc);
    setLoaded(false);
    setFailed(false);
    setUsingOriginal(initialSrc === originalUrl);
  }, [initialSrc, originalUrl]);

  useEffect(() => {
    if (!item) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [item, onClose]);

  const placeholder = item && item.type === 'image' ? item.placeholder : null;
  const alt = (item && item.type === 'image' && item.alt?.trim()) || 'Enlarged image';

  return createPortal(
    <AnimatePresence>
      {item && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/95 p-4 backdrop-blur-md"
          onClick={(event) => {
            // React portals bubble through the PostCard tree; keep the card from reacting.
            event.stopPropagation();
            onClose();
          }}
        >
          <div
            className="absolute right-4 top-4 z-10 flex items-center gap-2"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close image"
              className="rounded-full border border-white/20 bg-black/50 p-2 text-white/50 transition-colors hover:text-white"
            >
              <X size={24} />
            </button>
          </div>

          <motion.div
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            className="relative flex max-h-[95vh] max-w-[95vw] items-center justify-center"
            onClick={(event) => event.stopPropagation()}
          >

            {failed ? (
              <div className="flex h-48 w-72 flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/5 text-white/60">
                <ImageOff size={26} />
                <span className="text-sm">Image unavailable</span>
              </div>
            ) : (
              <div className="relative flex items-center justify-center">
                {placeholder && !loaded && (
                  <img
                    src={placeholder}
                    alt=""
                    aria-hidden
                    className="absolute max-h-[90vh] max-w-[95vw] scale-105 rounded-2xl object-contain opacity-60 blur-2xl"
                  />
                )}
                {!loaded && (
                  <Loader2
                    size={24}
                    className="absolute animate-spin text-white/60"
                    aria-hidden
                  />
                )}
                {src && (
                  <img
                    src={src}
                    alt={alt}
                    referrerPolicy="no-referrer"
                    className="relative max-h-[90vh] max-w-full rounded-2xl border border-white/10 object-contain shadow-2xl transition-opacity duration-200"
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
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
