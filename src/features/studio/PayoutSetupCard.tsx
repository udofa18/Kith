import { useEffect, useId, useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Building2, CheckCircle2, Landmark, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { Button, Field, Input, Select } from '../../components/ui';
import {
  listBanks,
  savePayoutAccount,
  type BalanceResponse,
  type Bank,
  type PayoutAccount,
} from '../../lib/payments';
import { cn } from '../../lib/cn';

type Account = NonNullable<BalanceResponse['payoutAccount']>;

function sameAccount(a: Account | null | undefined, b: PayoutAccount): boolean {
  return !!a && a.accountLast4 === b.accountLast4 && a.bankCode === b.bankCode && a.accountName === b.accountName;
}

/**
 * Inline bank setup for creator payouts. Reused on the overview and the payouts page so a creator
 * can finish setup wherever they notice it is missing.
 */
export default function PayoutSetupCard({
  account,
  onSaved,
  compact = false,
  className,
}: {
  account: Account | null | undefined;
  onSaved: (account: Account) => void;
  compact?: boolean;
  className?: string;
}) {
  const id = useId();
  const [banks, setBanks] = useState<Bank[]>([]);
  const [banksLoading, setBanksLoading] = useState(false);
  const [bankCode, setBankCode] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(!account);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing || banks.length > 0) return;
    setBanksLoading(true);
    listBanks()
      .then(rows => {
        const seen = new Set<string>();
        const sorted = rows
          .filter(bank => bank.code && bank.name)
          .filter(bank => {
            if (seen.has(bank.code)) return false;
            seen.add(bank.code);
            return true;
          })
          .sort((a, b) => a.name.localeCompare(b.name));
        setBanks(sorted);
      })
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load banks'))
      .finally(() => setBanksLoading(false));
  }, [editing, banks.length]);

  const selectedBank = useMemo(
    () => banks.find(bank => bank.code === bankCode) ?? null,
    [banks, bankCode],
  );

  const submit = async () => {
    setError(null);
    if (!bankCode) return setError('Choose your bank');
    if (!/^\d{10}$/.test(accountNumber)) return setError('Enter the 10-digit account number');
    setSaving(true);
    try {
      const saved = await savePayoutAccount(bankCode, accountNumber);
      toast.success(saved.accountName ? `Payouts set to ${saved.accountName}` : 'Payout account saved');
      onSaved({
        provider: saved.provider ?? 'paystack',
        bankCode: saved.bankCode,
        accountName: saved.accountName,
        accountLast4: saved.accountLast4,
        payoutsEnabled: saved.payoutsEnabled ?? true,
        ready: saved.ready ?? true,
      });
      setAccountNumber('');
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your bank account');
    } finally {
      setSaving(false);
    }
  };

  const ready = !!account?.ready;

  if (ready && !editing) {
    return (
      <section
        className={cn(
          'rounded-panel border border-border bg-surface p-5 shadow-soft',
          compact && 'p-4',
          className,
        )}
      >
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
              <Landmark size={14} className="text-muted-foreground" />
              {account?.accountName ?? 'Bank account'}
            </p>
            <p className="mt-0.5 font-mono text-xs text-muted-foreground">
              {account?.bankCode ? `Bank ${account.bankCode} · ` : ''}•••• {account?.accountLast4 ?? '••••'}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditing(true)} leftIcon={<Building2 size={14} />}>
                Change account
              </Button>
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <ShieldCheck size={12} /> Bank details are verified by Paystack
              </span>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={cn('rounded-panel border border-border bg-surface p-5 shadow-soft', compact && 'p-4', className)}>
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary/12 text-primary">
          <Landmark size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-sm font-bold tracking-[-0.02em]">
            {ready ? 'Update payout account' : 'Set up payouts'}
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {ready
              ? 'Your next withdrawal goes to the new account.'
              : 'Add the Nigerian bank account where you want your naira earnings paid.'}
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Bank" htmlFor={`${id}-bank`}>
          <Select
            id={`${id}-bank`}
            value={bankCode}
            onChange={event => setBankCode(event.target.value)}
            disabled={banksLoading || saving}
          >
            <option value="">{banksLoading ? 'Loading banks…' : 'Choose your bank'}</option>
            {banks.map(bank => (
              <option key={bank.code} value={bank.code}>
                {bank.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Account number"
          htmlFor={`${id}-account`}
          hint={selectedBank ? `10 digits · ${selectedBank.name}` : 'Use the 10-digit NUBAN number'}
        >
          <Input
            id={`${id}-account`}
            inputMode="numeric"
            autoComplete="off"
            placeholder="0123456789"
            maxLength={10}
            value={accountNumber}
            onChange={event => setAccountNumber(event.target.value.replace(/\D/g, '').slice(0, 10))}
            disabled={saving}
          />
        </Field>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={submit} loading={saving} leftIcon={saving ? undefined : <Lock size={14} />}>
          {ready ? 'Save new account' : 'Verify and save'}
        </Button>
        {ready && (
          <Button variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
            Cancel
          </Button>
        )}
        {banksLoading && (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Loader2 size={12} className="animate-spin" /> Fetching bank list
          </span>
        )}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-faint">
        We only store the account name and last four digits. Paystack verifies the account name before
        the first payout.
      </p>
    </section>
  );
}

/** Kept for callers that just need to know whether a saved account matches the form state. */
export { sameAccount };
