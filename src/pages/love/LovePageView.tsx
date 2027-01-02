import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { onAuthStateChanged } from 'firebase/auth';
import { toast } from 'react-hot-toast';
import { Helmet } from 'react-helmet-async';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  Check,
  Copy,
  Heart,
  Link2,
  Lock,
  MessageCircle,
  Share2,
  Sparkles,
  Target,
  Users,
} from 'lucide-react';
import Dialog from '../../components/ui/Dialog';
import { Button, EmptyState, Field, Input, Textarea } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { auth } from '../../firebase';
import { checkoutUrlFor, formatPrice, toMinorUnits } from '../../lib/payments';
import {
  fetchLovePage,
  getLoveCheckoutOptions,
  getLoveContributionStatus,
  hideLoveContribution,
  loveBuyerTotalCents,
  loveFeeCents,
  loveShareUrl,
  startLoveContribution,
  type LoveContribution,
  type LovePage,
} from '../../lib/love';
import { cn } from '../../lib/cn';

const SUGGESTED_NAIRA = [2_000, 5_000, 10_000, 25_000];

function daysLeft(deadline: string | null): number | null {
  if (!deadline) return null;
  const end = new Date(`${deadline}T23:59:59`);
  if (Number.isNaN(end.getTime())) return null;
  return Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86_400_000));
}

function timeAgo(value: string): string {
  const when = new Date(value).getTime();
  if (!Number.isFinite(when)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - when) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'yesterday' : `${days}d ago`;
}

function Progress({ page }: { page: LovePage }) {
  if (!page.targetCents) {
    return (
      <div className="rounded-panel border border-border bg-surface p-4">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Raised so far</p>
        <p className="mt-1 font-display text-2xl font-bold tabular-nums tracking-[-0.03em]">
          {formatPrice(page.raisedCents, page.currency)}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Open page · {page.contributorCount} {page.contributorCount === 1 ? 'gift' : 'gifts'}
        </p>
      </div>
    );
  }

  const percent = Math.min(100, Math.max(0, page.progressPercent ?? 0));
  return (
    <div className="rounded-panel border border-border bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-display text-2xl font-bold tabular-nums tracking-[-0.03em]">
          {formatPrice(page.raisedCents, page.currency)}
        </p>
        <p className="text-xs text-muted-foreground">of {formatPrice(page.targetCents, page.currency)}</p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full rounded-full transition-all', percent >= 100 ? 'bg-success' : 'bg-primary')}
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className={cn('font-semibold', percent >= 100 ? 'text-success' : 'text-primary')}>{percent}% funded</span>
        <span className="inline-flex items-center gap-1">
          <Users size={11} /> {page.contributorCount} {page.contributorCount === 1 ? 'gift' : 'gifts'}
        </span>
        {page.remainingCents !== null && page.remainingCents > 0 && (
          <span className="inline-flex items-center gap-1">
            <Target size={11} /> {formatPrice(page.remainingCents, page.currency)} to go
          </span>
        )}
      </div>
    </div>
  );
}

function ContributionRow({
  contribution,
  page,
  onHide,
}: {
  contribution: LoveContribution;
  page: LovePage;
  onHide?: (contribution: LoveContribution) => void;
}) {
  return (
    <div className="flex gap-3 border-b border-border/60 py-3 last:border-0">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/12 text-xs font-bold text-primary">
        {contribution.anonymous ? <Heart size={13} /> : contribution.name.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="text-sm font-semibold">
            {contribution.name}
            {contribution.anonymous && <span className="ml-1 text-[10px] font-normal text-faint">anonymous</span>}
          </p>
          <p className="text-xs font-bold tabular-nums">{formatPrice(contribution.amountCents, page.currency)}</p>
        </div>
        {contribution.message && (
          <p className="mt-1 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
            <MessageCircle size={11} className="mt-0.5 shrink-0" /> {contribution.message}
          </p>
        )}
        <div className="mt-1 flex items-center gap-2">
          <span className="text-[10px] text-faint">{timeAgo(contribution.createdAt)}</span>
          {contribution.hidden && <span className="text-[10px] font-semibold text-warning">hidden</span>}
          {page.isOwner && onHide && (
            <button
              type="button"
              onClick={() => onHide(contribution)}
              className="text-[10px] font-semibold text-faint transition-colors hover:text-foreground"
            >
              {contribution.hidden ? 'Show' : 'Hide'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LovePageView() {
  const { id = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const orderId = searchParams.get('order');
  const loveToken = searchParams.get('loveToken') ?? searchParams.get('token');
  const cancelled = searchParams.get('cancelled') === '1';

  const pageQuery = useQuery({ queryKey: ['love-page', id], queryFn: () => fetchLovePage(id), retry: 1 });

  const statusQuery = useQuery({
    queryKey: ['love-status', orderId, loveToken],
    queryFn: () => getLoveContributionStatus(orderId!, loveToken!),
    enabled: !!orderId && !!loveToken,
    refetchInterval: query => (query.state.data?.status === 'pending' ? 2_500 : false),
  });

  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [coverFee, setCoverFee] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const thanksShown = useRef(false);
  const page = pageQuery.data?.page;
  const owner = pageQuery.data?.owner;
  const feeBps = pageQuery.data?.feeBps ?? 1_000;
  const canContribute = pageQuery.data?.canContribute ?? false;

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, user => {
      if (!user) return;
      setName(previous => previous || user.displayName || '');
      setEmail(previous => previous || user.email || '');
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!page) return;
    setCoverFee(page.feePayer === 'buyer');
    setAnonymous(false);
    setAmount('');
    setError(null);
  }, [page?.id, page?.feePayer]);

  useEffect(() => {
    if (statusQuery.data?.status !== 'paid' || thanksShown.current) return;
    thanksShown.current = true;
    toast.success('Your gift is in. Thank you!');
    queryClient.invalidateQueries({ queryKey: ['love-page', id] });
    queryClient.invalidateQueries({ queryKey: ['love-pages'] });
  }, [statusQuery.data?.status, id, queryClient]);

  const amountMinor = useMemo(() => {
    if (!amount.trim()) return 0;
    try {
      return toMinorUnits(amount, 'NGN');
    } catch {
      return 0;
    }
  }, [amount]);

  const feeMinor = loveFeeCents(amountMinor, feeBps);
  const buyerTotal = amountMinor > 0 ? loveBuyerTotalCents(amountMinor, feeBps, coverFee) : 0;
  const beneficiaryNet = amountMinor > 0 ? (coverFee ? amountMinor : Math.max(0, amountMinor - feeMinor)) : 0;
  const days = page ? daysLeft(page.deadline) : null;
  const shareLink = page ? loveShareUrl(page.id) : '';

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareLink);
      setCopied(true);
      toast.success('Link copied');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  const share = async () => {
    if (!page) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: page.title, text: page.story || 'Send love on Kith', url: shareLink });
        return;
      } catch {
        // Fall through to copy when the share sheet is dismissed or unavailable.
      }
    }
    await copyLink();
  };

  const pickAmount = (naira: number) => {
    setAmount(String(naira));
    setError(null);
  };

  const giftFullAmount = () => {
    if (!page?.remainingCents) return;
    setAmount(String(page.remainingCents / 100));
    // Covering the fee for this gift means the beneficiary receives the full remaining target.
    setCoverFee(true);
    setError(null);
  };

  const submit = async () => {
    if (!page) return;
    setError(null);
    if (amountMinor <= 0) return setError('Enter an amount to send.');
    if (amountMinor < 10_000) return setError('The smallest gift is ₦100.');
    if (!name.trim()) return setError('Enter your name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Enter a valid email address.');

    setSubmitting(true);
    try {
      // Ask the server for the authoritative amount first. If the page is nearly full, the server
      // clamps it; show the adjusted amount instead of silently charging something else.
      const options = await getLoveCheckoutOptions(page.id, amountMinor, coverFee);
      if (options.listAmountMinor !== amountMinor) {
        setAmount(String(options.listAmountMinor / 100));
        setError(
          `This page only has ${formatPrice(options.listAmountMinor, 'NGN')} left before the target. ` +
            'The amount was adjusted — review it and send again, or enable overfunding on the page.',
        );
        setSubmitting(false);
        return;
      }

      const result = await startLoveContribution({
        pageId: page.id,
        amountMinor,
        coverFee,
        contributorName: name.trim(),
        contributorEmail: email.trim(),
        contributorPhone: phone.trim() || undefined,
        message: message.trim() || undefined,
        anonymous: anonymous && page.allowAnonymous,
        provider: options.providers[0]?.id,
      });

      const destination = checkoutUrlFor(result);
      if (destination) {
        window.location.assign(destination);
        return;
      }
      // No checkout destination means the order was free; Send Love amounts are never free, so refresh.
      queryClient.invalidateQueries({ queryKey: ['love-page', page.id] });
      setOpen(false);
      toast.success('Gift sent');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start checkout. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const hide = async (contribution: LoveContribution) => {
    if (!page) return;
    try {
      await hideLoveContribution(contribution.id, !contribution.hidden);
      queryClient.invalidateQueries({ queryKey: ['love-page', page.id] });
      toast.success(contribution.hidden ? 'Message shown' : 'Message hidden');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update the message');
    }
  };

  if (pageQuery.isLoading) {
    return (
      <div className="grid min-h-[70vh] place-items-center">
        <LoadingBot segment="love" size={56} />
      </div>
    );
  }

  if (pageQuery.error || !page) {
    return (
      <div className="mx-auto max-w-[600px] px-6 py-20">
        <EmptyState
          icon={<AlertTriangle size={20} />}
          title="Page not found"
          description={(pageQuery.error as Error | null)?.message || 'This Send Love page may have been removed or is still a draft.'}
          action={
            <Link to="/love" className="text-sm font-semibold text-primary hover:underline">
              Back to Send Love
            </Link>
          }
        />
      </div>
    );
  }

  const paidStatus = statusQuery.data?.status;
  const justPaid = paidStatus === 'paid';
  const failed = paidStatus === 'failed';

  return (
    <div className="w-full text-foreground">
      <Helmet>
        <title>{`${page.title} — Send Love on Kith`}</title>
        <meta name="description" content={page.story.slice(0, 180) || 'Send love on Kith.'} />
        <meta property="og:type" content="website" />
        <meta property="og:title" content={page.title} />
        <meta property="og:description" content={page.story.slice(0, 180) || 'Send love on Kith.'} />
        {page.coverUrl && <meta property="og:image" content={page.coverUrl} />}
        <meta property="og:url" content={shareLink} />
        <meta name="twitter:card" content="summary_large_image" />
      </Helmet>

      <div className="mx-auto max-w-[980px] px-4 pb-20 pt-5 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link
            to={page.isOwner ? '/love' : '/'}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft size={14} /> {page.isOwner ? 'Send Love' : 'Kith'}
          </Link>
          <div className="flex items-center gap-1.5">
            {page.isOwner && (
              <Link
                to={`/love/${page.id}/edit`}
                className="inline-flex h-8 items-center gap-1 rounded-control border border-border px-2.5 text-[11px] font-semibold transition-colors hover:border-border-strong hover:bg-muted"
              >
                Edit page
              </Link>
            )}
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex h-8 items-center gap-1 rounded-control border border-border px-2.5 text-[11px] font-semibold transition-colors hover:border-border-strong hover:bg-muted"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              onClick={share}
              className="inline-flex h-8 items-center gap-1 rounded-control bg-primary px-2.5 text-[11px] font-bold text-primary-foreground transition-colors hover:bg-[var(--ds-primary-hover)]"
            >
              <Share2 size={12} /> Share
            </button>
          </div>
        </div>

        {justPaid && (
          <div className="mb-4 flex items-start gap-2 rounded-panel border border-success/30 bg-success/10 p-4 text-sm text-success">
            <Check size={16} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold">Your gift is in. Thank you.</p>
              <p className="text-success/80">
                {statusQuery.data?.amountMinor
                  ? `${formatPrice(statusQuery.data.amountMinor, statusQuery.data.currency)} sent. `
                  : ''}
                The page has been updated.
              </p>
            </div>
          </div>
        )}
        {failed && (
          <div className="mb-4 flex items-start gap-2 rounded-panel border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <p>That payment did not go through. You can try again below.</p>
          </div>
        )}
        {cancelled && !justPaid && (
          <div className="mb-4 flex items-start gap-2 rounded-panel border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <p>Checkout was cancelled. Nothing was charged.</p>
          </div>
        )}
        {page.status === 'draft' && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-warning/30 bg-warning/10 p-4 text-sm">
            <span className="flex items-center gap-2 text-warning">
              <Lock size={15} /> This page is a draft. Only you can see it.
            </span>
            <Link to={`/love/${page.id}/edit`} className="font-semibold text-foreground underline-offset-4 hover:underline">
              Publish it
            </Link>
          </div>
        )}
        {page.status === 'archived' && (
          <div className="mb-4 flex items-start gap-2 rounded-panel border border-border bg-muted p-4 text-sm text-muted-foreground">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <p>This page is archived. Gifts raised so far stay available to the owner.</p>
          </div>
        )}

        <div className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
          <div className="relative aspect-[16/9] bg-muted sm:aspect-[2.1/1]">
            {page.coverUrl ? (
              <img src={page.coverUrl} alt="" className="h-full w-full object-cover" />
            ) : (
              <div className="grid h-full place-items-center text-faint">
                <Heart size={32} />
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-black/10" />
            <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-3 p-4 sm:p-6">
              <div>
                {page.occasion && (
                  <span className="inline-flex items-center gap-1 rounded-pill bg-white/15 px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.16em] text-white backdrop-blur">
                    <Sparkles size={10} /> {page.occasion}
                  </span>
                )}
                <h1 className="mt-2 max-w-[22ch] font-display text-2xl font-bold leading-[1.02] tracking-[-0.04em] text-white sm:text-4xl">
                  {page.title}
                </h1>
                {page.recipientName && (
                  <p className="mt-1 text-sm text-white/80">For {page.recipientName}</p>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-5 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-5">
              {page.story && (
                <div>
                  <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{page.story}</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Heart size={12} className="text-primary" /> Hosted by {owner?.name ?? 'a Kith member'}
                </span>
                {days !== null && (
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarDays size={12} /> {days === 0 ? 'Ends today' : `${days} days left`}
                  </span>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <h2 className="font-display text-sm font-bold">Recent gifts</h2>
                  <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-faint">
                    {page.contributorCount} total
                  </span>
                </div>
                {page.contributions.length === 0 ? (
                  <div className="rounded-control border border-dashed border-border p-5 text-center">
                    <p className="text-sm font-semibold">Be the first to send love.</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">Your gift and message will show up here.</p>
                  </div>
                ) : (
                  <div>
                    {page.contributions.map(contribution => (
                      <ContributionRow
                        key={contribution.id}
                        contribution={contribution}
                        page={page}
                        onHide={page.isOwner ? hide : undefined}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
              <Progress page={page} />
              {canContribute ? (
                <Button
                  fullWidth
                  size="lg"
                  onClick={() => {
                    setOpen(true);
                    setError(null);
                  }}
                  leftIcon={<Heart size={16} className="fill-current" />}
                >
                  Send love
                </Button>
              ) : page.isOwner ? (
                <div className="rounded-control border border-border bg-muted p-3 text-center text-xs text-muted-foreground">
                  This is your page. Share the link so others can send love.
                </div>
              ) : (
                <div className="rounded-control border border-border bg-muted p-3 text-center text-xs text-muted-foreground">
                  This page is not accepting gifts right now.
                </div>
              )}
              {page.remainingCents !== null && page.remainingCents > 0 && canContribute && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(true);
                    giftFullAmount();
                  }}
                  className="w-full rounded-control border border-border px-3 py-2 text-xs font-semibold transition-colors hover:border-border-strong hover:bg-muted"
                >
                  Gift the full amount · {formatPrice(page.remainingCents, page.currency)} to go
                </button>
              )}
              <div className="rounded-control border border-border/70 bg-surface p-3 text-[11px] leading-relaxed text-muted-foreground">
                <p className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Lock size={11} /> How money is handled
                </p>
                <p className="mt-1">
                  Gifts are collected securely in naira and credited to the host’s Kith balance.
                  A {feeBps / 100}% platform fee applies; you can see exactly who pays it before you pay.
                </p>
              </div>
            </div>
          </div>
        </div>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-[11px] text-faint">
          <Link2 size={10} /> Inspired by Lauren.
        </p>
      </div>

      <Dialog
        open={open}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
        title="Send love"
        description={page.targetCents ? `Gift any amount toward ${page.title}.` : `Send a gift to ${owner?.name ?? 'the host'}.`}
        size="md"
        footer={
          <div className="space-y-3">
            <div className="space-y-1 text-sm">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">You pay</span>
                <span className="font-display text-lg font-bold tabular-nums">{formatPrice(buyerTotal, 'NGN')}</span>
              </div>
              {amountMinor > 0 && (
                <div className="flex items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>{coverFee ? `Includes ${formatPrice(feeMinor, 'NGN')} platform fee` : `${formatPrice(feeMinor, 'NGN')} fee comes out of the gift`}</span>
                  <span>{formatPrice(beneficiaryNet, 'NGN')} reaches the page</span>
                </div>
              )}
            </div>
            <Button fullWidth size="lg" loading={submitting} onClick={submit}>
              {buyerTotal > 0 ? `Pay ${formatPrice(buyerTotal, 'NGN')}` : 'Send love'}
            </Button>
            <p className="text-center text-[10px] text-faint">Secure checkout with Bachs · Naira only</p>
          </div>
        }
      >
        <div className="space-y-4">
          <div>
            <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Choose an amount</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SUGGESTED_NAIRA.map(naira => (
                <button
                  key={naira}
                  type="button"
                  onClick={() => pickAmount(naira)}
                  className={cn(
                    'rounded-control border px-2 py-2 text-xs font-semibold tabular-nums transition-colors',
                    amount === String(naira)
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border hover:border-border-strong',
                  )}
                >
                  {formatPrice(naira * 100, 'NGN')}
                </button>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-faint">₦</span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={100}
                  step={1}
                  value={amount}
                  onChange={event => {
                    setAmount(event.target.value);
                    setError(null);
                  }}
                  placeholder="Custom amount"
                  className="pl-7"
                />
              </div>
              {page.remainingCents !== null && page.remainingCents > 0 && (
                <Button variant="outline" size="md" onClick={giftFullAmount} className="shrink-0">
                  Full amount
                </Button>
              )}
            </div>
            {page.remainingCents !== null && page.remainingCents > 0 && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {formatPrice(page.remainingCents, 'NGN')} left to reach the target.
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Your name" htmlFor="love-name">
              <Input
                id="love-name"
                value={name}
                onChange={event => setName(event.target.value)}
                placeholder="Ada"
                autoComplete="name"
                maxLength={120}
              />
            </Field>
            <Field label="Email" htmlFor="love-email" hint="For your receipt.">
              <Input
                id="love-email"
                type="email"
                value={email}
                onChange={event => setEmail(event.target.value)}
                placeholder="ada@example.com"
                autoComplete="email"
              />
            </Field>
          </div>
          <Field label="Phone" htmlFor="love-phone" optional hint="Only if the host may need to reach you.">
            <Input
              id="love-phone"
              type="tel"
              value={phone}
              onChange={event => setPhone(event.target.value)}
              placeholder="+234 801 234 5678"
              autoComplete="tel"
            />
          </Field>

          {page.allowMessages && (
            <Field label="Message" htmlFor="love-message" optional>
              <Textarea
                id="love-message"
                value={message}
                onChange={event => setMessage(event.target.value)}
                placeholder="Happy birthday! Have the best year."
                rows={3}
                maxLength={500}
              />
            </Field>
          )}

          <div className="space-y-2">
            {page.allowAnonymous && (
              <label className="flex cursor-pointer items-start gap-3 rounded-control border border-border p-3 transition-colors hover:border-border-strong">
                <input
                  type="checkbox"
                  checked={anonymous}
                  onChange={event => setAnonymous(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border accent-[var(--ds-primary)]"
                />
                <span>
                  <span className="block text-sm font-semibold">Give anonymously</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    Your name stays private. We still keep your email for the receipt.
                  </span>
                </span>
              </label>
            )}
            {page.feePayer === 'seller' && (
              <label className="flex cursor-pointer items-start gap-3 rounded-control border border-border p-3 transition-colors hover:border-border-strong">
                <input
                  type="checkbox"
                  checked={coverFee}
                  onChange={event => setCoverFee(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border accent-[var(--ds-primary)]"
                />
                <span>
                  <span className="block text-sm font-semibold">Cover the platform fee</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    The host receives your full gift instead of {formatPrice(Math.max(0, amountMinor - feeMinor), 'NGN')}.
                  </span>
                </span>
              </label>
            )}
            {page.feePayer === 'buyer' && (
              <div className="flex items-start gap-2 rounded-control border border-border bg-muted/60 p-3 text-xs text-muted-foreground">
                <Check size={13} className="mt-0.5 shrink-0 text-primary" />
                <span>
                  The {feeBps / 100}% platform fee is added on top, so {formatPrice(amountMinor, 'NGN')} reaches the page.
                </span>
              </div>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-control border border-destructive/25 bg-destructive/5 p-3 text-xs text-destructive">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
