import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getCheckoutSession,
  restartCheckoutSession,
  type EmbeddedCheckoutSession,
} from '../../lib/payments';
import { BACHS_FONTS, bachsAppearance } from './bachsAppearance';
import {
  loadBachsElements,
  type BachsElements,
  type BachsInstance,
  type BachsPaymentElement,
} from './bachsElements';

export type BachsCheckoutPhase =
  | 'loading'
  | 'ready'
  | 'confirming'
  | 'paid'
  | 'expired'
  | 'failed'
  | 'error';

function isPaidStatus(status: string | null | undefined): boolean {
  return status === 'paid' || status === 'refunded' || status === 'partially_refunded';
}

function isExpired(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return false;
  const at = Date.parse(expiresAt);
  return Number.isFinite(at) && at <= Date.now();
}

export interface UseBachsCheckoutOptions {
  orderId: string;
  token?: string | null;
  /** `checkout_id` from a redirect return URL, if present. */
  returnCheckoutId?: string | null;
  /** `redirect_status` from a redirect return URL. Display hint only — never trusted as paid. */
  redirectStatus?: string | null;
}

/**
 * Owns the embedded Bachs Payment Element lifecycle for one order:
 * 1. load the server-owned checkout session (client secret never comes from the URL),
 * 2. load `/v1/bachs.js` (plain script, no `type="module"`) and mount the Payment Element,
 * 3. confirm and poll Kith's server order status until fulfilment (never fulfil from the browser).
 */
export function useBachsCheckout({
  orderId,
  token,
  returnCheckoutId,
  redirectStatus,
}: UseBachsCheckoutOptions) {
  const [session, setSession] = useState<EmbeddedCheckoutSession | null>(null);
  const [phase, setPhase] = useState<BachsCheckoutPhase>('loading');
  const [error, setError] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [widgetError, setWidgetError] = useState<string | null>(null);
  const [widgetLoading, setWidgetLoading] = useState(false);
  const [elementReady, setElementReady] = useState(false);
  const [elementAvailable, setElementAvailable] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [needsAction, setNeedsAction] = useState(false);
  const [polling, setPolling] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [widgetAttempt, setWidgetAttempt] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const bachsRef = useRef<BachsInstance | null>(null);
  const elementsRef = useRef<BachsElements | null>(null);
  const paymentRef = useRef<BachsPaymentElement | null>(null);
  const submittingRef = useRef(false);

  // 1. Load the order + embedded session from Kith's server.
  useEffect(() => {
    if (!orderId) {
      setError('Missing order');
      setPhase('error');
      return;
    }
    let cancelled = false;
    setSession(null);
    setPhase('loading');
    setError(null);
    setPaymentError(null);
    setWidgetError(null);
    setNeedsAction(false);
    setPolling(false);
    setRestarting(false);
    setWidgetAttempt(0);

    getCheckoutSession({
      orderId,
      checkoutId: returnCheckoutId || undefined,
      token: token || undefined,
    })
      .then(next => {
        if (cancelled) return;
        setSession(next);
        if (isPaidStatus(next.status)) {
          setPhase('paid');
          return;
        }
        if (next.status === 'failed') {
          setPhase('failed');
          return;
        }
        if (next.provider !== 'bachs') {
          setError('This order does not use Kith embedded checkout.');
          setPhase('error');
          return;
        }
        if (!next.clientSecret || !next.checkoutId || !next.checkoutOrigin) {
          setPhase('error');
          setError('This checkout session is not available. Try starting payment again.');
          return;
        }
        if (next.sessionStatus === 'expired' || isExpired(next.expiresAt)) {
          setPhase('expired');
          return;
        }
        setPhase('ready');
        // OPay / 3DS returns with redirect_status. It is only a hint: if it says succeeded we
        // start checking with the server, which still waits for Bachs/webhooks to confirm.
        if (redirectStatus === 'succeeded') {
          setPhase('confirming');
          setPolling(true);
        }
      })
      .catch(e => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : 'Could not load checkout.');
        setPhase('error');
      });

    return () => {
      cancelled = true;
    };
  }, [orderId, token, returnCheckoutId, redirectStatus]);

  // 2. Mount the drop-in Payment Element for the current session.
  const mountable =
    !!session?.clientSecret &&
    !!session.checkoutId &&
    !!session.checkoutOrigin &&
    phase !== 'paid' &&
    phase !== 'expired' &&
    phase !== 'failed' &&
    phase !== 'error' &&
    phase !== 'loading';
  const mountKey = mountable ? `${session?.checkoutId}:${session?.clientSecret}:${widgetAttempt}` : null;

  useEffect(() => {
    if (!mountKey || !session?.clientSecret || !session.checkoutOrigin) return;
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    setWidgetLoading(true);
    setWidgetError(null);
    setElementReady(false);
    setElementAvailable(true);

    loadBachsElements(session.checkoutOrigin)
      .then(async bachs => {
        if (cancelled) return;
        const elements = bachs.elements({
          clientSecret: session.clientSecret as string,
          appearance: bachsAppearance(),
          fonts: BACHS_FONTS,
        });
        const payment = elements.create('payment', {
          layout: 'tabs',
          branding: 'auto',
        });
        payment.on('ready', (info: any) => {
          if (cancelled) return;
          setElementReady(true);
          setElementAvailable(info?.available !== false);
        });
        await payment.mount(container);
        if (cancelled) {
          try {
            payment.destroy();
          } catch {
            /* ignore */
          }
          return;
        }
        bachsRef.current = bachs;
        elementsRef.current = elements;
        paymentRef.current = payment;
        setWidgetLoading(false);
      })
      .catch(e => {
        if (cancelled) return;
        setWidgetError(e instanceof Error ? e.message : 'Could not load secure payment fields.');
        setWidgetLoading(false);
      });

    return () => {
      cancelled = true;
      try {
        paymentRef.current?.destroy();
      } catch {
        /* ignore */
      }
      paymentRef.current = null;
      elementsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountKey]);

  // 3. Poll Kith's server while a payment is being confirmed. The server reconciles with Bachs
  //    and only reports paid after the order is actually fulfilled.
  useEffect(() => {
    if (!polling || !session) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const next = await getCheckoutSession({
          orderId: session.orderId,
          checkoutId: session.checkoutId || undefined,
          token: token || undefined,
        });
        if (cancelled) return;
        if (isPaidStatus(next.status)) {
          setSession(prev => (prev ? { ...prev, status: next.status, paidAt: next.paidAt } : next));
          setPolling(false);
          setPhase('paid');
          return;
        }
        if (next.status === 'failed') {
          setPolling(false);
          setPhase('failed');
          return;
        }
      } catch {
        // Transient network error: keep trying while the buyer is still on the page.
      }
      const delay = attempts < 20 ? 2000 : 5000;
      timer = window.setTimeout(tick, delay);
    };
    timer = window.setTimeout(tick, 1500);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, session?.orderId, session?.checkoutId, token]);

  // 4. Submit the Payment Element.
  const pay = useCallback(async () => {
    const bachs = bachsRef.current;
    const elements = elementsRef.current;
    if (!bachs || !elements || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setPaymentError(null);
    try {
      const result = await bachs.confirmPayment({ elements });
      if (result?.error) {
        setPaymentError(result.error.message || 'Your payment could not be completed. Please try again.');
        return;
      }
      const status = String(result?.paymentIntent?.status ?? result?.status ?? '').toLowerCase();
      if (status === 'requires_action') {
        setNeedsAction(true);
        setPhase('ready');
        setPolling(true);
        return;
      }
      if (status === 'requires_payment_method') {
        setNeedsAction(false);
        setPhase('ready');
        return;
      }
      setNeedsAction(false);
      setPhase('confirming');
      setPolling(true);
    } catch (e) {
      setPaymentError(e instanceof Error ? e.message : 'Your payment could not be completed. Please try again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, []);

  // 5. Create a fresh attempt for the same order after its session expired.
  const restart = useCallback(async (): Promise<boolean> => {
    if (restarting) return false;
    setRestarting(true);
    setError(null);
    setPaymentError(null);
    try {
      const next = await restartCheckoutSession({ orderId, token: token || undefined });
      setSession(next);
      setNeedsAction(false);
      setPolling(false);
      setElementReady(false);
      if (isPaidStatus(next.status)) {
        setPhase('paid');
        return true;
      }
      if (next.status === 'failed') {
        setPhase('failed');
        return true;
      }
      if (next.sessionStatus === 'expired' || isExpired(next.expiresAt)) {
        setPhase('expired');
        return true;
      }
      setPhase('ready');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start a new payment session.');
      return false;
    } finally {
      setRestarting(false);
    }
  }, [orderId, token, restarting]);

  const remountWidget = useCallback(() => {
    setWidgetAttempt(n => n + 1);
  }, []);

  return {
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
  };
}
