import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDownRight,
  BarChart3,
  CalendarCheck,
  FileText,
  Gift,
  MessageCircle,
  RefreshCw,
  Repeat,
  ShieldCheck,
  Sparkles,
  ThumbsUp,
  Timer,
  TrendingUp,
  Trophy,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import { auth } from '../../firebase';
import { useCurrentUser } from '../../contexts/CurrentUserContext';
import { fetchXpHistory, XP_HISTORY_LIMIT, type XpHistoryEntry } from '../../lib/xpHistory';
import { levelFor } from '../../lib/profile';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { Button, EmptyState, Skeleton } from '../../components/ui';
import { cn } from '../../lib/cn';

type Filter = 'all' | 'earned' | 'spent';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All activity' },
  { id: 'earned', label: 'Earned' },
  { id: 'spent', label: 'Spent' },
];

function monthStart(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function whenLabel(iso: string | null): string {
  if (!iso) return 'Earlier';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return 'Just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 1)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

function fullDateLabel(iso: string | null): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function HistoryIcon({ entry }: { entry: XpHistoryEntry }) {
  switch (entry.kind) {
    case 'post_create':
      return <FileText size={15} />;
    case 'comment_create':
    case 'ask_question':
      return <MessageCircle size={15} />;
    case 'helpful_feedback':
      return <ThumbsUp size={15} />;
    case 'ship_log':
      return <Repeat size={15} />;
    case 'onboarding_bonus':
      return <Sparkles size={15} />;
    case 'session_attendance':
      return <CalendarCheck size={15} />;
    case 'vote_poll':
      return <BarChart3 size={15} />;
    case 'challenge_complete':
      return <Trophy size={15} />;
    case 'xp_gift_received':
    case 'xp_gift_sent':
    case 'live_gift_received':
    case 'live_gift_sent':
    case 'live_gift_host_bonus':
    case 'live_gift_host_share':
      return <Gift size={15} />;
    case 'live_room_extension':
      return <Timer size={15} />;
    case 'community_fee':
    case 'community_fee_received':
      return <Users size={15} />;
    case 'invite_reward':
    case 'invite_referral':
      return <UserPlus size={15} />;
    case 'admin_adjustment':
      return <ShieldCheck size={15} />;
    default:
      return <Zap size={15} />;
  }
}

function signedXp(amount: number): string {
  return `${amount > 0 ? '+' : '−'}${Math.abs(amount).toLocaleString()} XP`;
}

function SummaryCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value: string;
  hint: string;
  icon: typeof Zap;
  tone?: 'default' | 'primary' | 'success' | 'danger';
}) {
  return (
    <div className="rounded-card border border-border bg-surface px-4 py-3.5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
        <span
          className={cn(
            'grid h-8 w-8 place-items-center rounded-control',
            tone === 'default' && 'bg-muted text-muted-foreground',
            tone === 'primary' && 'bg-primary/12 text-primary',
            tone === 'success' && 'bg-success/12 text-success',
            tone === 'danger' && 'bg-destructive/10 text-destructive',
          )}
        >
          <Icon size={15} />
        </span>
      </div>
      <p className="mt-2.5 font-display text-xl font-extrabold leading-none tracking-[-0.03em] tabular-nums">
        {value}
      </p>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
    </div>
  );
}

export default function StudioXpHistory() {
  const uid = auth.currentUser?.uid ?? '';
  const user = useCurrentUser();
  const [filter, setFilter] = useState<Filter>('all');

  const historyQuery = useQuery({
    queryKey: ['xp-history', uid],
    queryFn: () => fetchXpHistory(uid),
    enabled: !!uid,
    staleTime: 30_000,
  });

  const entries = historyQuery.data ?? [];
  const xp = Number(user?.xp) || 0;
  const level = levelFor(xp);
  const progress = ((xp % 100) + 100) % 100;

  const summary = useMemo(() => {
    const start = monthStart();
    let earnedThisMonth = 0;
    let earnedTotal = 0;
    let spentTotal = 0;
    let earnedCount = 0;
    for (const entry of entries) {
      if (entry.amount > 0) {
        earnedTotal += entry.amount;
        earnedCount += 1;
        if (entry.createdAt) {
          const when = new Date(entry.createdAt);
          if (!Number.isNaN(when.getTime()) && when >= start) earnedThisMonth += entry.amount;
        }
      } else {
        spentTotal += Math.abs(entry.amount);
      }
    }
    return { earnedThisMonth, earnedTotal, spentTotal, earnedCount };
  }, [entries]);

  const visible = useMemo(
    () =>
      filter === 'all'
        ? entries
        : entries.filter(entry => (filter === 'earned' ? entry.amount > 0 : entry.amount < 0)),
    [entries, filter],
  );

  if (historyQuery.isLoading) {
    return (
      <div
        className="space-y-5"
        role="status"
        aria-live="polite"
        aria-busy="true"
        aria-label="Loading your XP history"
      >
        <div className="flex justify-center pb-2">
          <LoadingBot segment="studio" size={48} decorative />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[106px] rounded-card" />
          ))}
        </div>
        <Skeleton className="h-80 rounded-panel" />
      </div>
    );
  }

  if (historyQuery.error && !historyQuery.data) {
    const error = historyQuery.error as Error;
    return (
      <div className="rounded-panel border border-destructive/30 bg-destructive/5 p-6">
        <p className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <span>{error.message || 'Could not load your XP history right now.'}</span>
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => historyQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const refreshing = historyQuery.isFetching && !historyQuery.isLoading;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard
          label="Total XP"
          value={xp.toLocaleString()}
          hint={`Level ${level} · ${100 - progress} XP to level ${level + 1}`}
          icon={Zap}
          tone="primary"
        />
        <SummaryCard
          label="Earned this month"
          value={`+${summary.earnedThisMonth.toLocaleString()}`}
          hint="Recorded XP earned since the 1st"
          icon={TrendingUp}
          tone="success"
        />
        <SummaryCard
          label="Earned (recorded)"
          value={`+${summary.earnedTotal.toLocaleString()}`}
          hint={`From ${summary.earnedCount} earning${summary.earnedCount === 1 ? '' : 's'} in this history`}
          icon={Sparkles}
        />
        <SummaryCard
          label="Spent (recorded)"
          value={`−${summary.spentTotal.toLocaleString()}`}
          hint="Gifts and community membership fees"
          icon={ArrowDownRight}
          tone={summary.spentTotal > 0 ? 'danger' : 'default'}
        />
      </div>

      <section className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
        <div className="flex flex-col gap-3 border-b border-border px-4 py-3.5 sm:px-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">XP earning history</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Every change to your total XP, newest first.
              </p>
            </div>
            <button
              type="button"
              onClick={() => historyQuery.refetch()}
              disabled={refreshing}
              className="inline-flex h-8 items-center gap-1.5 rounded-control border border-border px-2.5 text-[11px] font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
            >
              <RefreshCw size={12} className={refreshing ? 'animate-spin' : undefined} />
              Refresh
            </button>
          </div>
          <div
            role="tablist"
            aria-label="Filter XP history"
            className="flex w-fit items-center gap-1 rounded-control bg-muted/60 p-1"
          >
            {FILTERS.map(item => {
              const active = filter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    'rounded-[9px] px-3 py-1.5 text-[11px] font-semibold transition-colors',
                    active
                      ? 'bg-surface text-foreground shadow-soft'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {historyQuery.error && historyQuery.data && (
          <p
            role="alert"
            className="flex items-center gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-2.5 text-xs text-destructive sm:px-5"
          >
            <AlertCircle size={14} /> {(historyQuery.error as Error).message || 'Could not refresh XP history.'}
          </p>
        )}

        {visible.length === 0 ? (
          <EmptyState
            icon={<Zap size={22} />}
            title={
              entries.length === 0
                ? 'No XP activity yet'
                : filter === 'earned'
                  ? 'No XP earned yet'
                  : 'No XP spent yet'
            }
            description={
              entries.length === 0
                ? 'Publish posts, share ship logs, help other builders and join live sessions to start earning XP. New activity will show up here.'
                : 'Try a different filter to see the rest of your XP history.'
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {visible.map(entry => {
              const earned = entry.amount > 0;
              return (
                <li key={entry.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
                  <span
                    className={cn(
                      'grid h-9 w-9 shrink-0 place-items-center rounded-control',
                      earned ? 'bg-success/12 text-success' : 'bg-destructive/10 text-destructive',
                    )}
                  >
                    <HistoryIcon entry={entry} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold">{entry.label}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
                      {entry.detail && <span className="truncate">{entry.detail}</span>}
                      {entry.detail && <span className="text-faint">·</span>}
                      <span title={fullDateLabel(entry.createdAt)}>{whenLabel(entry.createdAt)}</span>
                    </p>
                  </div>
                  <span
                    className={cn(
                      'shrink-0 text-[13px] font-bold tabular-nums',
                      earned ? 'text-success' : 'text-destructive',
                    )}
                  >
                    {signedXp(entry.amount)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck size={13} className="mt-0.5 shrink-0" />
        <span>
          XP history is personal to your account and shows your latest {XP_HISTORY_LIMIT} recorded changes.
          Community-only XP and activity from before history tracking started may not appear here.
        </span>
      </p>
    </div>
  );
}
