import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { doc, updateDoc } from 'firebase/firestore';
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  CreditCard,
  Loader2,
  Printer,
  ReceiptText,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { auth, db } from '../firebase';
import { LoadingBot } from '../components/loading/LoadingBot';
import {
  DEFAULT_PREMIUM_STYLE,
  PREMIUM_STYLES,
  normalizePremiumStyle,
  premiumNameClass,
  type PremiumStyle,
} from '../components/PremiumName';
import {
  cancelCommunityMembership,
  cancelPlatformSubscription,
  formatPrice,
  getMyMemberships,
  getMyPremium,
  getOrderStatus,
  getReceipt,
  checkoutUrlFor,
  startPremiumCheckout,
  type CheckoutCurrency,
  type MembershipReceipt,
  type MyMembershipsResponse,
  type MyPremiumResponse,
  type PremiumInterval,
  type PremiumPlanOption,
  type Receipt,
} from '../lib/payments';

function date(value: string | null, withTime = false): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

function stateBadge(state: string): { label: string; className: string } {
  if (state === 'active') return { label: 'Active', className: 'bg-green-500/12 text-green-600' };
  if (state === 'non-renewing') return { label: 'Renewal cancelled', className: 'bg-amber-500/12 text-amber-600' };
  if (state === 'grace') return { label: 'Grace period', className: 'bg-amber-500/15 text-amber-700' };
  if (state === 'pending') return { label: 'Pending', className: 'bg-foreground/10 text-foreground/60' };
  return { label: 'Ended', className: 'bg-red-500/12 text-red-600' };
}

function ReceiptModal({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getReceipt(orderId)
      .then(result => {
        if (!cancelled) setReceipt(result);
      })
      .catch(e => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load this receipt');
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-background/75 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-6 shadow-2xl">
        <button
          onClick={onClose}
          aria-label="Close receipt"
          className="absolute right-3 top-3 rounded-lg p-1.5 text-[var(--ds-muted-foreground)] hover:bg-foreground/10"
        >
          <X size={16} />
        </button>

        {error ? (
          <p className="flex items-start gap-2 text-sm text-destructive">
            <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        ) : !receipt ? (
          <div className="flex items-center gap-3 py-10 text-sm text-[var(--ds-muted-foreground)]" role="status" aria-live="polite" aria-busy="true">
            <LoadingBot segment="library" size={32} decorative /> Loading receipt…
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[var(--ds-muted-foreground)]">
              <ReceiptText size={15} /> Receipt
            </div>
            <h2 className="mt-2 text-xl font-bold">{receipt.title}</h2>
            <p className="mt-1 text-sm text-[var(--ds-muted-foreground)]">
              Paid {date(receipt.paidAt, true)} · {receipt.provider}
            </p>

            <dl className="mt-5 space-y-2 border-t border-[var(--ds-border)] pt-4 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--ds-muted-foreground)]">Amount</dt>
                <dd className="font-semibold">{formatPrice(receipt.amountCents, receipt.currency)}</dd>
              </div>
              {receipt.periodStart && receipt.periodEnd && (
                <div className="flex justify-between gap-4">
                  <dt className="text-[var(--ds-muted-foreground)]">Period paid for</dt>
                  <dd className="text-right font-medium">
                    {date(receipt.periodStart)} – {date(receipt.periodEnd)}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--ds-muted-foreground)]">Buyer</dt>
                <dd className="text-right font-medium">{receipt.buyer.name}</dd>
              </div>
              {receipt.seller && (
                <div className="flex justify-between gap-4">
                  <dt className="text-[var(--ds-muted-foreground)]">Paid to</dt>
                  <dd className="text-right font-medium">{receipt.seller.name}</dd>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--ds-muted-foreground)]">Reference</dt>
                <dd className="text-right font-mono text-xs">{receipt.orderId}</dd>
              </div>
              {receipt.providerTransactionId && (
                <div className="flex justify-between gap-4">
                  <dt className="text-[var(--ds-muted-foreground)]">Paystack transaction</dt>
                  <dd className="text-right font-mono text-xs">{receipt.providerTransactionId}</dd>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <dt className="text-[var(--ds-muted-foreground)]">Status</dt>
                <dd className="text-right font-medium capitalize">{receipt.status}</dd>
              </div>
            </dl>

            <div className="mt-6 flex gap-2">
              <button
                onClick={() => window.print()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-primary px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary/90"
              >
                <Printer size={15} /> Print / save PDF
              </button>
              <button
                onClick={onClose}
                className="rounded-full border border-[var(--ds-border)] px-4 py-2.5 text-sm font-semibold hover:bg-foreground/5"
              >
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * A buyer's billing home: membership cards, the period each payment covered, printable receipts and
 * cancellation that keeps the current paid period.
 */
export default function BillingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [data, setData] = useState<MyMembershipsResponse | null>(null);
  const [premium, setPremium] = useState<MyPremiumResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [premiumLoading, setPremiumLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [premiumError, setPremiumError] = useState<string | null>(null);
  const [busyCommunity, setBusyCommunity] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const [busyPremium, setBusyPremium] = useState(false);
  const [confirmPremiumCancel, setConfirmPremiumCancel] = useState(false);
  const [currency, setCurrency] = useState<CheckoutCurrency>('NGN');
  const [interval, setInterval] = useState<PremiumInterval>('month');
  const [style, setStyle] = useState<PremiumStyle>(DEFAULT_PREMIUM_STYLE);
  const [savingStyle, setSavingStyle] = useState(false);

  const receiptId = searchParams.get('receipt');
  const paidOrderId = searchParams.get('order');

  const load = useCallback(async () => {
    setLoading(true);
    setPremiumLoading(true);
    const [membershipsResult, premiumResult] = await Promise.allSettled([
      getMyMemberships(),
      getMyPremium(),
    ]);

    if (membershipsResult.status === 'fulfilled') {
      setData(membershipsResult.value);
      setError(null);
    } else {
      setError(
        membershipsResult.reason instanceof Error
          ? membershipsResult.reason.message
          : 'Could not load your memberships',
      );
    }
    setLoading(false);

    if (premiumResult.status === 'fulfilled') {
      setPremium(premiumResult.value);
      setPremiumError(null);
    } else {
      setPremiumError(
        premiumResult.reason instanceof Error
          ? premiumResult.reason.message
          : 'Could not load Kith Premium',
      );
    }
    setPremiumLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Paystack sends the buyer back with `?order=...`. Verify it here as well as in the webhook, so
  // a delayed or unreachable webhook still grants Premium and the page shows the new period.
  useEffect(() => {
    if (!paidOrderId) return;
    let cancelled = false;

    getOrderStatus(paidOrderId)
      .then(status => {
        if (cancelled) return;
        if (status.status === 'paid') toast.success('Kith Premium is active.');
        else if (status.status === 'failed') toast.error('That payment did not complete.');
        return load();
      })
      .catch(e => {
        if (!cancelled) toast.error(e instanceof Error ? e.message : 'Could not verify the payment');
      })
      .finally(() => {
        if (cancelled) return;
        const next = new URLSearchParams(searchParams);
        next.delete('order');
        next.delete('provider');
        setSearchParams(next, { replace: true });
      });

    return () => {
      cancelled = true;
    };
  }, [paidOrderId, load, searchParams, setSearchParams]);

  // Start the chooser on whatever the member already has (or last had) so a renewal is one click.
  useEffect(() => {
    if (!premium) return;
    setStyle(normalizePremiumStyle(premium.entitlement.premiumStyle));
    const sub = premium.premium;
    if (!sub) return;
    setCurrency(sub.currency === 'USD' ? 'USD' : 'NGN');
    setInterval(sub.interval === 'year' ? 'year' : 'month');
  }, [premium]);

  const cancel = async (communityId: string, mode: 'period_end' | 'now') => {
    setBusyCommunity(communityId);
    try {
      const result = await cancelCommunityMembership(communityId, mode);
      if (!result.cancelled) {
        toast('There is no renewal to cancel for this membership.');
      } else if (mode === 'period_end' && result.accessUntil) {
        toast.success(`Renewal cancelled. You keep access until ${date(result.accessUntil)}.`);
      } else {
        toast.success('Membership cancelled.');
      }
      setConfirmCancel(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not cancel the renewal');
    } finally {
      setBusyCommunity(null);
    }
  };

  const subscribe = async (plan: PremiumPlanOption) => {
    setBusyPremium(true);
    try {
      const result = await startPremiumCheckout(plan.id);
      const destination = checkoutUrlFor(result);
      if (destination) {
        window.location.href = destination;
        return;
      }
      toast.success('Kith Premium is active.');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start the Premium checkout');
    } finally {
      setBusyPremium(false);
    }
  };

  const cancelPremium = async () => {
    setBusyPremium(true);
    try {
      const result = await cancelPlatformSubscription('period_end');
      if (!result.cancelled) {
        toast('There is no Premium renewal to cancel.');
      } else if (result.accessUntil) {
        toast.success(`Renewal cancelled. Premium stays on until ${date(result.accessUntil)}.`);
      } else {
        toast.success('Premium renewal cancelled.');
      }
      setConfirmPremiumCancel(false);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not cancel the Premium renewal');
    } finally {
      setBusyPremium(false);
    }
  };

  const chooseStyle = async (next: PremiumStyle) => {
    const previous = style;
    setStyle(next);
    setSavingStyle(true);
    try {
      const uid = auth.currentUser?.uid;
      if (!uid) throw new Error('Sign in required');
      await updateDoc(doc(db, 'users', uid), { premiumStyle: next });
      toast.success('Name style updated.');
    } catch {
      setStyle(previous);
      toast.error("Couldn't save your name style");
    } finally {
      setSavingStyle(false);
    }
  };

  const memberships = data?.memberships ?? [];
  const receipts = data?.receipts ?? [];
  const receiptRows = [
    ...receipts.map(receipt => ({
      orderId: receipt.orderId,
      paidAt: receipt.paidAt,
      title: receipt.communityName,
      periodStart: receipt.periodStart,
      periodEnd: receipt.periodEnd,
      amountCents: receipt.amountCents,
      currency: receipt.currency,
    })),
    ...(premium?.receipts ?? []).map(receipt => ({
      orderId: receipt.orderId,
      paidAt: receipt.paidAt,
      title: 'Kith Premium',
      periodStart: receipt.periodStart,
      periodEnd: receipt.periodEnd,
      amountCents: receipt.amountCents,
      currency: receipt.currency,
    })),
  ].sort((a, b) => {
    const aTime = a.paidAt ? Date.parse(a.paidAt) : 0;
    const bTime = b.paidAt ? Date.parse(b.paidAt) : 0;
    return bTime - aTime;
  });
  const receiptsByCommunity = new Map<string, MembershipReceipt[]>();
  for (const receipt of receipts) {
    const list = receiptsByCommunity.get(receipt.communityId) ?? [];
    list.push(receipt);
    receiptsByCommunity.set(receipt.communityId, list);
  }

  const premiumPlans = premium?.plans ?? [];
  const selectedPlan =
    premiumPlans.find(plan => plan.currency === currency && plan.interval === interval) ??
    premiumPlans[0] ??
    null;
  const entitlement = premium?.entitlement;
  const premiumSubscription = premium?.premium ?? null;
  const isPremium = Boolean(entitlement?.isPremium);
  const premiumState = premiumSubscription?.state ?? (isPremium ? 'active' : 'expired');
  const canCancelPremiumRenewal = !!premiumSubscription?.canCancelRenewal;
  // A non-renewing plan keeps the paid period, so switching early would double-bill. Only offer
  // checkout once there is no paid time left (grace/expired) or the member is not subscribed.
  const canChoosePlan = !isPremium || premiumState === 'expired' || premiumState === 'grace';

  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 py-10 text-[var(--ds-foreground)]">
      <button
        type="button"
        onClick={() => (window.history.length > 1 ? window.history.back() : undefined)}
        className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ds-muted-foreground)] hover:text-foreground"
      >
        <ArrowLeft size={16} /> Back
      </button>

      <div>
        <h1 className="text-3xl font-bold tracking-tight">Billing &amp; receipts</h1>
        <p className="mt-2 text-[var(--ds-muted-foreground)]">
          Kith Premium, community memberships, the period each payment covered, and every receipt.
        </p>
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-control border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      {loading || premiumLoading ? (
        <div className="flex items-center gap-3 py-16 text-sm text-[var(--ds-muted-foreground)]" role="status" aria-live="polite" aria-busy="true">
          <LoadingBot segment="marketplace" size={40} decorative />
          <span>Loading your billing…</span>
        </div>
      ) : (
        <>
          <section className="space-y-4">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <Sparkles size={15} /> Kith Premium
            </h2>

            {premiumError && (
              <p role="alert" className="flex items-start gap-2 rounded-control border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle size={16} className="mt-0.5 shrink-0" /> {premiumError}
              </p>
            )}

            {!premium ? (
              <p className="text-sm text-[var(--ds-muted-foreground)]">Premium billing is unavailable right now.</p>
            ) : (
              <div className="rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-5 shadow-[var(--ds-shadow-soft)]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span
                      className={`premium-mark premium-mark--${style} mt-0.5`}
                      style={{ width: 30, height: 30 }}
                      aria-hidden
                    >
                      <Sparkles size={16} strokeWidth={2.6} />
                    </span>
                    <div>
                      <p className="text-lg font-bold leading-tight">Kith Premium</p>
                      <p className="mt-1 max-w-md text-sm text-[var(--ds-muted-foreground)]">
                        A premium name treatment and mark, a profile ring and up to 2,000 characters per post.
                      </p>
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      isPremium ? stateBadge(premiumState).className : 'bg-foreground/10 text-foreground/60'
                    }`}
                  >
                    {isPremium ? stateBadge(premiumState).label : 'Not subscribed'}
                  </span>
                </div>

                {isPremium && (
                  <>
                    <div className="mt-4 grid gap-3 text-sm sm:grid-cols-4">
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">Plan</p>
                        <p className="mt-0.5 font-medium">
                          {premiumSubscription
                            ? `${formatPrice(premiumSubscription.amountCents, premiumSubscription.currency)} / ${
                                premiumSubscription.interval === 'year' ? 'year' : 'month'
                              }`
                            : 'Kith Premium'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">Last paid</p>
                        <p className="mt-0.5 font-medium">{date(premiumSubscription?.lastPaidAt ?? null, true)}</p>
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          {premiumState === 'non-renewing' ? 'Premium ends' : 'Current period ends'}
                        </p>
                        <p className="mt-0.5 font-medium">
                          {date(premiumSubscription?.currentPeriodEnd ?? entitlement?.premiumUntil ?? null)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          {premiumState === 'grace' ? 'Removed on' : premiumState === 'non-renewing' ? 'Renewal' : 'Next charge'}
                        </p>
                        <p className="mt-0.5 font-medium">
                          {premiumState === 'non-renewing'
                            ? 'Cancelled'
                            : premiumState === 'grace'
                              ? date(premiumSubscription?.accessUntil ?? null)
                              : date(premiumSubscription?.currentPeriodEnd ?? entitlement?.premiumUntil ?? null)}
                        </p>
                      </div>
                    </div>

                    <div className="mt-5 border-t border-[var(--ds-border)] pt-4">
                      <div className="flex items-center gap-2">
                        <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          Name style
                        </p>
                        {savingStyle && <Loader2 size={13} className="animate-spin text-[var(--ds-muted-foreground)]" />}
                      </div>
                      <p className="mt-1 text-xs text-[var(--ds-muted-foreground)]">
                        Shown on your profile, posts, comments and in search. It never replaces your verified badge.
                      </p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-3">
                        {PREMIUM_STYLES.map(option => (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() => chooseStyle(option.id)}
                            disabled={savingStyle}
                            aria-pressed={style === option.id}
                            className={`rounded-xl border p-3 text-left transition-colors disabled:opacity-60 ${
                              style === option.id
                                ? 'border-primary bg-primary/5'
                                : 'border-[var(--ds-border)] hover:bg-foreground/5'
                            }`}
                          >
                            <span className={premiumNameClass(option.id, 'block truncate text-sm font-bold')}>
                              {auth.currentUser?.displayName || 'Your name'}
                            </span>
                            <span className="mt-1 block text-[11px] text-[var(--ds-muted-foreground)]">
                              {option.label} · {option.blurb}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {canCancelPremiumRenewal && (
                      <div className="mt-4 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmPremiumCancel(true)}
                          disabled={busyPremium}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ds-border)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ds-muted-foreground)] hover:bg-foreground/5 disabled:opacity-50"
                        >
                          {busyPremium && <Loader2 size={13} className="animate-spin" />}
                          Cancel renewal
                        </button>
                        <span className="text-xs text-[var(--ds-muted-foreground)]">
                          You keep Premium until the end of the period you paid for.
                        </span>
                      </div>
                    )}
                    {premiumState === 'non-renewing' && (
                      <p className="mt-4 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-700 dark:text-amber-400">
                        Renewal is cancelled. Premium stays on until{' '}
                        {date(premiumSubscription?.currentPeriodEnd ?? entitlement?.premiumUntil ?? null)}; you can
                        subscribe again after that.
                      </p>
                    )}
                  </>
                )}

                {canChoosePlan && selectedPlan && (
                  <div className="mt-4 rounded-xl border border-[var(--ds-border)] bg-[var(--ds-muted)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm font-semibold">{isPremium ? 'Renew Premium' : 'Choose a plan'}</p>
                      <div className="flex gap-1 rounded-full border border-[var(--ds-border)] bg-[var(--ds-surface)] p-1">
                        {(['NGN', 'USD'] as const).map(code => (
                          <button
                            key={code}
                            type="button"
                            onClick={() => setCurrency(code)}
                            aria-pressed={currency === code}
                            className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                              currency === code
                                ? 'bg-primary text-white'
                                : 'text-[var(--ds-muted-foreground)] hover:bg-foreground/5'
                            }`}
                          >
                            {code}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      {(['month', 'year'] as const).map(kind => {
                        const option = premiumPlans.find(plan => plan.currency === currency && plan.interval === kind);
                        if (!option) return null;
                        return (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => setInterval(kind)}
                            aria-pressed={interval === kind}
                            className={`rounded-xl border p-3 text-left transition-colors ${
                              interval === kind
                                ? 'border-primary bg-[var(--ds-surface)]'
                                : 'border-[var(--ds-border)] bg-[var(--ds-surface)]/60 hover:bg-[var(--ds-surface)]'
                            }`}
                          >
                            <span className="block text-[11px] font-semibold uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                              {kind === 'month' ? 'Monthly' : 'Yearly'}
                            </span>
                            <span className="mt-0.5 block text-base font-bold">
                              {formatPrice(option.amountMinor, option.currency)}
                            </span>
                            <span className="block text-[11px] text-[var(--ds-muted-foreground)]">
                              {kind === 'month' ? 'per month' : 'per year · 2 months free'}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => subscribe(selectedPlan)}
                      disabled={busyPremium}
                      className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-50"
                    >
                      {busyPremium && <Loader2 size={15} className="animate-spin" />}
                      {isPremium ? 'Renew' : 'Subscribe'} · {formatPrice(selectedPlan.amountMinor, selectedPlan.currency)} /{' '}
                      {selectedPlan.interval === 'year' ? 'year' : 'month'}
                    </button>
                    <p className="mt-2 text-center text-[11px] text-[var(--ds-muted-foreground)]">
                      Secure recurring billing through Paystack. Cancel anytime from this page.
                    </p>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="space-y-4">
            <h2 className="text-sm font-bold">Community memberships</h2>
            {memberships.length === 0 ? (
              <div className="rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-8 text-center">
                <CreditCard className="mx-auto text-[var(--ds-faint)]" size={28} />
                <p className="mt-3 text-sm font-semibold">Nothing billed yet</p>
                <p className="mt-1 text-sm text-[var(--ds-muted-foreground)]">
                  Paid community memberships and their receipts show up here.
                </p>
              </div>
            ) : (
              memberships.map(membership => {
                const badge = stateBadge(membership.state);
                const history = receiptsByCommunity.get(membership.communityId) ?? [];
                return (
                  <div
                    key={membership.communityId}
                    className="rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-5 shadow-[var(--ds-shadow-soft)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <Link
                          to={`/feed?view=community&id=${encodeURIComponent(membership.communityId)}`}
                          className="font-semibold hover:underline"
                        >
                          {membership.communityName}
                        </Link>
                        <p className="mt-0.5 text-sm text-[var(--ds-muted-foreground)]">
                          {formatPrice(membership.amountCents, membership.currency)} ·{' '}
                          {membership.interval === 'month' ? 'per month' : 'one-time'}
                        </p>
                      </div>
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.className}`}>
                        {badge.label}
                      </span>
                    </div>

                    <div className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          Last paid
                        </p>
                        <p className="mt-0.5 font-medium">{date(membership.lastPaidAt, true)}</p>
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          {membership.state === 'non-renewing' ? 'Access ends' : 'Current period ends'}
                        </p>
                        <p className="mt-0.5 font-medium">{date(membership.currentPeriodEnd)}</p>
                      </div>
                      <div>
                        <p className="text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                          {membership.state === 'grace' ? 'Removed on' : 'Next charge'}
                        </p>
                        <p className="mt-0.5 font-medium">
                          {membership.state === 'non-renewing'
                            ? 'Cancelled'
                            : membership.state === 'grace'
                              ? date(membership.accessUntil)
                              : membership.currentPeriodEnd
                                ? date(membership.currentPeriodEnd)
                                : '—'}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      {membership.canCancelRenewal && (
                        <button
                          onClick={() => setConfirmCancel(membership.communityId)}
                          disabled={busyCommunity === membership.communityId}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--ds-border)] px-3.5 py-1.5 text-xs font-semibold text-[var(--ds-muted-foreground)] hover:bg-foreground/5 disabled:opacity-50"
                        >
                          {busyCommunity === membership.communityId && <Loader2 size={13} className="animate-spin" />}
                          Cancel renewal
                        </button>
                      )}
                      {(membership.state === 'expired' || membership.state === 'grace' || membership.state === 'non-renewing') && (
                        <Link
                          to={`/feed?view=community&id=${encodeURIComponent(membership.communityId)}`}
                          className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-primary/90"
                        >
                          <RefreshCw size={13} /> Renew membership
                        </Link>
                      )}
                      {history[0] && (
                        <button
                          onClick={() => setSearchParams({ receipt: history[0].orderId })}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                        >
                          <ReceiptText size={13} /> Latest receipt
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </section>

          <section className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <CalendarClock size={15} /> Payment history
            </h2>
            {receiptRows.length === 0 ? (
              <p className="text-sm text-[var(--ds-muted-foreground)]">No payments yet.</p>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-[var(--ds-border)]">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[var(--ds-muted)] text-[11px] uppercase tracking-widest text-[var(--ds-muted-foreground)]">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Paid</th>
                      <th className="px-4 py-3 font-semibold">For</th>
                      <th className="px-4 py-3 font-semibold">Period</th>
                      <th className="px-4 py-3 text-right font-semibold">Amount</th>
                      <th className="px-4 py-3 text-right font-semibold">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ds-border)]">
                    {receiptRows.map(receipt => (
                      <tr key={receipt.orderId} className="bg-[var(--ds-surface)]">
                        <td className="px-4 py-3 text-[var(--ds-muted-foreground)]">{date(receipt.paidAt, true)}</td>
                        <td className="px-4 py-3 font-medium">{receipt.title}</td>
                        <td className="px-4 py-3 text-[var(--ds-muted-foreground)]">
                          {receipt.periodStart && receipt.periodEnd
                            ? `${date(receipt.periodStart)} – ${date(receipt.periodEnd)}`
                            : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold">
                          {formatPrice(receipt.amountCents, receipt.currency)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            onClick={() => setSearchParams({ receipt: receipt.orderId })}
                            className="text-xs font-semibold text-primary hover:underline"
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {confirmPremiumCancel && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-background/75 backdrop-blur-sm" onClick={() => setConfirmPremiumCancel(false)} />
          <div className="relative w-full max-w-sm rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-6 shadow-2xl">
            <h2 className="text-lg font-bold">Cancel Premium renewal?</h2>
            <p className="mt-2 text-sm text-[var(--ds-muted-foreground)]">
              Future charges stop now. You keep Premium until the end of the period you already paid for.
              There is no refund for the current period.
            </p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={cancelPremium}
                disabled={busyPremium}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-50"
              >
                {busyPremium && <Loader2 size={14} className="animate-spin" />}
                Cancel renewal, keep Premium
              </button>
              <button
                onClick={() => setConfirmPremiumCancel(false)}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[var(--ds-muted-foreground)] hover:bg-foreground/5"
              >
                Keep my Premium
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmCancel && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-background/75 backdrop-blur-sm" onClick={() => setConfirmCancel(null)} />
          <div className="relative w-full max-w-sm rounded-2xl border border-[var(--ds-border)] bg-[var(--ds-surface)] p-6 shadow-2xl">
            <h2 className="text-lg font-bold">Cancel renewal?</h2>
            <p className="mt-2 text-sm text-[var(--ds-muted-foreground)]">
              Future charges stop now. You keep access until the end of the period you already paid for.
              There is no refund for the current period.
            </p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={() => cancel(confirmCancel, 'period_end')}
                disabled={busyCommunity === confirmCancel}
                className="rounded-full bg-primary px-4 py-2.5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-50"
              >
                Cancel renewal, keep access
              </button>
              <button
                onClick={() => cancel(confirmCancel, 'now')}
                disabled={busyCommunity === confirmCancel}
                className="rounded-full border border-destructive/40 px-4 py-2.5 text-sm font-semibold text-destructive hover:bg-destructive/10 disabled:opacity-50"
              >
                Leave now and lose this period
              </button>
              <button
                onClick={() => setConfirmCancel(null)}
                className="rounded-full px-4 py-2 text-sm font-semibold text-[var(--ds-muted-foreground)] hover:bg-foreground/5"
              >
                Keep my membership
              </button>
            </div>
          </div>
        </div>
      )}

      {receiptId && (
        <ReceiptModal
          orderId={receiptId}
          onClose={() => {
            const next = new URLSearchParams(searchParams);
            next.delete('receipt');
            setSearchParams(next, { replace: true });
          }}
        />
      )}
    </div>
  );
}
