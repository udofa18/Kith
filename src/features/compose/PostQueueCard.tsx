import { AlertCircle, CheckCircle2, Loader2, PenLine, RefreshCw, X, ArrowRight } from 'lucide-react';
import type { PostJob } from './types';

interface PostQueueCardProps {
  job: PostJob;
  /** Other jobs waiting behind this one. */
  more: number;
  /** Floating notification styling instead of the in-composer strip. */
  floating?: boolean;
  onRetry?: () => void;
  onEdit?: () => void;
  onDismiss?: () => void;
  onView?: () => void;
}

const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value || 0)));

export default function PostQueueCard({
  job,
  more,
  floating = false,
  onRetry,
  onEdit,
  onDismiss,
  onView,
}: PostQueueCardProps) {
  const failed = job.status === 'failed';
  const posted = job.status === 'posted';
  const active = !failed && !posted;
  const percent = clamp(job.progress);

  const label = posted
    ? 'Post published'
    : failed
      ? job.recovered
        ? 'Post not sent'
        : 'Couldn’t publish post'
      : job.stageLabel;

  const detail = posted
    ? 'Your post is live.'
    : failed
      ? job.error || 'Your draft is saved. Retry it or edit the text.'
      : job.draft.media.length > 0
        ? `${percent}% · ${job.draft.media.length} attachment${job.draft.media.length === 1 ? '' : 's'}`
        : 'Sending your post…';

  const accent = posted ? 'text-emerald-500' : failed ? 'text-red-500' : 'text-primary';
  const iconWrap = posted
    ? 'bg-emerald-500/10'
    : failed
      ? 'bg-red-500/10'
      : 'bg-primary/10';

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        floating
          ? 'pointer-events-auto flex w-[360px] max-w-[calc(100vw-2rem)] items-start gap-3 rounded-2xl border border-border bg-surface p-3.5 text-left shadow-2xl'
          : 'mb-3 flex items-start gap-2.5 rounded-xl border border-black/10 bg-black/[0.03] px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]'
      }
    >
      <div
        className={`flex shrink-0 items-center justify-center rounded-full ${iconWrap} ${floating ? 'h-10 w-10' : 'h-8 w-8'}`}
      >
        {posted ? (
          <CheckCircle2 size={floating ? 18 : 16} className={accent} />
        ) : failed ? (
          <AlertCircle size={floating ? 18 : 16} className={accent} />
        ) : (
          <Loader2 size={floating ? 18 : 16} className={`${accent} animate-spin`} />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <p className={`min-w-0 flex-1 truncate font-bold text-foreground ${floating ? 'text-[13px]' : 'text-xs'}`}>
            {label}
          </p>
          {more > 0 && (
            <span className="shrink-0 text-[10px] font-semibold text-muted-foreground">
              +{more}
            </span>
          )}
          {failed && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              title="Dismiss"
              className="-mr-1 -mt-1 shrink-0 rounded-full p-1 text-faint transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
            >
              <X size={13} />
            </button>
          )}
        </div>

        <p className={`mt-0.5 line-clamp-2 text-muted-foreground ${floating ? 'text-xs leading-relaxed' : 'text-[11px] leading-snug'}`}>
          {detail}
        </p>

        {active && job.draft.media.length > 0 && (
          <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${Math.max(3, percent)}%` }}
            />
          </div>
        )}

        {(failed || posted) && (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-semibold">
            {failed && !job.recovered && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 text-primary transition-colors hover:text-primary/80"
              >
                <RefreshCw size={12} /> Retry
              </button>
            )}
            {failed && onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="inline-flex items-center gap-1 text-foreground/80 transition-colors hover:text-foreground"
              >
                <PenLine size={12} /> {job.recovered ? 'Restore text' : 'Edit post'}
              </button>
            )}
            {posted && onView && (
              <button
                type="button"
                onClick={onView}
                className="inline-flex items-center gap-1 text-primary transition-colors hover:text-primary/80"
              >
                View post <ArrowRight size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
