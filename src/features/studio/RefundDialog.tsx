import { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-hot-toast';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Textarea } from '../../components/ui';
import {
  formatPrice,
  requestRefund,
  toMinorUnits,
  type RefundReason,
} from '../../lib/payments';
import { refundCreatorShare, type StudioOrder, type StudioOrderItem } from '../../lib/studio';
import { REFUND_REASON_LABELS } from './pills';

const REASONS: RefundReason[] = [
  'not_as_described',
  'not_received',
  'damaged',
  'duplicate',
  'changed_mind',
  'other',
];

export default function RefundDialog({
  order,
  item,
  onClose,
  onRefunded,
}: {
  order: StudioOrder | null;
  /** Omit to refund everything this creator still owns on the order. */
  item: StudioOrderItem | null;
  onClose: () => void;
  onRefunded: () => void;
}) {
  const fullOrder = !!order && !item;
  const remainingByItem = useMemo(() => {
    if (!order) return [];
    const items = item ? [item] : order.items;
    return items
      .map(row => ({
        item: row,
        remaining: Math.max(0, row.unitPriceCents - row.refundedCents),
        creatorRemaining: Math.max(0, row.creatorAmountCents - row.refundedCreatorCents),
      }))
      .filter(row => row.remaining > 0);
  }, [order, item]);

  const totalRemaining = remainingByItem.reduce((sum, row) => sum + row.remaining, 0);
  const maxCreatorDebit = remainingByItem.reduce((sum, row) => sum + row.creatorRemaining, 0);

  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<RefundReason>('not_as_described');
  const [note, setNote] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!order) return;
    setAmount(item ? '' : String(totalRemaining / 100));
    setReason('not_as_described');
    setNote('');
    setConfirmation('');
    setError(null);
  }, [order, item, totalRemaining]);

  const amountCents = useMemo(() => {
    if (!fullOrder && item) {
      const text = amount.trim();
      if (!text) return remainingByItem[0]?.remaining ?? 0;
      try {
        return toMinorUnits(text, 'NGN');
      } catch {
        return -1;
      }
    }
    return totalRemaining;
  }, [amount, fullOrder, item, remainingByItem, totalRemaining]);

  const preview = useMemo(() => {
    if (!item || amountCents <= 0) return maxCreatorDebit;
    const row = remainingByItem[0];
    if (!row) return 0;
    return refundCreatorShare(row.creatorRemaining, row.item.unitPriceCents, amountCents, row.remaining);
  }, [amountCents, item, maxCreatorDebit, remainingByItem]);

  const needsConfirmation = fullOrder || (!item && totalRemaining > 0);
  const canSubmit =
    !!order &&
    remainingByItem.length > 0 &&
    amountCents > 0 &&
    amountCents <= totalRemaining &&
    (!needsConfirmation || confirmation.trim().toUpperCase() === 'REFUND') &&
    !submitting;

  const submit = async () => {
    if (!order || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await requestRefund({
        orderId: order.id,
        orderItemId: item?.id,
        amountCents: item && amountCents < (remainingByItem[0]?.remaining ?? 0) ? amountCents : undefined,
        reason,
        note: note.trim() || undefined,
      });
      toast.success(
        result.refundedCents > 0
          ? `${formatPrice(result.refundedCents, order.currency)} refunded`
          : 'Refund sent',
      );
      onRefunded();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the refund');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={!!order}
      onClose={() => (submitting ? undefined : onClose())}
      title={fullOrder ? 'Refund this order' : 'Refund this item'}
      description={
        order
          ? `${fullOrder ? 'The buyer gets back the full remaining total for your items.' : item?.title} · Order ${order.id.slice(0, 8)}`
          : undefined
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={submit}
            disabled={!canSubmit}
            loading={submitting}
            leftIcon={<RotateCcw size={14} />}
          >
            {fullOrder ? 'Refund order' : 'Refund item'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {remainingByItem.length === 0 ? (
          <p className="rounded-control border border-border bg-muted/40 px-3 py-3 text-sm text-muted-foreground">
            Everything on this order has already been refunded.
          </p>
        ) : (
          <>
            <div className="rounded-control border border-border bg-muted/30 px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-muted-foreground">Buyer receives</span>
                <span className="font-display text-lg font-extrabold tabular-nums">
                  {formatPrice(amountCents > 0 ? amountCents : totalRemaining, order?.currency ?? 'NGN')}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
                <span>Debited from your balance (after platform fee)</span>
                <span className="font-semibold tabular-nums">
                  {formatPrice(preview, order?.currency ?? 'NGN')}
                </span>
              </div>
            </div>

            {item && (
              <Field
                label="Refund amount"
                htmlFor="refund-amount"
                hint="Leave blank to refund the full remaining amount. Partial refunds are supported."
              >
                <Input
                  id="refund-amount"
                  inputMode="decimal"
                  placeholder={String((remainingByItem[0]?.remaining ?? 0) / 100)}
                  value={amount}
                  onChange={event => setAmount(event.target.value.replace(/[^\d.]/g, ''))}
                  disabled={submitting}
                />
              </Field>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Reason" htmlFor="refund-reason">
                <Select
                  id="refund-reason"
                  value={reason}
                  onChange={event => setReason(event.target.value as RefundReason)}
                  disabled={submitting}
                >
                  {REASONS.map(value => (
                    <option key={value} value={value}>
                      {REFUND_REASON_LABELS[value]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Note for the buyer" htmlFor="refund-note" hint="Optional message included with the refund.">
                <Input
                  id="refund-note"
                  maxLength={200}
                  value={note}
                  onChange={event => setNote(event.target.value)}
                  placeholder="Optional"
                  disabled={submitting}
                />
              </Field>
            </div>

            <div className="flex items-start gap-2 rounded-control border border-warning/35 bg-warning/10 px-3 py-2.5 text-[11px] leading-relaxed text-warning">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span>
                Refunds are final. Your payment provider returns the money to the buyer. If your
                available balance cannot cover the creator share, wait for pending earnings to clear and
                try again.
              </span>
            </div>

            {needsConfirmation && (
              <Field
                label="Type REFUND to confirm"
                htmlFor="refund-confirm"
                hint="This refunds every remaining item on the order."
              >
                <Input
                  id="refund-confirm"
                  value={confirmation}
                  onChange={event => setConfirmation(event.target.value)}
                  placeholder="REFUND"
                  autoComplete="off"
                  disabled={submitting}
                />
              </Field>
            )}

            {!fullOrder && remainingByItem.length > 1 && (
              <p className="text-[11px] text-muted-foreground">
                This order has {remainingByItem.length} items from you. Use “Refund order” to cover all
                of them at once.
              </p>
            )}
          </>
        )}

        {error && (
          <p role="alert" className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
