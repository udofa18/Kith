import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  AlertCircle,
  ArrowUpRight,
  Banknote,
  Clock,
  Landmark,
  Loader2,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { auth } from '../../firebase';
import { LoadingBot } from '../../components/loading/LoadingBot';
import {
  formatPrice,
  getCreatorBalance,
  requestWithdrawal,
  toMinorUnits,
  type BalanceResponse,
} from '../../lib/payments';
import { nairaBalance } from '../../features/payouts/balance';
import { requireVerifiedEmail } from '../../features/auth/verification';
import PayoutSetupCard from '../../features/studio/PayoutSetupCard';
import { Button, Field, Input, Skeleton } from '../../components/ui';
import { cn } from '../../lib/cn';

const STATUS_STYLES: Record<string, string> = {
  paid: 'bg-success/12 text-success',
  pending: 'bg-warning/12 text-warning',
  failed: 'bg-destructive/12 text-destructive',
};

export default function StudioPayouts() {
  const uid = auth.currentUser?.uid ?? '';
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState('');
  const [withdrawing, setWithdrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const balanceQuery = useQuery({
    queryKey: ['creator-balance'],
    queryFn: getCreatorBalance,
    enabled: !!uid,
    retry: 1,
  });
  const balance = balanceQuery.data;
  const naira = nairaBalance(balance);
  const account = balance?.payoutAccount;
  const paused = !!balance?.payoutsComingSoon;
  const ready = !!account?.ready;
  const minimum = balance?.minWithdrawalCents ?? 100_000;

  useEffect(() => {
    if (!balance) return;
    setAmount(naira.availableCents > 0 ? String(naira.availableCents / 100) : '');
  }, [balance?.availableCents]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountCents = (() => {
    if (!amount.trim()) return 0;
    try {
      return toMinorUnits(amount.trim(), 'NGN');
    } catch {
      return -1;
    }
  })();

  const canWithdraw =
    ready &&
    !paused &&
    amountCents >= minimum &&
    amountCents <= naira.availableCents &&
    !withdrawing;

  const withdraw = async () => {
    if (!canWithdraw) return;
    if (!requireVerifiedEmail('request a payout')) return;
    setWithdrawing(true);
    setError(null);
    try {
      const result = await requestWithdrawal(amountCents, 'NGN');
      toast.success(result.message ?? 'Withdrawal started');
      setAmount('');
      queryClient.invalidateQueries({ queryKey: ['creator-balance'] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start the withdrawal');
    } finally {
      setWithdrawing(false);
    }
  };

  const updateAccount = (saved: NonNullable<BalanceResponse['payoutAccount']>) => {
    queryClient.setQueryData<BalanceResponse | undefined>(['creator-balance'], old =>
      old ? { ...old, payoutAccount: saved } : old,
    );
    balanceQuery.refetch();
  };

  if (balanceQuery.isLoading) {
    return (
      <div className="space-y-5" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your payouts">
        <div className="flex justify-center pb-2">
          <LoadingBot segment="studio" size={48} decorative />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-28 rounded-card" />)}
        </div>
        <Skeleton className="h-64 rounded-panel" />
        <Skeleton className="h-48 rounded-panel" />
      </div>
    );
  }

  if (balanceQuery.error) {
    return (
      <div className="rounded-panel border border-destructive/30 bg-destructive/5 p-6">
        <p className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <span>{(balanceQuery.error as Error).message || 'Could not load your balance.'}</span>
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => balanceQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-panel border border-border bg-surface p-4 shadow-soft sm:p-5">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Available</p>
          <p className="mt-2 font-display text-2xl font-extrabold tabular-nums">{formatPrice(naira.availableCents, 'NGN')}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">Ready to withdraw to your bank</p>
        </div>
        <div className="rounded-panel border border-border bg-surface p-4 shadow-soft sm:p-5">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Clearing</p>
          <p className="mt-2 font-display text-2xl font-extrabold tabular-nums">{formatPrice(naira.pendingCents, 'NGN')}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {balance?.holdDays ? `Clears ${balance.holdDays} days after each sale` : 'Clearing soon'}
          </p>
        </div>
        <div className="rounded-panel border border-border bg-surface p-4 shadow-soft sm:p-5">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Lifetime earned</p>
          <p className="mt-2 font-display text-2xl font-extrabold tabular-nums">{formatPrice(naira.lifetimeCents, 'NGN')}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">Creator share after fees</p>
        </div>
      </div>

      {paused && (
        <div className="flex items-start gap-3 rounded-panel border border-warning/40 bg-warning/10 p-4">
          <Clock size={18} className="mt-0.5 shrink-0 text-warning" />
          <div>
            <p className="text-sm font-bold">Withdrawals are paused</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Your balance is safe and keeps growing. Bank setup and history stay available; withdrawals
              will start as soon as payouts reopen.
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <PayoutSetupCard account={account} onSaved={updateAccount} />

        <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary/12 text-primary">
              <Banknote size={17} />
            </span>
            <div>
              <h3 className="font-display text-sm font-bold tracking-[-0.02em]">Withdraw earnings</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Money arrives in your bank after Paystack approves the transfer.
              </p>
            </div>
          </div>

          <div className="mt-4">
            <Field
              label="Amount (₦)"
              htmlFor="withdraw-amount"
              hint={`Minimum ${formatPrice(minimum, 'NGN')} · available ${formatPrice(naira.availableCents, 'NGN')}`}
            >
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted-foreground">₦</span>
                <Input
                  id="withdraw-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={event => setAmount(event.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0"
                  className="pl-7"
                  disabled={paused || !ready || withdrawing}
                />
              </div>
            </Field>
            <div className="mt-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setAmount(String(naira.availableCents / 100))}
                disabled={naira.availableCents <= 0}
                className="text-[11px] font-bold text-primary hover:underline disabled:opacity-50"
              >
                Use full balance
              </button>
              <span className="text-[10px] text-faint">NGN · Paystack</span>
            </div>
          </div>

          {error && (
            <p role="alert" className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}

          <Button
            className="mt-4"
            onClick={withdraw}
            loading={withdrawing}
            disabled={!canWithdraw}
            fullWidth
            leftIcon={<Landmark size={15} />}
          >
            {paused ? 'Withdrawals paused' : ready ? 'Withdraw to bank' : 'Add bank details first'}
          </Button>

          <p className="mt-3 flex items-start gap-1.5 text-[10px] leading-relaxed text-faint">
            <ShieldCheck size={12} className="mt-0.5 shrink-0" />
            Each sale is held for {balance?.holdDays ?? 7} days so refunds can be covered. Transfers are
            usually instant but can take a few minutes.
          </p>
        </section>
      </div>

      <section className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Withdrawal history</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Every transfer requested from your balance.</p>
          </div>
          <Link to="/studio/orders" className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline">
            Sales <ArrowUpRight size={13} />
          </Link>
        </div>
        {(balance?.payouts.length ?? 0) === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-muted-foreground sm:px-5">
            No withdrawals yet. Your first one will appear here.
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {balance!.payouts.map(payout => (
              <li key={payout.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-control bg-muted text-muted-foreground">
                  <Wallet size={14} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-semibold">{formatPrice(payout.amount_cents, payout.currency)}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {new Date(payout.created_at).toLocaleString()}
                    {payout.failure_reason ? ` · ${payout.failure_reason}` : ''}
                  </p>
                </div>
                <span className={cn('rounded-pill px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em]', STATUS_STYLES[payout.status] ?? 'bg-muted text-muted-foreground')}>
                  {payout.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(balance?.earnings.length ?? 0) > 0 && (
        <section className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
          <div className="border-b border-border px-4 py-3.5 sm:px-5">
            <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Recent sales</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Credited to your balance after platform fees.</p>
          </div>
          <ul className="divide-y divide-border">
            {balance!.earnings.slice(0, 10).map(earning => {
              const cleared = new Date(earning.available_at) <= new Date();
              return (
                <li key={earning.id} className="flex flex-wrap items-start gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold">{earning.description ?? 'Sale'}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {earning.buyerName ? `${earning.buyerName} · ` : ''}
                      {new Date(earning.paidAt ?? earning.created_at).toLocaleDateString()}
                      {earning.providerTransactionId ? ` · Paystack ${earning.providerTransactionId}` : ''}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[13px] font-bold tabular-nums">{formatPrice(earning.amount_cents, earning.currency)}</p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">{cleared ? 'Available' : 'Clearing'}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!ready && (
        <p className="flex items-center gap-2 rounded-control border border-border bg-surface px-4 py-3 text-[11px] text-muted-foreground">
          <Loader2 size={13} className={cn('shrink-0', balanceQuery.isFetching && 'animate-spin')} />
          Payouts need a verified Nigerian bank account. You can keep selling while you set it up.
        </p>
      )}
    </div>
  );
}
