import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronDown,
  ExternalLink,
  ReceiptText,
  RotateCcw,
  Search,
  ShoppingBag,
  UserRound,
} from 'lucide-react';
import { auth } from '../../firebase';
import { formatPrice } from '../../lib/payments';
import { fetchStudioOrders, type StudioOrder, type StudioOrderItem, type StudioOrderStatus } from '../../lib/studio';
import { Button, EmptyState, Input, Skeleton } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { OrderStatusPill } from '../../features/studio/pills';
import RefundDialog from '../../features/studio/RefundDialog';
import { cn } from '../../lib/cn';

type Filter = 'all' | 'paid' | 'partially_refunded' | 'refunded';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'paid', label: 'Paid' },
  { id: 'partially_refunded', label: 'Partly refunded' },
  { id: 'refunded', label: 'Refunded' },
];

function dateLabel(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function orderStatus(order: StudioOrder): StudioOrderStatus {
  return order.status;
}

function remainingFor(item: StudioOrderItem): number {
  return Math.max(0, item.unitPriceCents - item.refundedCents);
}

export default function StudioOrders() {
  const uid = auth.currentUser?.uid ?? '';
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [refundTarget, setRefundTarget] = useState<{ order: StudioOrder; item: StudioOrderItem | null } | null>(null);

  const ordersQuery = useQuery({
    queryKey: ['studio-orders', uid],
    queryFn: () => fetchStudioOrders(uid),
    enabled: !!uid,
  });
  const orders = ordersQuery.data ?? [];

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: orders.length };
    for (const order of orders) map[order.status] = (map[order.status] ?? 0) + 1;
    return map;
  }, [orders]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return orders.filter(order => {
      if (filter !== 'all' && order.status !== filter) return false;
      if (!term) return true;
      const haystack = [
        order.id,
        order.buyer?.displayName,
        order.buyer?.username,
        ...order.items.map(item => item.title),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [filter, orders, search]);

  const totals = useMemo(() => {
    const paid = visible.filter(order => order.status !== 'failed' && order.status !== 'pending');
    // Naira is the active checkout currency; older dollar orders are never added to it.
    const currency = paid.some(order => order.currency === 'NGN')
      ? 'NGN'
      : (paid[0]?.currency ?? 'NGN');
    const inCurrency = paid.filter(order => order.currency === currency);
    return {
      gross: inCurrency.reduce((sum, order) => sum + order.creatorGrossCents, 0),
      net: inCurrency.reduce((sum, order) => sum + order.creatorNetCents, 0),
      refunded: inCurrency.reduce((sum, order) => sum + order.refundedCents, 0),
      currency,
    };
  }, [visible]);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['studio-orders', uid] });
    queryClient.invalidateQueries({ queryKey: ['creator-balance'] });
    queryClient.invalidateQueries({ queryKey: ['studio-products', uid] });
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Buyer paid</p>
          <p className="mt-1 font-display text-lg font-extrabold tabular-nums">{formatPrice(totals.gross, totals.currency)}</p>
        </div>
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Your share</p>
          <p className="mt-1 font-display text-lg font-extrabold tabular-nums text-success">{formatPrice(totals.net, totals.currency)}</p>
        </div>
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Refunded</p>
          <p className="mt-1 font-display text-lg font-extrabold tabular-nums">{formatPrice(totals.refunded, totals.currency)}</p>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-1 overflow-x-auto no-scrollbar rounded-control border border-border bg-surface p-1">
          {FILTERS.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              aria-pressed={filter === item.id}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[11px] font-bold transition-colors',
                filter === item.id
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {item.label}
              <span className={cn('tabular-nums', filter === item.id ? 'text-background/60' : 'text-faint')}>
                {counts[item.id] ?? 0}
              </span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:max-w-xs">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search orders"
            placeholder="Search buyer, listing or order id"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="h-9 pl-9 text-[13px]"
          />
        </div>
      </div>

      {ordersQuery.error && (
        <p role="alert" className="flex items-center gap-2 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircle size={16} /> {(ordersQuery.error as Error).message}
        </p>
      )}

      {ordersQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your orders">
          <div className="flex justify-center pb-2">
            <LoadingBot segment="studio" size={48} decorative />
          </div>
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[82px] rounded-card" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<ReceiptText size={22} />}
          title={orders.length === 0 ? 'No orders yet' : 'No orders match'}
          description={
            orders.length === 0
              ? 'When someone buys one of your listings, the order and buyer show up here.'
              : 'Try a different status or search term.'
          }
          action={
            orders.length === 0 ? (
              <Link to="/studio/products" className="text-sm font-bold text-primary hover:underline">
                Manage your listings
              </Link>
            ) : undefined
          }
        />
      ) : (
        <ul className="space-y-2">
          {visible.map(order => {
            const open = expanded === order.id;
            const refundable =
              (order.status === 'paid' || order.status === 'partially_refunded') &&
              (order.provider === 'paystack' || order.provider === 'bachs');
            const itemRemaining = order.items.reduce((sum, item) => sum + remainingFor(item), 0);
            return (
              <li key={order.id} className="overflow-hidden rounded-card border border-border bg-surface shadow-soft">
                <button
                  type="button"
                  onClick={() => setExpanded(open ? null : order.id)}
                  aria-expanded={open}
                  className="flex w-full flex-wrap items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/30"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-muted text-muted-foreground">
                    <ShoppingBag size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-semibold">
                      {order.items.map(item => item.title).join(', ') || 'Order'}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <UserRound size={11} />
                        {order.buyer?.displayName || order.buyer?.username || 'Buyer'}
                      </span>
                      <span className="text-faint">·</span>
                      <span>{dateLabel(order.paidAt ?? order.createdAt)}</span>
                      <span className="text-faint">·</span>
                      <span className="font-mono">{order.id.slice(0, 8)}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <OrderStatusPill status={orderStatus(order)} />
                    <span className="min-w-[74px] text-right text-[13px] font-bold tabular-nums">
                      {formatPrice(order.creatorNetCents, order.currency)}
                    </span>
                    <ChevronDown size={16} className={cn('text-faint transition-transform', open && 'rotate-180')} />
                  </div>
                </button>

                {open && (
                  <div className="border-t border-border bg-muted/15 px-4 py-4">
                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Items</p>
                        <ul className="mt-2 space-y-2">
                          {order.items.map(item => (
                            <li key={item.id} className="rounded-control border border-border bg-surface px-3 py-2.5">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate text-[13px] font-semibold">{item.title}</p>
                                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                                    {formatPrice(item.unitPriceCents, item.currency)} · fee{' '}
                                    {formatPrice(item.platformFeeCents, item.currency)} · you{' '}
                                    {formatPrice(item.creatorAmountCents, item.currency)}
                                  </p>
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  {item.refundedCents > 0 && (
                                    <span className="rounded-pill bg-warning/12 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-warning">
                                      {formatPrice(item.refundedCents, item.currency)} refunded
                                    </span>
                                  )}
                                  {refundable && remainingFor(item) > 0 && (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => setRefundTarget({ order, item })}
                                      leftIcon={<RotateCcw size={13} />}
                                    >
                                      Refund
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="space-y-3">
                        <div className="rounded-control border border-border bg-surface px-3 py-3 text-[11px]">
                          <div className="flex justify-between gap-2 py-0.5">
                            <span className="text-muted-foreground">Buyer paid (your items)</span>
                            <span className="font-semibold tabular-nums">{formatPrice(order.creatorGrossCents, order.currency)}</span>
                          </div>
                          <div className="flex justify-between gap-2 py-0.5">
                            <span className="text-muted-foreground">Platform fee</span>
                            <span className="font-semibold tabular-nums">
                              −{formatPrice(order.items.reduce((sum, item) => sum + item.platformFeeCents, 0), order.currency)}
                            </span>
                          </div>
                          {order.refundedCents > 0 && (
                            <div className="flex justify-between gap-2 py-0.5">
                              <span className="text-muted-foreground">Refunded</span>
                              <span className="font-semibold tabular-nums">
                                −{formatPrice(order.refundedCents, order.currency)}
                              </span>
                            </div>
                          )}
                          <div className="mt-1.5 flex justify-between gap-2 border-t border-border pt-1.5">
                            <span className="font-semibold">Your share</span>
                            <span className="font-bold tabular-nums text-success">{formatPrice(order.creatorNetCents, order.currency)}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {order.buyer && (
                            <Link
                              to={`/creators/${order.buyer.id}`}
                              className="inline-flex h-8 items-center gap-1.5 rounded-control border border-border px-2.5 text-[11px] font-semibold text-foreground hover:bg-muted"
                            >
                              Buyer profile <ExternalLink size={11} />
                            </Link>
                          )}
                          <Link
                            to={`/billing?receipt=${encodeURIComponent(order.id)}`}
                            className="inline-flex h-8 items-center gap-1.5 rounded-control border border-border px-2.5 text-[11px] font-semibold text-foreground hover:bg-muted"
                          >
                            Receipt
                          </Link>
                        </div>

                        {refundable && itemRemaining > 0 && (
                          <div className="space-y-1.5">
                            {order.ownedEntireOrder ? (
                              <Button
                                variant="danger"
                                size="sm"
                                fullWidth
                                onClick={() => setRefundTarget({ order, item: null })}
                                leftIcon={<RotateCcw size={13} />}
                              >
                                Refund whole order
                              </Button>
                            ) : (
                              <p className="text-[10px] leading-relaxed text-muted-foreground">
                                This order includes another creator's item, so refund only your own items.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Refunds go back to the buyer through their payment provider. Your share is debited from the
        available balance, and a full refund revokes access to that listing.
      </p>

      <RefundDialog
        order={refundTarget?.order ?? null}
        item={refundTarget?.item ?? null}
        onClose={() => setRefundTarget(null)}
        onRefunded={refresh}
      />
    </div>
  );
}
