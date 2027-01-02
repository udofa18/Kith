import { useState } from 'react';
import { AlertCircle, Check, Loader2, Sparkles } from 'lucide-react';
import Dialog from '../../../components/ui/Dialog';
import { PREMIUM_STYLES, premiumNameClass } from '../../../components/PremiumName';
import { useCurrentUser } from '../../../contexts/CurrentUserContext';
import {
  checkoutUrlFor,
  formatPrice,
  getMyPremium,
  startPremiumCheckout,
  type CheckoutCurrency,
  type MyPremiumResponse,
  type PremiumInterval,
  type PremiumPlanOption,
} from '../../../lib/payments';

const FEATURES = [
  {
    title: 'A name that stands out',
    body: 'Pick Aurora, Gold or Ink and keep a small premium mark beside your verified badge.',
  },
  {
    title: 'Premium profile',
    body: 'A tinted cover, a soft animated avatar ring and a Premium pill next to Creator or Brand.',
  },
  {
    title: 'Room to say more',
    body: 'Write posts up to 2,000 characters — ideal for stories, lessons and longer updates.',
  },
];

/**
 * Feed nudge for signed-in members without Premium. The card stays compact; the dialog owns the
 * feature list and the same server-priced plan options used by the billing page.
 */
export default function PremiumUpsellCard() {
  const user = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [premium, setPremium] = useState<MyPremiumResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [currency, setCurrency] = useState<CheckoutCurrency>('NGN');
  const [interval, setInterval] = useState<PremiumInterval>('month');

  if (!user?.uid || user?.isPremium === true) return null;

  const plans = premium?.plans ?? [];
  const selectedPlan =
    plans.find(plan => plan.currency === currency && plan.interval === interval) ??
    plans[0] ??
    null;
  const sampleName = user.displayName || 'Your name';

  const loadPlans = async () => {
    setLoading(true);
    setError(null);
    try {
      setPremium(await getMyPremium());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load Premium plans');
    } finally {
      setLoading(false);
    }
  };

  const openDialog = () => {
    setOpen(true);
    if (!premium && !loading) void loadPlans();
  };

  const subscribe = async (plan: PremiumPlanOption) => {
    setBusy(true);
    setError(null);
    try {
      const result = await startPremiumCheckout(plan.id);
      const destination = checkoutUrlFor(result);
      if (destination) {
        window.location.href = destination;
        return;
      }
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the Premium checkout');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="mx-4 my-4 overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/10 via-fuchsia-500/10 to-sky-400/10">
        <div className="flex flex-wrap items-center gap-4 p-5">
          <span className="premium-mark premium-mark--aurora" style={{ width: 42, height: 42 }} aria-hidden>
            <Sparkles size={22} strokeWidth={2.6} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-bold">Get Kith Premium</p>
            <p className="mt-0.5 text-sm text-black/60 dark:text-white/60">
              A premium name, profile ring and longer posts. Monthly or yearly, in naira or dollars.
            </p>
          </div>
          <button
            type="button"
            onClick={openDialog}
            className="inline-flex shrink-0 items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary/90"
          >
            <Sparkles size={15} /> Get Premium
          </button>
        </div>
      </section>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Kith Premium"
        description="Stand out across profiles, posts, comments and search."
        size="md"
      >
        <div className="space-y-5">
          <div className="rounded-2xl border border-primary/20 bg-gradient-to-br from-primary/10 via-fuchsia-500/10 to-sky-400/10 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
              Your name, premium
            </p>
            <div className="mt-2 flex items-center gap-2">
              <span className={premiumNameClass('aurora', 'text-xl font-bold')}>{sampleName}</span>
              <span className="premium-mark premium-mark--aurora" style={{ width: 16, height: 16 }} aria-hidden>
                <Sparkles size={10} strokeWidth={2.6} />
              </span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {PREMIUM_STYLES.map(option => (
                <div
                  key={option.id}
                  className="rounded-xl border border-border bg-surface/70 p-2.5"
                >
                  <span className={premiumNameClass(option.id, 'block truncate text-sm font-bold')}>
                    {sampleName}
                  </span>
                  <span className="mt-1 block text-[11px] text-muted-foreground">
                    {option.label} · {option.blurb}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <ul className="space-y-3">
            {FEATURES.map(feature => (
              <li key={feature.title} className="flex gap-3">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Check size={13} strokeWidth={3} />
                </span>
                <div>
                  <p className="text-sm font-semibold">{feature.title}</p>
                  <p className="text-sm text-muted-foreground">{feature.body}</p>
                </div>
              </li>
            ))}
          </ul>

          {error && (
            <p role="alert" className="flex items-start gap-2 rounded-control border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
              <AlertCircle size={16} className="mt-0.5 shrink-0" /> {error}
            </p>
          )}

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground" role="status" aria-live="polite">
              <Loader2 size={16} className="animate-spin" /> Loading plans…
            </div>
          ) : !premium ? (
            <button
              type="button"
              onClick={loadPlans}
              className="w-full rounded-full border border-border px-5 py-2.5 text-sm font-semibold hover:bg-muted"
            >
              Try loading plans again
            </button>
          ) : premium.entitlement.isPremium ? (
            <p className="rounded-xl bg-green-500/10 px-3 py-2.5 text-sm font-medium text-green-700 dark:text-green-400">
              Kith Premium is active on your account.
            </p>
          ) : (
            <div className="rounded-xl border border-border bg-muted p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-semibold">Choose a plan</p>
                <div className="flex gap-1 rounded-full border border-border bg-surface p-1">
                  {(['NGN', 'USD'] as const).map(code => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setCurrency(code)}
                      aria-pressed={currency === code}
                      className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        currency === code
                          ? 'bg-primary text-white'
                          : 'text-muted-foreground hover:bg-foreground/5'
                      }`}
                    >
                      {code}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                {(['month', 'year'] as const).map(kind => {
                  const option = plans.find(plan => plan.currency === currency && plan.interval === kind);
                  if (!option) return null;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setInterval(kind)}
                      aria-pressed={interval === kind}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        interval === kind
                          ? 'border-primary bg-surface'
                          : 'border-border bg-surface/60 hover:bg-surface'
                      }`}
                    >
                      <span className="block text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">
                        {kind === 'month' ? 'Monthly' : 'Yearly'}
                      </span>
                      <span className="mt-0.5 block text-base font-bold">
                        {formatPrice(option.amountMinor, option.currency)}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {kind === 'month' ? 'per month' : 'per year · 2 months free'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => selectedPlan && subscribe(selectedPlan)}
                disabled={busy || !selectedPlan}
                className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {busy && <Loader2 size={15} className="animate-spin" />}
                {selectedPlan
                  ? `Subscribe · ${formatPrice(selectedPlan.amountMinor, selectedPlan.currency)} / ${
                      selectedPlan.interval === 'year' ? 'year' : 'month'
                    }`
                  : 'Subscribe'}
              </button>
              <p className="mt-2 text-center text-[11px] text-muted-foreground">
                Secure recurring billing through Paystack. Cancel anytime from Billing &amp; receipts.
              </p>
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
