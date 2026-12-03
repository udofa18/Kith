import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowUpRight, Download, Repeat, Search, UserRound, Users } from 'lucide-react';
import { auth } from '../../firebase';
import { formatPrice } from '../../lib/payments';
import {
  buildStudioCustomers,
  customersToCsv,
  fetchStudioOrders,
  type StudioCustomer,
} from '../../lib/studio';
import Avatar from '../../components/ui/Avatar';
import { Button, EmptyState, Input, Select, Skeleton } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { cn } from '../../lib/cn';

type Sort = 'recent' | 'spend' | 'items';

function nameOf(customer: StudioCustomer): string {
  return customer.displayName || customer.username || 'Member';
}

function lastOrderLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const days = Math.round((Date.now() - date.getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days} days ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function StudioCustomers() {
  const uid = auth.currentUser?.uid ?? '';
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('recent');

  const ordersQuery = useQuery({
    queryKey: ['studio-orders', uid],
    queryFn: () => fetchStudioOrders(uid),
    enabled: !!uid,
  });

  const customers = useMemo(() => buildStudioCustomers(ordersQuery.data ?? []), [ordersQuery.data]);
  // Naira is the active currency. Older dollar customers stay listed but are not averaged into it.
  const currency = customers.some(customer => customer.currency === 'NGN')
    ? 'NGN'
    : (customers[0]?.currency ?? 'NGN');

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = customers.filter(customer => {
      if (!term) return true;
      return (
        nameOf(customer).toLowerCase().includes(term) ||
        (customer.username ?? '').toLowerCase().includes(term)
      );
    });
    return [...filtered].sort((a, b) => {
      if (sort === 'spend') return b.spendCents - a.spendCents;
      if (sort === 'items') return b.itemCount - a.itemCount;
      return new Date(b.lastOrderAt).getTime() - new Date(a.lastOrderAt).getTime();
    });
  }, [customers, search, sort]);

  const repeat = customers.filter(customer => customer.orderCount > 1).length;
  const inCurrency = customers.filter(customer => customer.currency === currency);
  const buyerCount = new Set(customers.map(customer => customer.id)).size;
  const totalSpend = inCurrency.reduce((sum, customer) => sum + customer.spendCents, 0);
  const average = inCurrency.length > 0 ? Math.round(totalSpend / inCurrency.length) : 0;

  const exportCsv = () => {
    if (buyerCount === 0) return;
    const blob = new Blob([customersToCsv(visible)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `kith-customers-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Customers</p>
          <p className="mt-1 font-display text-lg font-extrabold tabular-nums">{buyerCount}</p>
        </div>
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Repeat buyers</p>
          <p className="mt-1 flex items-baseline gap-1.5 font-display text-lg font-extrabold tabular-nums">
            {repeat}
            <span className="text-[11px] font-semibold text-muted-foreground">of {buyerCount}</span>
          </p>
        </div>
        <div className="rounded-card border border-border bg-surface px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Average spend</p>
          <p className="mt-1 font-display text-lg font-extrabold tabular-nums">{formatPrice(average, currency)}</p>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search customers"
            placeholder="Search by name or handle"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="h-9 pl-9 text-[13px]"
          />
        </div>
        <div className="flex items-center gap-2">
          <Select
            aria-label="Sort customers"
            value={sort}
            onChange={event => setSort(event.target.value as Sort)}
            className="h-9 w-auto text-[12px]"
          >
            <option value="recent">Most recent</option>
            <option value="spend">Highest spend</option>
            <option value="items">Most items</option>
          </Select>
          <Button
            variant="outline"
            size="sm"
            onClick={exportCsv}
            disabled={buyerCount === 0}
            leftIcon={<Download size={14} />}
          >
            Export CSV
          </Button>
        </div>
      </div>

      {ordersQuery.error && (
        <p role="alert" className="flex items-center gap-2 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircle size={16} /> {(ordersQuery.error as Error).message}
        </p>
      )}

      {ordersQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your customers">
          <div className="flex justify-center pb-2">
            <LoadingBot segment="studio" size={48} decorative />
          </div>
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[70px] rounded-card" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<Users size={22} />}
          title={buyerCount === 0 ? 'No customers yet' : 'No customers match'}
          description={
            buyerCount === 0
              ? 'Every buyer of your listings is collected here with their spend and order history.'
              : 'Try a different name or handle.'
          }
        />
      ) : (
        <div className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
          <div className="hidden grid-cols-[minmax(0,1fr)_90px_90px_130px_150px] gap-3 border-b border-border px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground sm:grid">
            <span>Customer</span>
            <span>Orders</span>
            <span>Items</span>
            <span>Spent</span>
            <span>Last order</span>
          </div>
          <ul className="divide-y divide-border">
            {visible.map(customer => (
              <li
                key={customer.id}
                className="grid gap-2 px-4 py-3 transition-colors hover:bg-muted/30 sm:grid-cols-[minmax(0,1fr)_90px_90px_130px_150px] sm:items-center sm:gap-3"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar src={customer.photoUrl ?? ''} seed={customer.id} size={36} alt={nameOf(customer)} />
                  <div className="min-w-0">
                    <Link to={`/creators/${customer.id}`} className="line-clamp-1 text-[13px] font-semibold hover:underline">
                      {nameOf(customer)}
                    </Link>
                    <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                      {customer.username ? `@${customer.username}` : 'Kith member'}
                      {customer.orderCount > 1 && (
                        <>
                          <span className="text-faint">·</span>
                          <span className="inline-flex items-center gap-0.5 text-success">
                            <Repeat size={10} /> repeat
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 sm:block">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint sm:hidden">Orders</span>
                  <span className="text-[13px] font-semibold tabular-nums">{customer.orderCount}</span>
                </div>
                <div className="flex items-center justify-between gap-2 sm:block">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint sm:hidden">Items</span>
                  <span className="text-[13px] font-semibold tabular-nums">{customer.itemCount}</span>
                </div>
                <div className="flex items-center justify-between gap-2 sm:block">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint sm:hidden">Spent</span>
                  <span className={cn('text-[13px] font-bold tabular-nums')}>{formatPrice(customer.spendCents, customer.currency)}</span>
                </div>
                <div className="flex items-center justify-between gap-2 sm:block">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint sm:hidden">Last order</span>
                  <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
                    {lastOrderLabel(customer.lastOrderAt)}
                    <Link to={`/creators/${customer.id}`} aria-label={`Open ${nameOf(customer)}`} className="text-faint hover:text-primary">
                      <ArrowUpRight size={12} />
                    </Link>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <UserRound size={13} />
        Spend counts what buyers paid for your items, minus refunds. It includes free orders at ₦0.
      </div>
    </div>
  );
}
