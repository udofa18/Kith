import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  ArrowUpRight,
  CalendarDays,
  Copy,
  Heart,
  Pencil,
  Plus,
  Target,
  Users,
} from 'lucide-react';
import { Badge, Button, EmptyState } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { formatPrice } from '../../lib/payments';
import { fetchMyLovePages, loveShareUrl, LOVE_PAGE_TYPES, type LovePage } from '../../lib/love';
import { cn } from '../../lib/cn';

function daysLeft(deadline: string | null): number | null {
  if (!deadline) return null;
  const end = new Date(`${deadline}T23:59:59`);
  if (Number.isNaN(end.getTime())) return null;
  return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000));
}

function StatusBadge({ page }: { page: LovePage }) {
  if (page.status === 'active') return <Badge variant="success" dot>Live</Badge>;
  if (page.status === 'archived') return <Badge variant="neutral">Archived</Badge>;
  return <Badge variant="warning">Draft</Badge>;
}

function PageCard({ page }: { page: LovePage }) {
  const [copied, setCopied] = useState(false);
  const days = daysLeft(page.deadline);
  const typeMeta = LOVE_PAGE_TYPES.find(type => type.id === page.pageType);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(loveShareUrl(page.id));
      setCopied(true);
      toast.success('Link copied');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  return (
    <article className="group flex flex-col overflow-hidden rounded-panel border border-border bg-surface shadow-soft transition-colors hover:border-border-strong">
      <div className="relative aspect-[4/3] overflow-hidden bg-muted">
        {page.coverUrl ? (
          <img src={page.coverUrl} alt="" className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" loading="lazy" />
        ) : (
          <div className="grid h-full place-items-center text-faint">
            {typeMeta ? <span className="text-3xl" aria-hidden>{typeMeta.emoji}</span> : <Heart size={28} />}
          </div>
        )}
        <div className="absolute left-3 top-3">
          <StatusBadge page={page} />
        </div>
        {page.visibility === 'public' && (
          <span className="absolute right-3 top-3 rounded-pill bg-black/45 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-white/85 backdrop-blur">
            Public
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <div className="flex items-start justify-between gap-2">
            <h3 className="line-clamp-2 font-display text-base font-bold leading-tight tracking-[-0.02em]">
              {page.title || 'Untitled page'}
            </h3>
            <span className="inline-flex shrink-0 items-center gap-1 text-[9px] font-bold uppercase tracking-[0.14em] text-faint">
              {typeMeta && <span aria-hidden>{typeMeta.emoji}</span>}
              {typeMeta?.label ?? page.pageType}
            </span>
          </div>
          {page.occasion && <p className="mt-1 text-xs text-muted-foreground">{page.occasion}</p>}
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-semibold tabular-nums">{formatPrice(page.raisedCents, page.currency)}</span>
            <span className="text-muted-foreground">
              {page.targetCents ? `of ${formatPrice(page.targetCents, page.currency)}` : 'open page'}
            </span>
          </div>
          {page.targetCents ? (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className={cn('h-full rounded-full bg-primary transition-all', page.progressPercent === 100 && 'bg-success')}
                style={{ width: `${Math.min(100, page.progressPercent ?? 0)}%` }}
              />
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Users size={11} /> {page.contributorCount} {page.contributorCount === 1 ? 'gift' : 'gifts'}
            </span>
            {days !== null && (
              <span className="inline-flex items-center gap-1">
                <CalendarDays size={11} /> {days === 0 ? 'Ends today' : `${days} days left`}
              </span>
            )}
            {!page.targetCents && (
              <span className="inline-flex items-center gap-1">
                <Target size={11} /> No target
              </span>
            )}
          </div>
        </div>

        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
          <Link
            to={`/love/${page.id}`}
            className="inline-flex h-8 items-center gap-1 rounded-control border border-border px-2.5 text-[11px] font-semibold text-foreground transition-colors hover:border-border-strong hover:bg-muted"
          >
            View <ArrowUpRight size={12} />
          </Link>
          <Link
            to={`/love/${page.id}/edit`}
            className="inline-flex h-8 items-center gap-1 rounded-control border border-border px-2.5 text-[11px] font-semibold text-foreground transition-colors hover:border-border-strong hover:bg-muted"
          >
            <Pencil size={12} /> Edit
          </Link>
          <button
            type="button"
            onClick={copyLink}
            className="ml-auto inline-flex h-8 items-center gap-1 rounded-control px-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {copied ? <Heart size={12} className="text-primary" /> : <Copy size={12} />}
            {copied ? 'Copied' : 'Share'}
          </button>
        </div>
      </div>
    </article>
  );
}

export default function LovePagesPage() {
  const query = useQuery({ queryKey: ['love-pages'], queryFn: fetchMyLovePages, staleTime: 30_000 });
  const pages = query.data ?? [];
  const summary = useMemo(() => {
    const live = pages.filter(page => page.status === 'active').length;
    const raised = pages.reduce((sum, page) => sum + page.raisedCents, 0);
    const gifts = pages.reduce((sum, page) => sum + page.contributorCount, 0);
    return { live, raised, gifts };
  }, [pages]);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-primary">
            <Heart size={12} className="fill-current" /> Send Love
          </p>
          <h1 className="mt-2 font-display text-2xl font-bold tracking-[-0.04em] sm:text-3xl">
            Gift pages for the moments that matter.
          </h1>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted-foreground">
            One link for a birthday, a goal, a new studio or a farewell. Anyone can gift the full
            amount or add what they can — no account needed.
          </p>
        </div>
        <Link
          to="/love/new"
          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-control bg-primary px-4 text-xs font-bold text-primary-foreground shadow-glow-primary transition-colors hover:bg-[var(--ds-primary-hover)]"
        >
          <Plus size={14} /> Create a page
        </Link>
      </div>

      {pages.length > 0 && (
        <div className="mt-6 grid gap-3 sm:grid-cols-3">
          {[
            { label: 'Live pages', value: String(summary.live), hint: 'Accepting gifts' },
            { label: 'Raised', value: formatPrice(summary.raised, 'NGN'), hint: 'Net to you' },
            { label: 'Gifts received', value: String(summary.gifts), hint: 'Across all pages' },
          ].map(item => (
            <div key={item.label} className="rounded-panel border border-border bg-surface p-4 shadow-soft">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">{item.label}</p>
              <p className="mt-1 font-display text-xl font-bold tabular-nums tracking-[-0.03em]">{item.value}</p>
              <p className="text-[11px] text-faint">{item.hint}</p>
            </div>
          ))}
        </div>
      )}

      <div className="mt-6">
        {query.isLoading ? (
          <div role="status" aria-live="polite" aria-busy="true" aria-label="Loading your love pages">
            <div className="flex justify-center pb-4">
              <LoadingBot segment="love" size={48} decorative />
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 3 }).map((_, index) => (
                <div key={index} className="h-72 animate-pulse rounded-panel bg-muted" />
              ))}
            </div>
          </div>
        ) : query.error ? (
          <div className="rounded-panel border border-destructive/25 bg-destructive/5 p-5 text-sm text-destructive">
            {(query.error as Error).message || 'Could not load your pages.'}
            <Button variant="outline" size="sm" className="ml-3" onClick={() => query.refetch()}>
              Try again
            </Button>
          </div>
        ) : pages.length === 0 ? (
          <EmptyState
            icon={<Heart size={22} />}
            title="Your first Send Love page starts here"
            description="Pick an occasion, add a photo and a target, and share one link. Guests can give in under a minute."
            action={
              <Link
                to="/love/new"
                className="inline-flex h-10 items-center gap-1.5 rounded-control bg-primary px-4 text-xs font-bold text-primary-foreground"
              >
                <Plus size={14} /> Create a page
              </Link>
            }
          />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {pages.map(page => (
              <PageCard key={page.id} page={page} />
            ))}
          </div>
        )}
      </div>

      <p className="mt-8 flex items-center justify-center gap-1.5 text-center text-[11px] text-faint">
        Inspired by Lauren.
      </p>
    </div>
  );
}
