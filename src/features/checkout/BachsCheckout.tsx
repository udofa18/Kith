import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Loader2,
  Lock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { formatPrice } from '../../lib/payments';
import { useBachsCheckout } from './useBachsCheckout';

const KIND_LABELS: Record<string, string> = {
  product: 'Product',
  event_ticket: 'Event ticket',
  event_boost: 'Event boost',
  product_boost: 'Product boost',
  community_membership: 'Community membership',
  platform_subscription: 'Kith Premium',
  love_contribution: 'Send Love',
};

function kindLabel(kind: string | undefined): string {
  return (kind && KIND_LABELS[kind]) || 'Checkout';
}

function guestTokenKey(orderId: string): string {
  return `kith-checkout-token:${orderId}`;
}

/**
 * Kith-owned embedded checkout for one-time Bachs payments (Elements drop-in Payment Element).
 * The browser never fulfils an order: it confirms the payment, then polls Kith's server which
 * waits for Bachs/webhooks and reconciles the order. `redirect_status` is never trusted.
 */
export default function BachsCheckout() {
  const { orderId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const queryToken = searchParams.get('token') ?? searchParams.get('loveToken');
  const token = useMemo(() => {
    if (queryToken) return queryToken;
    if (typeof window === 'undefined') return null;
    try {
      return window.sessionStorage.getItem(guestTokenKey(orderId));
    } catch {
      return null;
    }
  }, [orderId, queryToken]);

  useEffect(() => {
    if (!queryToken || typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(guestTokenKey(orderId), queryToken);
    } catch {
      /* private browsing / storage disabled: the query token still works */
    }
  }, [orderId, queryToken]);

  const returnCheckoutId = searchParams.get('checkout_id');
  const redirectStatus = searchParams.get('redirect_status');

  const {
    session,
    phase,
    error,
    paymentError,
    widgetError,
    widgetLoading,
    elementReady,
    elementAvailable,
    submitting,
    needsAction,
    restarting,
    containerRef,
    pay,
    restart,
    remountWidget,
  } = useBachsCheckout({ orderId, token, returnCheckoutId, redirectStatus });

  const returnUrl = useMemo(() => {
    if (!session) return null;
    const base = session.returnPath || '/';
    const url = new URL(base, window.location.origin);
    url.searchParams.set('order', session.orderId);
    if (session.provider) url.searchParams.set('provider', session.provider);
    if (token) url.searchParams.set('loveToken', token);
    return `${url.pathname}${url.search}${url.hash}`;
  }, [session, token]);

  const didAutoRedirect = useRef(false);
  useEffect(() => {
    if (phase !== 'paid' || !returnUrl || didAutoRedirect.current) return;
    didAutoRedirect.current = true;
    const timer = window.setTimeout(() => navigate(returnUrl, { replace: true }), 2600);
    return () => window.clearTimeout(timer);
  }, [phase, returnUrl, navigate]);

  const goBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      navigate(-1);
      return;
    }
    const fallback = session?.returnPath || '/';
    navigate(fallback);
  };

  const handleRestart = async () => {
    const ok = await restart();
    if (!ok) return;
    if (returnCheckoutId || redirectStatus) {
      // Drop the stale redirect query so a reload resumes the new attempt cleanly.
      const params = new URLSearchParams();
      if (token) params.set('token', token);
      const query = params.toString();
      navigate(`/checkout/${encodeURIComponent(orderId)}${query ? `?${query}` : ''}`, { replace: true });
    }
  };

  const shell = (children: ReactNode, showBack = true) => (
    <div className="flex min-h-full w-full flex-1 flex-col items-center justify-center bg-background px-4 py-8 text-foreground sm:py-14">
      <div className="w-full max-w-[460px]">
        {showBack && (
          <div className="mb-4 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={goBack}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft size={14} /> Back
            </button>
            {orderId && (
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
                Order {orderId.slice(0, 8)}
              </span>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );

  if (phase === 'loading') {
    return (
      <div className="flex min-h-full w-full flex-1 items-center justify-center bg-background px-4 py-16">
        <Helmet>
          <title>Secure checkout — Kith</title>
        </Helmet>
        <LoadingBot segment="default" size={56} caption label="Loading secure checkout" />
      </div>
    );
  }

  if (phase === 'error' || (!session && phase !== 'paid' && phase !== 'failed')) {
    return shell(
      <section className="rounded-panel border border-border bg-surface p-6 text-center shadow-lift">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-destructive/12 text-destructive">
          <AlertCircle size={22} />
        </span>
        <h1 className="mt-4 font-display text-lg font-bold tracking-[-0.02em]">Checkout unavailable</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {error || 'We could not open this checkout. Start a new payment session to try again.'}
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <Button onClick={handleRestart} loading={restarting} fullWidth>
            Try again
          </Button>
          <Button variant="ghost" onClick={goBack} fullWidth>
            Go back
          </Button>
        </div>
      </section>,
    );
  }

  if (phase === 'paid' && session) {
    const continueTo = returnUrl || '/';
    return (
      <div className="flex min-h-full w-full flex-1 items-center justify-center bg-background px-4 py-10 text-foreground">
        <Helmet>
          <title>Payment complete — Kith</title>
        </Helmet>
        <section className="w-full max-w-[460px] rounded-panel border border-border bg-surface p-6 text-center shadow-lift">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-success/15 text-success">
            <CheckCircle2 size={24} />
          </span>
          <h1 className="mt-4 font-display text-xl font-bold tracking-[-0.02em]">Payment complete</h1>
          <p className="mt-2 text-sm font-semibold">{session.title}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatPrice(session.amountMinor ?? 0, session.currency)} paid
          </p>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Your receipt is on its way. Taking you back to Kith…
          </p>
          <Button className="mt-5" fullWidth onClick={() => navigate(continueTo, { replace: true })}>
            Continue
          </Button>
        </section>
      </div>
    );
  }

  if (phase === 'expired') {
    return shell(
      <section className="rounded-panel border border-border bg-surface p-6 text-center shadow-lift">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-warning/12 text-warning">
          <Clock3 size={22} />
        </span>
        <h1 className="mt-4 font-display text-lg font-bold tracking-[-0.02em]">Payment session expired</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          No money was taken. Start a fresh payment session for this order to pay.
        </p>
        {error && (
          <p
            role="alert"
            className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}
        <Button className="mt-5" onClick={handleRestart} loading={restarting} fullWidth>
          Pay again
        </Button>
      </section>,
    );
  }

  if (phase === 'failed') {
    return shell(
      <section className="rounded-panel border border-border bg-surface p-6 text-center shadow-lift">
        <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-destructive/12 text-destructive">
          <XCircle size={22} />
        </span>
        <h1 className="mt-4 font-display text-lg font-bold tracking-[-0.02em]">Payment didn’t go through</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Your bank or payment provider declined this payment. No charge was completed. Go back and
          try again.
        </p>
        <Button className="mt-5" variant="outline" onClick={goBack} fullWidth>
          Go back
        </Button>
      </section>,
    );
  }

  if (!session) return null;

  const confirming = phase === 'confirming';
  const payDisabled =
    confirming ||
    submitting ||
    widgetLoading ||
    !!widgetError ||
    !elementReady ||
    !elementAvailable;
  const payLabel = needsAction
    ? 'Continue'
    : `Pay ${formatPrice(session.amountMinor ?? 0, session.currency)}`;

  return shell(
    <>
      <Helmet>
        <title>{`Checkout · ${session.title} — Kith`}</title>
      </Helmet>
      <section className="rounded-panel border border-border bg-surface p-5 shadow-lift sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <span className="font-display text-sm font-extrabold tracking-[-0.03em]">Kith</span>
          <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            <Lock size={11} /> Secure checkout
          </span>
        </div>

        <div className="mt-5 border-b border-border pb-4">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            {kindLabel(session.kind)}
          </p>
          <h1 className="mt-1.5 font-display text-xl font-bold leading-tight tracking-[-0.03em]">
            {session.title}
          </h1>
          <div className="mt-3 flex items-baseline justify-between gap-3">
            <span className="text-xs text-muted-foreground">Total due</span>
            <span className="font-display text-2xl font-extrabold tabular-nums tracking-[-0.03em]">
              {formatPrice(session.amountMinor ?? 0, session.currency)}
            </span>
          </div>
        </div>

        <div className="relative mt-5 min-h-[160px]">
          <div ref={containerRef} id="payment-element" className="min-h-[160px]" />
          {widgetLoading && (
            <div className="absolute inset-0 grid place-items-center rounded-card bg-surface/80">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={14} className="animate-spin" /> Loading payment options…
              </span>
            </div>
          )}
        </div>

        {widgetError && (
          <div
            role="alert"
            className="mt-4 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <p>{widgetError}</p>
            <button
              type="button"
              onClick={remountWidget}
              className="mt-1.5 font-bold underline underline-offset-2"
            >
              Try loading payment fields again
            </button>
          </div>
        )}

        {confirming ? (
          <div className="mt-4 flex items-start gap-2 rounded-control border border-border bg-muted/50 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" />
            <span>
              Confirming your payment with your bank. If your bank transfer or wallet needs an
              action, complete it above. Already approved it? Wait here so you don’t pay twice.
            </span>
          </div>
        ) : needsAction ? (
          <p className="mt-4 rounded-control border border-primary/30 bg-primary/10 px-3 py-2.5 text-xs leading-relaxed text-foreground">
            Your bank needs one more step. Complete the verification above, then press Continue.
          </p>
        ) : null}

        {paymentError && (
          <p
            role="alert"
            className="mt-4 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
          >
            {paymentError}
          </p>
        )}

        <Button
          className="mt-5"
          fullWidth
          size="lg"
          onClick={pay}
          disabled={payDisabled}
          loading={submitting || confirming}
        >
          {confirming ? 'Confirming payment…' : payLabel}
        </Button>

        <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[10px] leading-relaxed text-faint">
          <ShieldCheck size={12} className="shrink-0" />
          Payment details are encrypted and processed securely by Bachs.
        </p>
      </section>
    </>,
  );
}
