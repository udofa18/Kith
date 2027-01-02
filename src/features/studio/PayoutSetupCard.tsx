import { useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Landmark,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '../../components/ui';
import {
  getConnectStatus,
  startConnectOnboarding,
  type BalanceResponse,
  type PayoutAccount,
} from '../../lib/payments';
import { cn } from '../../lib/cn';

type Account = NonNullable<BalanceResponse['payoutAccount']>;

function sameAccount(a: Account | null | undefined, b: PayoutAccount): boolean {
  return !!a && a.accountLast4 === b.accountLast4 && a.bankCode === b.bankCode && a.accountName === b.accountName;
}

function statusCopy(status: string | null | undefined): { pending: boolean; restricted: boolean } {
  const value = (status ?? '').toLowerCase();
  return {
    restricted: value === 'restricted' || value === 'rejected' || value === 'unsupported',
    pending: value === '' || value === 'pending' || value === 'unrequested',
  };
}

/**
 * Payout setup for creators. Bank details are collected and verified by Bachs' hosted onboarding
 * (`payout_destination` account link): Kith never asks for a raw account number here and only
 * stores the verified account name and last four digits. Reused on the studio overview and payouts
 * page so a creator can finish setup wherever they notice it is missing.
 */
export default function PayoutSetupCard({
  account,
  onSaved,
  compact = false,
  className,
}: {
  account: Account | null | undefined;
  onSaved?: (account: Account) => void;
  compact?: boolean;
  className?: string;
}) {
  const [starting, setStarting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBachs = account?.provider === 'bachs';
  const ready = !!account?.ready;
  const { pending, restricted } = statusCopy(account?.payoutsStatus);
  const reason = account?.payoutsStatusReason?.trim() || null;

  const openOnboarding = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      const url = await startConnectOnboarding('NG');
      window.location.assign(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open payout setup');
      setStarting(false);
    }
  };

  const checkStatus = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const status = await getConnectStatus();
      onSaved?.({
        provider: status.provider ?? (isBachs ? 'bachs' : 'paystack'),
        bankCode: account?.bankCode ?? null,
        bankName: account?.bankName ?? null,
        accountName: account?.accountName ?? null,
        accountLast4: account?.accountLast4 ?? null,
        payoutsEnabled: !!status.payoutsEnabled,
        payoutDestinationId: status.destinationId ?? account?.payoutDestinationId ?? null,
        payoutsStatus: status.payoutsStatus ?? null,
        ready: !!status.ready,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not refresh payout status');
    } finally {
      setRefreshing(false);
    }
  };

  const shell = (children: ReactNode) => (
    <section
      className={cn(
        'rounded-panel border border-border bg-surface p-5 shadow-soft',
        compact && 'p-4',
        className,
      )}
    >
      {children}
    </section>
  );

  // Verified and active: show the account on file and the verified-by-Bachs note.
  if (ready) {
    return shell(
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-success/15 text-success">
          <CheckCircle2 size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-display text-sm font-bold tracking-[-0.02em]">Payout account ready</h3>
            <span className="rounded-pill bg-success/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-success">
              Live
            </span>
          </div>
          <p className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold">
            <Landmark size={14} className="shrink-0 text-muted-foreground" />
            <span className="truncate">
              {account?.accountName || account?.bankName || 'Bank account'}
            </span>
          </p>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">
            {account?.bankName
              ? `${account.bankName} · `
              : account?.bankCode
                ? `Bank ${account.bankCode} · `
                : ''}
            •••• {account?.accountLast4 ?? '••••'}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={openOnboarding}
              loading={starting}
              leftIcon={starting ? undefined : <Landmark size={14} />}
            >
              {isBachs ? 'Change payout account' : 'Switch to Bachs payouts'}
            </Button>
            <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <ShieldCheck size={12} /> Bank details are verified by Bachs
            </span>
          </div>
          {error && (
            <p role="alert" className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>,
    );
  }

  // Bachs account created but capability not active yet (or restricted / needs attention).
  if (isBachs) {
    const needsAttention = restricted;
    const title = needsAttention ? 'Payout setup needs attention' : 'Finish payout setup';
    const body = needsAttention
      ? reason || 'Bachs could not verify your payout details. Update them to start receiving money.'
      : reason || 'Bachs is checking your bank details. This usually takes a few minutes.';
    return shell(
      <div>
        <div className="flex items-start gap-3">
          <span
            className={cn(
              'grid h-9 w-9 shrink-0 place-items-center rounded-control',
              needsAttention ? 'bg-warning/15 text-warning' : 'bg-primary/12 text-primary',
            )}
          >
            {needsAttention ? <AlertTriangle size={17} /> : <Clock size={17} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display text-sm font-bold tracking-[-0.02em]">{title}</h3>
              <span
                className={cn(
                  'rounded-pill px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em]',
                  needsAttention ? 'bg-warning/12 text-warning' : 'bg-primary/12 text-primary',
                )}
              >
                {needsAttention ? 'Action needed' : 'Pending'}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{body}</p>
            {account?.accountLast4 && (
              <p className="mt-1.5 font-mono text-xs text-muted-foreground">
                {account.accountName || 'Bank account'} · •••• {account.accountLast4}
              </p>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {needsAttention ? (
            <Button onClick={openOnboarding} loading={starting} leftIcon={starting ? undefined : <ExternalLink size={14} />}>
              Update bank details
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={openOnboarding}
              loading={starting}
              leftIcon={starting ? undefined : <ExternalLink size={14} />}
            >
              Resume payout setup
            </Button>
          )}
          <Button
            variant="ghost"
            onClick={checkStatus}
            loading={refreshing}
            leftIcon={refreshing ? undefined : <RefreshCw size={14} />}
          >
            Check status
          </Button>
        </div>
        <p className="mt-3 text-[11px] leading-relaxed text-faint">
          Bank details are collected and verified by Bachs. Kith only stores the account name and last
          four digits.
        </p>
      </div>,
    );
  }

  // No account yet (or a legacy non-Bachs row that has not finished setup).
  return shell(
    <div>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary/12 text-primary">
          <Landmark size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-sm font-bold tracking-[-0.02em]">Set up payouts</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Add the Nigerian bank account where you want your naira earnings paid. You’ll finish the
            secure Bachs setup in a new page and come straight back here.
          </p>
          {pending && account?.payoutsStatus && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Current status: {account.payoutsStatus.replace(/_/g, ' ')}
            </p>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={openOnboarding} loading={starting} leftIcon={starting ? undefined : <ExternalLink size={14} />}>
          {account ? 'Continue payout setup' : 'Set up payouts'}
        </Button>
      </div>
      <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-faint">
        <ShieldCheck size={12} className="mt-0.5 shrink-0" />
        Bank details are collected and verified by Bachs. Kith only stores the account name and last
        four digits.
      </p>
    </div>,
  );
}

/** Kept for callers that just need to know whether a saved account matches the form state. */
export { sameAccount };
