import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  AlertCircle,
  ArrowUpRight,
  Edit3,
  Eye,
  EyeOff,
  Heart,
  Loader2,
  Package,
  Pause,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { auth } from '../../firebase';
import { formatPrice } from '../../lib/payments';
import { pricingModeOf, sellerDueCents } from '../../lib/marketplace';
import {
  deleteStudioProduct,
  fetchStudioProducts,
  updateProductStatus,
  type StudioProduct,
  type StudioProductStatus,
} from '../../lib/studio';
import { productHref } from '../../lib/marketplace';
import { typeLabel } from '../../components/marketplace/MarketCard';
import { Button, Dialog, EmptyState, Input, Skeleton } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { ProductStatusPill } from '../../features/studio/pills';
import { cn } from '../../lib/cn';

type Filter = 'all' | StudioProductStatus;

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'published', label: 'Live' },
  { id: 'draft', label: 'Drafts' },
  { id: 'paused', label: 'Paused' },
  { id: 'archived', label: 'Archived' },
];

function updatedLabel(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function StudioProducts() {
  const uid = auth.currentUser?.uid ?? '';
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<StudioProduct | null>(null);
  const [deleting, setDeleting] = useState(false);

  const productsQuery = useQuery({
    queryKey: ['studio-products', uid],
    queryFn: () => fetchStudioProducts(uid),
    enabled: !!uid,
    // Status changes happen in the editor; always read the current state when the studio opens.
    staleTime: 0,
  });
  const products = productsQuery.data ?? [];

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: products.length };
    for (const product of products) map[product.status] = (map[product.status] ?? 0) + 1;
    return map;
  }, [products]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return products.filter(product => {
      if (filter !== 'all' && product.status !== filter) return false;
      if (!term) return true;
      return (
        product.title.toLowerCase().includes(term) ||
        (product.tagline ?? '').toLowerCase().includes(term) ||
        (product.product_type ?? '').toLowerCase().includes(term)
      );
    });
  }, [filter, products, search]);

  const applyProducts = (next: StudioProduct[]) => {
    queryClient.setQueryData(['studio-products', uid], next);
  };

  const changeStatus = async (product: StudioProduct, status: StudioProductStatus) => {
    setBusyId(product.id);
    const previous = products;
    applyProducts(products.map(row => (row.id === product.id ? { ...row, status } : row)));
    try {
      await updateProductStatus(product.id, status);
      toast.success(
        status === 'published' ? 'Listing is live' : status === 'paused' ? 'Listing paused' : 'Listing archived',
      );
      queryClient.invalidateQueries({ queryKey: ['studio-products', uid] });
    } catch (e) {
      applyProducts(previous);
      toast.error(e instanceof Error ? e.message : 'Could not update the listing');
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteStudioProduct(deleteTarget.id);
      applyProducts(products.filter(row => row.id !== deleteTarget.id));
      toast.success('Listing deleted');
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ['studio-products', uid] });
      queryClient.invalidateQueries({ queryKey: ['studio-orders', uid] });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not delete the listing';
      toast.error(
        /foreign key|violates/i.test(message)
          ? 'This listing has sales history, so it cannot be deleted. Pause or archive it instead.'
          : message,
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search listings"
            placeholder="Search your listings"
            value={search}
            onChange={event => setSearch(event.target.value)}
            className="h-9 pl-9 text-[13px]"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold text-muted-foreground">
            {visible.length} of {products.length}
          </span>
          <Link
            to="/love/new?from=listing"
            className="inline-flex h-9 items-center gap-1.5 rounded-control border border-border px-3 text-xs font-semibold text-foreground transition-colors hover:border-border-strong hover:bg-muted"
          >
            <Heart size={13} /> Send Love
          </Link>
          <Link
            to="/studio/products/new"
            className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-3.5 text-xs font-bold text-primary-foreground"
          >
            <Plus size={14} /> New listing
          </Link>
        </div>
      </div>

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

      {productsQuery.error && (
        <p role="alert" className="flex items-center gap-2 rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircle size={16} /> {(productsQuery.error as Error).message}
        </p>
      )}

      {productsQuery.isLoading ? (
        <div className="space-y-2" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your products">
          <div className="flex justify-center pb-2">
            <LoadingBot segment="studio" size={48} decorative />
          </div>
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[76px] rounded-card" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<Package size={22} />}
          title={products.length === 0 ? 'No listings yet' : 'Nothing matches that filter'}
          description={
            products.length === 0
              ? 'Your first listing takes a few minutes. Add a title, cover and naira price, then publish.'
              : 'Try a different search or status.'
          }
          action={
            products.length === 0 ? (
              <Link to="/studio/products/new" className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-4 text-xs font-bold text-primary-foreground">
                <Plus size={14} /> Create a listing
              </Link>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
          <div className="hidden grid-cols-[minmax(0,1fr)_100px_110px_90px_100px_126px] items-center gap-3 border-b border-border px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground lg:grid">
            <span>Listing</span>
            <span>Price</span>
            <span>Status</span>
            <span>Sales</span>
            <span>Updated</span>
            <span className="text-right">Actions</span>
          </div>
          <ul className="divide-y divide-border">
            {visible.map(product => {
              const isBusy = busyId === product.id;
              const published = product.status === 'published';
              return (
                <li
                  key={product.id}
                  className="grid gap-3 px-4 py-3 transition-colors hover:bg-muted/30 lg:grid-cols-[minmax(0,1fr)_100px_110px_90px_100px_126px] lg:items-center"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="relative block h-11 w-11 shrink-0 overflow-hidden rounded-[10px] border border-border bg-muted">
                      {product.cover_url ? (
                        <img src={product.cover_url} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                      ) : (
                        <span className="grid h-full w-full place-items-center text-faint">
                          <Package size={16} />
                        </span>
                      )}
                    </span>
                    <div className="min-w-0">
                      <Link to={productHref(product)} className="line-clamp-1 text-[13px] font-semibold hover:underline">
                        {product.title}
                      </Link>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        <span>{typeLabel(product.product_type)}</span>
                        {product.rating_count > 0 && (
                          <span className="inline-flex items-center gap-0.5">
                            <Star size={10} className="fill-current text-warning" />
                            {Number(product.rating_avg ?? 0).toFixed(1)}
                          </span>
                        )}
                        {product.visibility === 'unlisted' && <span className="text-faint">· Unlisted</span>}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 lg:block">
                    <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint lg:hidden">Price</span>
                    <span className="text-[13px] font-semibold tabular-nums">
                      {(() => {
                        if (product.price_cents === 0) return 'Free';
                        const mode = pricingModeOf(product);
                        if (mode === 'deposit') {
                          return `${formatPrice(sellerDueCents(product), product.currency)} deposit`;
                        }
                        if (mode === 'hourly') {
                          const hours = Math.max(1, Math.round(Number(product.min_hours) || 1));
                          return `${formatPrice(product.price_cents, product.currency)}/hr · ${hours} hr min`;
                        }
                        return formatPrice(product.price_cents, product.currency);
                      })()}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 lg:block">
                    <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint lg:hidden">Status</span>
                    <ProductStatusPill status={product.status} />
                  </div>

                  <div className="flex items-center justify-between gap-2 lg:block">
                    <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint lg:hidden">Sales</span>
                    <span className="text-[13px] font-semibold tabular-nums">{product.sales_count}</span>
                  </div>

                  <div className="flex items-center justify-between gap-2 lg:block">
                    <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-faint lg:hidden">Updated</span>
                    <span className="text-[12px] text-muted-foreground">{updatedLabel(product.updated_at)}</span>
                  </div>

                  <div className="flex items-center justify-end gap-0.5">
                    <Link to={productHref(product)} title="View listing" aria-label={`View ${product.title}`} className="grid h-8 w-8 place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground">
                      <Eye size={15} />
                    </Link>
                    <Link to={`/studio/products/${product.id}/edit`} title="Edit listing" aria-label={`Edit ${product.title}`} className="grid h-8 w-8 place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground">
                      <Edit3 size={15} />
                    </Link>
                    {published ? (
                      <button
                        type="button"
                        title="Pause listing"
                        aria-label={`Pause ${product.title}`}
                        disabled={isBusy}
                        onClick={() => changeStatus(product, 'paused')}
                        className="grid h-8 w-8 place-items-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        {isBusy ? <Loader2 size={15} className="animate-spin" /> : <Pause size={15} />}
                      </button>
                    ) : (
                      <button
                        type="button"
                        title="Publish listing"
                        aria-label={`Publish ${product.title}`}
                        disabled={isBusy || product.status === 'archived'}
                        onClick={() => changeStatus(product, 'published')}
                        className="grid h-8 w-8 place-items-center rounded-control text-muted-foreground hover:bg-success/10 hover:text-success disabled:opacity-50"
                      >
                        {isBusy ? <Loader2 size={15} className="animate-spin" /> : product.status === 'archived' ? <EyeOff size={15} /> : <Play size={15} />}
                      </button>
                    )}
                    <button
                      type="button"
                      title="Delete listing"
                      aria-label={`Delete ${product.title}`}
                      onClick={() => setDeleteTarget(product)}
                      className="grid h-8 w-8 place-items-center rounded-control text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface px-4 py-3 text-[11px] text-muted-foreground">
        <span>Selling is free. Kith keeps 10% of each paid sale, and payouts use your naira bank account.</span>
        <Link to="/studio/payouts" className="inline-flex items-center gap-1 font-bold text-primary hover:underline">
          Payout settings <ArrowUpRight size={12} />
        </Link>
      </div>

      <Dialog
        open={!!deleteTarget}
        onClose={() => (deleting ? undefined : setDeleteTarget(null))}
        title="Delete this listing?"
        description={
          deleteTarget
            ? `“${deleteTarget.title}” will be removed from your studio. Listings with sales history cannot be deleted.`
            : undefined
        }
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Keep listing
            </Button>
            <Button variant="danger" onClick={confirmDelete} loading={deleting} leftIcon={<Trash2 size={14} />}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted-foreground">
          If you only want to stop new sales, pause or archive it instead. Buyers keep access to what
          they already bought.
        </p>
      </Dialog>
    </div>
  );
}
