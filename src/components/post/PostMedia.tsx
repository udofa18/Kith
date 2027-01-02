import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ImageOff, Loader2, RefreshCw } from 'lucide-react';
import FeedImage from '../media/FeedImage';
import {
  FEED_GRID_TILE_SIZES,
  FEED_SINGLE_IMAGE_SIZES,
} from '../../lib/media/delivery';
import type { FeedPostImage, FeedPostMedia } from '../../lib/media/types';

/**
 * Single media is capped the way X does it: on wider viewports the box is
 * `max-width: min(100%, maxHeight * aspect-ratio)`, which caps the rendered height
 * (510px) and lets the width fall out of the item's own ratio. Below the breakpoint
 * the media fills the column width like on X mobile.
 */
const SINGLE_MEDIA_MAX_HEIGHT = 510;
/** Quoted posts get a shorter cap so the embedded card stays compact. */
const EMBEDDED_MEDIA_MAX_HEIGHT = 320;
const FALLBACK_MEDIA_RATIO = 16 / 9;
const SINGLE_MEDIA_CAP_CLASS =
  'min-[512px]:max-w-[calc(var(--single-media-max-height)*var(--single-media-ratio))]';

/** The best ratio known before media metadata arrives (media stores its dimensions). */
function initialMediaRatio(item: FeedPostMedia): number | null {
  if (item.width && item.height) return item.width / item.height;
  if (item.aspectRatio && item.aspectRatio > 0) return item.aspectRatio;
  return null;
}

/**
 * Post image/video gallery.
 * - 1 item fills the post width at its natural aspect ratio (X-style: square stays square,
 *   portrait stays tall and uncropped) and is height-capped on desktop; 2–4 use a tiled
 *   grid; 5+ shows "+N".
 * - Single videos keep their own ratio inside a black player; they are never squashed.
 * - Images use pre-generated responsive variants; off-screen images lazy-load.
 * - Broken images become a quiet placeholder instead of alt text.
 * - Videos only play while the card is on screen (`active`).
 */
export default function PostMedia({ media, active, onOpenImage, priority = false, canRetry = false, onRetryImage, embedded = false }: {
  media: FeedPostMedia[];
  active: boolean;
  onOpenImage: (item: FeedPostMedia) => void;
  /** The first images above the fold load eagerly instead of lazily. */
  priority?: boolean;
  /** Only the post author can regenerate failed variants. */
  canRetry?: boolean;
  onRetryImage?: (image: FeedPostImage) => void;
  /** Inside a quoted-post card: drop the outer margin/border so it reads as one card. */
  embedded?: boolean;
}) {
  const items = (media || []).filter(
    (m) => m?.url || (m && 'variants' in m && m.variants && Object.keys(m.variants).length > 0),
  );
  if (items.length === 0) return null;

  if (items.length === 1) {
    return (
      <SingleMedia
        // A different attachment resets the measured ratio.
        key={items[0].url}
        item={items[0]}
        active={active}
        onOpenImage={onOpenImage}
        priority={priority}
        canRetry={canRetry}
        onRetryImage={onRetryImage}
        embedded={embedded}
      />
    );
  }

  const shown = items.slice(0, 4);
  const extra = items.length - shown.length;
  const layout =
    shown.length === 2 ? 'grid-cols-2 aspect-[16/9]' :
    shown.length === 3 ? 'grid-cols-2 grid-rows-2 aspect-[16/10]' :
    'grid-cols-2 grid-rows-2 aspect-[16/10]';

  return (
    <div
      className={`grid gap-0.5 overflow-hidden ${
        embedded
          ? 'rounded-xl'
          : 'mt-3 rounded-2xl border border-black/10 dark:border-white/10'
      } ${layout}`}
      onClick={(e) => e.stopPropagation()}
    >
      {shown.map((item, i) => (
        <div key={i} className={`relative min-h-0 ${shown.length === 3 && i === 0 ? 'row-span-2' : ''}`}>
          <Tile
            item={item}
            index={i}
            active={active}
            onOpenImage={onOpenImage}
            priority={priority && i === 0}
            canRetry={canRetry}
            onRetryImage={onRetryImage}
          />
          {extra > 0 && i === shown.length - 1 && (
            <button
              onClick={() => onOpenImage(item)}
              className="absolute inset-0 bg-black/50 text-white text-2xl font-semibold flex items-center justify-center"
            >
              +{extra}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function SingleMedia({ item, active, onOpenImage, priority, canRetry, onRetryImage, embedded }: {
  item: FeedPostMedia;
  active: boolean;
  onOpenImage: (item: FeedPostMedia) => void;
  priority: boolean;
  canRetry: boolean;
  onRetryImage?: (image: FeedPostImage) => void;
  embedded: boolean;
}) {
  const [ratio, setRatio] = useState<number | null>(() => initialMediaRatio(item));
  const effectiveRatio = ratio ?? FALLBACK_MEDIA_RATIO;
  const maxHeight = embedded ? EMBEDDED_MEDIA_MAX_HEIGHT : SINGLE_MEDIA_MAX_HEIGHT;
  // The wrapper owns the box: width is capped from the height limit and the ratio,
  // so the rounded border hugs the media instead of framing empty letterbox space.
  const style = {
    '--single-media-ratio': String(effectiveRatio),
    '--single-media-max-height': `${maxHeight}px`,
    aspectRatio: effectiveRatio,
  } as CSSProperties;

  return (
    <div
      className={`relative w-full overflow-hidden ${SINGLE_MEDIA_CAP_CLASS} ${
        embedded
          ? 'rounded-xl bg-black/5 dark:bg-white/5'
          : 'mt-3 rounded-2xl border border-black/10 bg-black/5 dark:border-white/10 dark:bg-white/5'
      }`}
      style={style}
      onClick={(e) => e.stopPropagation()}
    >
      <Tile
        item={item}
        index={0}
        active={active}
        onOpenImage={onOpenImage}
        priority={priority}
        canRetry={canRetry}
        onRetryImage={onRetryImage}
        single
        onRatio={setRatio}
      />
    </div>
  );
}

function Tile({ item, index, active, onOpenImage, priority, canRetry, onRetryImage, single = false, onRatio }: {
  item: FeedPostMedia;
  index: number;
  active: boolean;
  onOpenImage: (item: FeedPostMedia) => void;
  priority: boolean;
  canRetry: boolean;
  onRetryImage?: (image: FeedPostImage) => void;
  single?: boolean;
  /** Reports the media's real width/height ratio once it is known. */
  onRatio?: (ratio: number) => void;
}) {
  const [broken, setBroken] = useState(false);
  /** True until the first frame is ready (and again while the player stalls). */
  const [videoLoading, setVideoLoading] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (active) video.play().catch(() => { /* autoplay can be blocked; controls remain */ });
    else video.pause();
  }, [active]);

  if (broken || !item.url) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-black/5 dark:bg-white/5 text-black/40 dark:text-white/40">
        <ImageOff size={22} />
        <span className="text-xs">Media unavailable</span>
      </div>
    );
  }

  if (item.type === 'video') {
    return (
      <>
        <video
          ref={videoRef}
          src={item.url}
          muted
          loop
          playsInline
          controls
          preload="metadata"
          controlsList="nodownload"
          disablePictureInPicture
          onContextMenu={(e) => e.preventDefault()}
          onError={() => setBroken(true)}
          onLoadedMetadata={(e) => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth > 0 && videoHeight > 0) onRatio?.(videoWidth / videoHeight);
          }}
          onLoadedData={() => setVideoLoading(false)}
          onPlaying={() => setVideoLoading(false)}
          onWaiting={() => setVideoLoading(true)}
          className={`h-full w-full bg-black ${single ? 'object-contain' : 'object-cover'}`}
        />
        {/* Sits inside the ratio-sized box, so the loading state matches the player's window. */}
        <div
          role="status"
          aria-label="Loading video"
          aria-live="polite"
          className={`pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-black transition-opacity duration-200 ${
            videoLoading ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <Loader2 size={single ? 22 : 16} className="animate-spin text-white/80" aria-hidden />
          {single && <span className="text-xs font-medium text-white/70">Loading video…</span>}
        </div>
      </>
    );
  }

  const retryable = canRetry && item.type === 'image' && item.status === 'failed' && !!item.mediaId && !!onRetryImage;
  return (
    <>
      <FeedImage
        image={item}
        cssWidth={single ? 640 : 320}
        sizes={single ? FEED_SINGLE_IMAGE_SIZES : FEED_GRID_TILE_SIZES}
        alt={item.alt?.trim() || 'Post image'}
        priority={priority}
        onError={() => setBroken(true)}
        onClick={() => onOpenImage(item)}
        onRatio={single ? onRatio : undefined}
        className={
          single
            ? 'block h-full w-full cursor-zoom-in object-cover'
            : 'h-full w-full cursor-zoom-in object-cover'
        }
      />
      {retryable && item.type === 'image' && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRetryImage?.(item);
          }}
          title="Retry image optimization"
          aria-label="Retry image optimization"
          className={`absolute z-10 flex items-center gap-1.5 rounded-full bg-black/70 text-white backdrop-blur-sm transition-colors hover:bg-black ${
            single ? 'bottom-2 left-2 px-2.5 py-1.5 text-[11px] font-medium' : 'bottom-1.5 right-1.5 p-1.5'
          }`}
        >
          <RefreshCw size={single ? 12 : 13} />
          {single && 'Retry optimization'}
        </button>
      )}
    </>
  );
}
