import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  CircleDollarSign,
  CreditCard,
  Heart,
  Package,
  ReceiptText,
  ShoppingBag,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { auth } from '../../firebase';
import { formatPrice, getCreatorBalance, type BalanceResponse } from '../../lib/payments';
import {
  buildStudioCustomers,
  fetchStorefront,
  fetchStudioOrders,
  fetchStudioProducts,
  type StudioOrder,
} from '../../lib/studio';
import { summarizeRevenue, type RevenueSale } from '../../features/dashboard/revenue';
import PublishChecklist, { type PublishCheckItem } from '../../features/studio/PublishChecklist';
import PayoutSetupCard from '../../features/studio/PayoutSetupCard';
import { OrderStatusPill } from '../../features/studio/pills';
import { publishChecklistFor } from '../../features/studio/productChecklist';
import { Badge, Button, EmptyState, Skeleton } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { cn } from '../../lib/cn';

const MONTHS = 6;

function lastMonths(count: number) {
  const now = new Date();
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (count - 1 - index), 1);
    return {
      key: `${date.getFullYear()}-${date.getMonth()}`,
      label: date.toLocaleString('en-US', { month: 'short' }),
    };
  });
}

function monthStart(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

function timeAgo(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 1)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value: string;
  hint: string;
  icon: typeof Wallet;
  tone?: 'default' | 'primary' | 'success';
}) {
  return (
    <div className="rounded-panel border border-border bg-surface p-4 shadow-soft sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">{label}</p>
        <span
          className={cn(
            'grid h-8 w-8 place-items-center rounded-control',
            tone === 'primary' && 'bg-primary/12 text-primary',
            tone === 'success' && 'bg-success/12 text-success',
            tone === 'default' && 'bg-muted text-muted-foreground',
          )}
        >
          <Icon size={15} />
        </span>
      </div>
      <p className="mt-3 font-display text-[22px] font-extrabold leading-none tracking-[-0.04em] tabular-nums sm:text-2xl">
        {value}
      </p>
      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
    </div>
  );
}

export default function StudioOverview() {
  const uid = auth.currentUser?.uid ?? '';
  const queryClient = useQueryClient();

  const productsQuery = useQuery({
    queryKey: ['studio-products', uid],
    queryFn: () => fetchStudioProducts(uid),
    enabled: !!uid,
    staleTime: 0,
  });
  const ordersQuery = useQuery({
    queryKey: ['studio-orders', uid],
    queryFn: () => fetchStudioOrders(uid),
    enabled: !!uid,
  });
  const balanceQuery = useQuery({
    queryKey: ['creator-balance'],
    queryFn: getCreatorBalance,
    enabled: !!uid,
    retry: 1,
  });
  const storefrontQuery = useQuery({
    queryKey: ['storefront', uid],
    queryFn: () => fetchStorefront(uid),
    enabled: !!uid,
    staleTime: 60_000,
  });

  const products = productsQuery.data ?? [];
  const orders = ordersQuery.data ?? [];
  const balance = balanceQuery.data;
  const storefront = storefrontQuery.data;
  const loading = productsQuery.isLoading || ordersQuery.isLoading;
  const error =
    (productsQuery.error as Error | null) ??
    (ordersQuery.error as Error | null) ??
    (storefrontQuery.error as Error | null);

  const summary = useMemo(() => {
    const customers = buildStudioCustomers(orders);
    const paid = orders.filter(order => order.status === 'paid' || order.status === 'partially_refunded' || order.status === 'refunded');
    const start = monthStart();
    const thisMonth = paid.filter(order => {
      const when = new Date(order.paidAt ?? order.createdAt);
      return !Number.isNaN(when.getTime()) && when >= start;
    });
    const sales: RevenueSale[] = paid.flatMap(order =>
      order.items.map(item => ({
        currency: item.currency,
        amountCents: Math.max(0, item.creatorAmountCents - item.refundedCreatorCents),
        paidAt: order.paidAt,
      })),
    );
    const revenue = summarizeRevenue(sales, lastMonths(MONTHS));
    // Totals follow the chart currency so naira and dollars are never added together.
    const inCurrency = sales.filter(sale => sale.currency === revenue.currency);
    const monthNet = inCurrency
      .filter(sale => {
        if (!sale.paidAt) return false;
        const when = new Date(sale.paidAt);
        return !Number.isNaN(when.getTime()) && when >= start;
      })
      .reduce((sum, sale) => sum + sale.amountCents, 0);
    const lifetimeNet = inCurrency.reduce((sum, sale) => sum + sale.amountCents, 0);
    return {
      customerCount: new Set(customers.map(customer => customer.id)).size,
      thisMonthCount: thisMonth.length,
      monthNet,
      lifetimeNet,
      revenue,
      published: products.filter(product => product.status === 'published').length,
      drafts: products.filter(product => product.status === 'draft').length,
      paused: products.filter(product => product.status === 'paused').length,
    };
  }, [orders, products]);

  const draft = useMemo(
    () => products.find(product => product.status === 'draft') ?? null,
    [products],
  );

  const setupItems: PublishCheckItem[] = [
    {
      key: 'handle',
      label: 'Claim your shop handle',
      hint: 'A short handle makes your shop link easy to share.',
      done: !!storefront?.handle,
      fix: { label: 'Set up', to: '/studio/settings' },
    },
    {
      key: 'bio',
      label: 'Write a shop bio',
      hint: 'Tell buyers what you make and who it is for.',
      done: !!storefront?.bio?.trim(),
      fix: { label: 'Add bio', to: '/studio/settings' },
    },
    {
      key: 'policies',
      label: 'Add your shop policies',
      hint: 'Refund and licence terms build trust before checkout.',
      done: !!storefront?.refund_policy?.trim() || !!storefront?.license_terms?.trim(),
      fix: { label: 'Add policies', to: '/studio/settings' },
      required: false,
    },
    {
      key: 'listing',
      label: 'Publish your first listing',
      hint: 'Only live listings appear in the marketplace.',
      done: summary.published > 0,
      fix: { label: 'New listing', to: '/studio/products/new' },
    },
    {
      key: 'payout',
      label: 'Set up payouts',
      hint: 'Add your bank so naira earnings can reach you.',
      done: !!balance?.payoutAccount?.ready,
      fix: { label: 'Set up', to: '/studio/payouts' },
    },
  ];

  if (loading) {
    return (
      <div className="space-y-6" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your studio">
        <div className="flex justify-center pb-2">
          <LoadingBot segment="studio" size={56} decorative />
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-32 rounded-panel" />
          ))}
        </div>
        <Skeleton className="h-72 rounded-panel" />
        <Skeleton className="h-52 rounded-panel" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-panel border border-destructive/30 bg-destructive/5 p-6">
        <p className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <span>{error.message || 'Could not load your studio right now.'}</span>
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => {
          productsQuery.refetch();
          ordersQuery.refetch();
          storefrontQuery.refetch();
        }}>
          Try again
        </Button>
      </div>
    );
  }

  const recent = orders.slice(0, 5);
  const available = balance?.availableCents ?? 0;
  const walletCurrency = balance?.currency ?? 'NGN';
  const earningsCurrency = summary.revenue.currency;
  const chartData = summary.revenue.monthly;

  return (
    <div className="space-y-6">
      {!summary.published && !draft && (
        <div className="flex flex-col gap-4 rounded-panel border border-primary/25 bg-primary/[0.06] p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-control bg-primary/15 text-primary">
              <Sparkles size={18} />
            </span>
            <div>
              <p className="font-display text-sm font-bold">Your shop is ready when you are</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Create a listing, set a naira price and publish it to the marketplace.
              </p>
            </div>
          </div>
          <Link
            to="/studio/products/new"
            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-control bg-primary px-4 text-xs font-bold text-primary-foreground"
          >
            Create a listing <ArrowRight size={14} />
          </Link>
        </div>
      )}

      <Link
        to="/love"
        className="group flex items-center gap-3 rounded-panel border border-border bg-surface p-4 shadow-soft transition-colors hover:border-border-strong"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-control bg-[#f3a6c9]/12 text-[#f3a6c9]">
          <Heart size={18} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-sm font-bold">Send Love</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Create a shareable gift page for a birthday, goal or farewell — full gifts or any amount.
          </span>
        </span>
        <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-control border border-border px-3 text-[11px] font-semibold text-foreground transition-colors group-hover:bg-muted">
          Open <ArrowRight size={12} />
        </span>
      </Link>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Available to withdraw"
          value={formatPrice(available, walletCurrency)}
          hint={balance?.payoutAccount?.ready ? 'Payout account ready' : 'Set up payouts to withdraw'}
          icon={Wallet}
          tone="primary"
        />
        <StatCard
          label="This month"
          value={formatPrice(summary.monthNet, earningsCurrency)}
          hint={`${summary.thisMonthCount} paid order${summary.thisMonthCount === 1 ? '' : 's'} · after fees`}
          icon={TrendingUp}
          tone="success"
        />
        <StatCard
          label="Product earnings"
          value={formatPrice(summary.lifetimeNet, earningsCurrency)}
          hint="Listing sales after fees and refunds"
          icon={CircleDollarSign}
        />
        <StatCard
          label="Customers"
          value={String(summary.customerCount)}
          hint={`${summary.published} live listing${summary.published === 1 ? '' : 's'}`}
          icon={Users}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <section className="rounded-panel border border-border bg-surface p-4 shadow-soft sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Listing earnings</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">Creator share over the last {MONTHS} months</p>
            </div>
            <span className="rounded-pill border border-border px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
              {summary.revenue.currency}
            </span>
          </div>
          <div className="mt-4 h-56 w-full">
            {summary.lifetimeNet > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="studio-revenue" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#ff6b4a" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#ff6b4a" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--ds-border)" vertical={false} />
                  <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: 'var(--ds-faint)', fontSize: 11 }} />
                  <YAxis tickLine={false} axisLine={false} width={52} tick={{ fill: 'var(--ds-faint)', fontSize: 11 }} tickFormatter={value => formatPrice(Number(value) * 100, summary.revenue.currency)} />
                  <Tooltip
                    cursor={{ stroke: 'var(--ds-border-strong)' }}
                    contentStyle={{
                      background: 'var(--ds-surface-raised)',
                      border: '1px solid var(--ds-border)',
                      borderRadius: 12,
                      color: 'var(--ds-foreground)',
                      fontSize: 12,
                    }}
                    formatter={(value: number | string) => [formatPrice(Number(value) * 100, summary.revenue.currency), 'Earnings']}
                  />
                  <Area type="monotone" dataKey="amount" stroke="#ff6b4a" strokeWidth={2.5} fill="url(#studio-revenue)" />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 rounded-card border border-dashed border-border text-center">
                <ShoppingBag size={22} className="text-faint" />
                <p className="text-sm font-semibold">No sales yet</p>
                <p className="max-w-[240px] text-xs text-muted-foreground">
                  Share your shop link. Your first sale will show up here within a minute of payment.
                </p>
              </div>
            )}
          </div>
        </section>

        <div className="space-y-5">
          <PublishChecklist
            items={setupItems}
            title="Shop checklist"
            description="The few things that make a storefront ready to sell."
            icon={Sparkles}
          />
          <PayoutSetupCard
            account={balance?.payoutAccount}
            compact
            onSaved={account => {
              queryClient.setQueryData<BalanceResponse | undefined>(['creator-balance'], old =>
                old ? { ...old, payoutAccount: account } : old,
              );
              balanceQuery.refetch();
            }}
          />
        </div>
      </div>

      {draft && (
        <PublishChecklist
          items={publishChecklistFor(draft, { fixBase: `/studio/products/${draft.id}/edit` })}
          title={`Publish checklist · ${draft.title || 'Untitled listing'}`}
          description="Finish these before the listing goes live."
          icon={Package}
        />
      )}

      <section className="rounded-panel border border-border bg-surface shadow-soft">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Recent orders</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Your latest paid sales and their refund state.</p>
          </div>
          <Link to="/studio/orders" className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline">
            All orders <ArrowUpRight size={13} />
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState
            icon={<ReceiptText size={22} />}
            title="No orders yet"
            description="Orders appear here as soon as someone buys one of your listings."
          />
        ) : (
          <ul className="divide-y divide-border">
            {recent.map(order => (
              <li key={order.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-muted text-muted-foreground">
                  <CreditCard size={15} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-semibold">
                    {order.items.map(item => item.title).join(', ') || 'Order'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {order.buyer?.displayName || order.buyer?.username || 'Buyer'} · {timeAgo(order.paidAt ?? order.createdAt)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <OrderStatusPill status={order.status} />
                  <span className="min-w-[74px] text-right text-[13px] font-bold tabular-nums">
                    {formatPrice(order.creatorNetCents, order.currency)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(summary.drafts > 0 || summary.paused > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-surface px-4 py-3 text-xs text-muted-foreground">
          <Badge variant="warning">{summary.drafts} draft</Badge>
          <Badge variant="neutral">{summary.paused} paused</Badge>
          <span>Drafts and paused listings are hidden from the marketplace.</span>
          <Link to="/studio/products" className="ml-auto font-bold text-primary hover:underline">
            Manage listings
          </Link>
        </div>
      )}
    </div>
  );
}
