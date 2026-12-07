import { useEffect, useMemo, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Mail,
  Package,
  Search,
  Share2,
  ShoppingBag,
  Store,
} from 'lucide-react';
import { auth } from '../firebase';
import Avatar from '../components/ui/Avatar';
import { LoadingBot } from '../components/loading/LoadingBot';
import VerifiedBadge from '../components/VerifiedBadge';
import { PremiumMark, PremiumName } from '../components/PremiumName';
import MarketCard from '../components/marketplace/MarketCard';
import { Button, EmptyState, Input, Select, Skeleton } from '../components/ui';
import { cn } from '../lib/cn';
import { displayName, photoOf, resolveProfile, toDate } from '../features/profile/api';
import { fetchStorefront } from '../lib/studio';
import {
  fetchCreatorProducts,
  PRODUCT_TYPES,
  SORTS,
  type MarketProduct,
  type ProductType,
  type SortKey,
} from '../lib/marketplace';

/** Soft, stable shop cover for creators who have not uploaded a banner. */
function fallbackCover(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h} 68% 42%), hsl(${(h + 48) % 360} 64% 24%))`;
}

/**
 * The public shop for one creator. This is deliberately separate from the social profile: the
 * profile shows who someone is, the shop shows what they sell, their policies and how to reach them.
 */
export default function CreatorShop() {
  const { id: param = '' } = useParams();
  const navigate = useNavigate();
  const me = auth.currentUser?.uid ?? null;
  const [search, setSearch] = useState('');
  const [type, setType] = useState<ProductType>('all');
  const [sort, setSort] = useState<SortKey>('new');

  const { data: profile, isLoading } = useQuery({
    queryKey: ['profile', param],
    queryFn: () => resolveProfile(param),
    staleTime: 30_000,
  });
  const id = profile?.id;
  const isMe = !!id && id === me;

  // Keep one canonical shop URL per creator, whether they arrived by handle or uid.
  useEffect(() => {
    if (profile && profile.id !== param) {
      navigate(`/creators/${profile.id}/shop${window.location.search}`, { replace: true });
    }
  }, [profile, param, navigate]);

  const { data: storefront } = useQuery({
    queryKey: ['storefront', id],
    queryFn: () => fetchStorefront(id!),
    enabled: !!id,
    staleTime: 60_000,
  });

  const { data: products = [], isLoading: productsLoading } = useQuery({
    queryKey: ['shop-products', id, isMe],
    queryFn: () => fetchCreatorProducts(id!, isMe, 100),
    enabled: !!id,
    staleTime: 60_000,
  });

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = products.filter(product => {
      if (type !== 'all' && product.product_type !== type) return false;
      if (!term) return true;
      return `${product.title} ${product.tagline ?? ''}`.toLowerCase().includes(term);
    });
    return [...rows].sort((a, b) => {
      switch (sort) {
        case 'popular':
          return b.sales_count - a.sales_count;
        case 'rating':
          return Number(b.rating_avg ?? 0) - Number(a.rating_avg ?? 0);
        case 'price-asc':
          return a.price_cents - b.price_cents;
        case 'price-desc':
          return b.price_cents - a.price_cents;
        default:
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
    });
  }, [products, search, type, sort]);

  if (isLoading) return <ShopSkeleton />;

  if (!profile || !id) {
    return (
      <div className="mx-auto flex min-h-[60vh] max-w-[560px] flex-col items-center justify-center px-5 text-center">
        <span className="grid h-14 w-14 place-items-center rounded-2xl bg-primary/12 text-primary">
          <Store size={24} />
        </span>
        <h1 className="mt-4 font-display text-xl font-extrabold tracking-[-0.03em]">This shop doesn't exist</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The link may be broken, or the creator may have changed their handle.
        </p>
        <Link
          to={me ? '/marketplace' : '/creators'}
          className="mt-5 inline-flex h-10 items-center rounded-control bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90"
        >
          {me ? 'Browse the marketplace' : 'Explore creators'}
        </Link>
      </div>
    );
  }

  const name = displayName(profile.data);
  const handle = storefront?.handle || String(profile.data.username ?? '');
  const cover = storefront?.banner_url?.trim() || String(profile.data.bannerImage ?? '').trim();
  const headline = storefront?.headline?.trim() || '';
  const bio = storefront?.bio?.trim() || String(profile.data.bio ?? '').trim();
  const accent = storefront?.accent_color?.trim() || '#ff6b4a';
  const joined = toDate(profile.data.createdAt);
  const hasPolicies = !!(
    storefront?.refund_policy?.trim() ||
    storefront?.license_terms?.trim() ||
    storefront?.service_terms?.trim()
  );
  const shareUrl = `${window.location.origin}/creators/${id}/shop`;

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: `${name}'s shop`, url: shareUrl });
      else {
        await navigator.clipboard.writeText(shareUrl);
        toast.success('Shop link copied');
      }
    } catch {
      /* Share sheet dismissed. */
    }
  };

  const filtersActive = search.trim() !== '' || type !== 'all';

  return (
    <div className="mx-auto max-w-[1120px] px-4 pb-24 pt-4 sm:px-6 sm:pt-6">
      <Helmet>
        <title>{`${name}'s shop — Kith`}</title>
        <meta
          name="description"
          content={headline || bio || `Browse ${name}'s listings on Kith.`}
        />
        <meta property="og:type" content="website" />
        <meta property="og:title" content={`${name}'s shop — Kith`} />
        <meta property="og:url" content={shareUrl} />
        {cover && <meta property="og:image" content={cover} />}
        <link rel="canonical" href={shareUrl} />
      </Helmet>

      <div className="mb-3 flex items-center justify-between gap-3">
        <Link
          to={`/creators/${id}`}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={14} /> Back to profile
        </Link>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-faint">
          <Store size={13} /> Shop
          {handle && <span className="font-mono text-[10px]">@{handle}</span>}
        </div>
      </div>

      {/* Storefront identity */}
      <section className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
        <div
          className="relative h-36 w-full overflow-hidden bg-muted sm:h-56"
          style={cover ? undefined : { background: fallbackCover(id) }}
        >
          {cover && (
            <img src={cover} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
          )}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/10 to-transparent" />
          <span className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-pill bg-black/45 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white backdrop-blur-sm sm:left-6 sm:top-6">
            <CheckCircle2 size={12} /> Creator shop
          </span>
        </div>

        <div className="px-4 pb-5 sm:px-6">
          <div className="flex items-end justify-between gap-3">
            <span className="relative z-10 -mt-10 rounded-full bg-background p-1 sm:-mt-12">
              <Avatar src={photoOf(profile.data)} seed={id} size={88} alt={name} />
            </span>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={share}
                aria-label="Share shop"
                title="Share shop"
                className="grid h-9 w-9 place-items-center rounded-control border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Share2 size={16} />
              </button>
              {isMe ? (
                <>
                  <Link
                    to="/studio/settings"
                    className="inline-flex h-9 items-center rounded-control border border-border px-3.5 text-xs font-bold text-foreground transition-colors hover:bg-muted"
                  >
                    Edit shop
                  </Link>
                  <Link
                    to="/studio/products/new"
                    className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-3.5 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90"
                  >
                    Add listing <ArrowUpRight size={13} />
                  </Link>
                </>
              ) : (
                <Link
                  to={`/creators/${id}`}
                  className="inline-flex h-9 items-center rounded-control bg-foreground px-3.5 text-xs font-bold text-background transition-opacity hover:opacity-90"
                >
                  View profile
                </Link>
              )}
            </div>
          </div>

          <div className="mt-3">
            <h1 className="flex min-w-0 items-center gap-1.5 font-display text-2xl font-extrabold leading-tight tracking-[-0.03em]">
              <PremiumName
                as="span"
                name={name}
                userId={id}
                isPremium={profile.data.isPremium === true}
                premiumStyle={profile.data.premiumStyle}
                className="truncate"
              />
              <VerifiedBadge verified={!!profile.data.verified} size={20} />
              <PremiumMark
                userId={id}
                isPremium={profile.data.isPremium === true}
                premiumStyle={profile.data.premiumStyle}
                size={14}
                className="shrink-0"
              />
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              {handle && <span className="font-mono text-[13px]">@{handle}</span>}
              <span className="inline-flex items-center gap-1">
                <ShoppingBag size={13} />
                {products.length} {products.length === 1 ? 'listing' : 'listings'}
              </span>
              {joined && (
                <span className="inline-flex items-center gap-1">
                  <Clock size={13} /> Since {joined.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}
                </span>
              )}
            </div>
            {headline && (
              <p className="mt-3 text-[15px] font-semibold leading-snug text-foreground">{headline}</p>
            )}
            {bio && (
              <p className="mt-2 max-w-[70ch] whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
                {bio}
              </p>
            )}
          </div>
        </div>
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_290px] lg:items-start">
        {/* Listings */}
        <section className="min-w-0">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-lg font-extrabold tracking-[-0.03em]">Listings</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {productsLoading
                  ? 'Loading the shop…'
                  : `${visible.length} of ${products.length} ${products.length === 1 ? 'listing' : 'listings'}`}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative w-full sm:w-56">
                <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
                <Input
                  aria-label="Search this shop"
                  placeholder="Search this shop"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  className="h-9 pl-9 text-[13px]"
                />
              </div>
              <Select
                aria-label="Filter by type"
                value={type}
                onChange={event => setType(event.target.value as ProductType)}
                className="h-9 w-full text-[13px] sm:w-40"
              >
                {PRODUCT_TYPES.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Sort listings"
                value={sort}
                onChange={event => setSort(event.target.value as SortKey)}
                className="h-9 w-full text-[13px] sm:w-44"
              >
                {SORTS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="mt-4">
            {productsLoading ? (
              <div role="status" aria-live="polite" aria-busy="true" aria-label="Loading this shop">
                <div className="flex justify-center pb-3">
                  <LoadingBot segment="marketplace" size={40} decorative />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                  {Array.from({ length: 6 }).map((_, index) => (
                    <div key={index} className="space-y-3 rounded-card border border-border bg-surface p-3">
                      <Skeleton className="aspect-[4/3] w-full" />
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-3 w-1/2" />
                    </div>
                  ))}
                </div>
              </div>
            ) : visible.length === 0 ? (
              <EmptyState
                icon={<Package size={20} />}
                title={filtersActive ? 'No listings match' : 'No listings yet'}
                description={
                  filtersActive
                    ? 'Try a different search or type.'
                    : isMe
                      ? 'Add your first listing to open the shop. Drafts stay private until you publish them.'
                      : `${name} has not published anything yet. Follow them to hear about it first.`
                }
                action={
                  filtersActive ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearch('');
                        setType('all');
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : isMe ? (
                    <Link
                      to="/studio/products/new"
                      className="inline-flex h-9 items-center gap-1.5 rounded-control bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90"
                    >
                      Create a listing <ArrowUpRight size={13} />
                    </Link>
                  ) : (
                    <Link
                      to={`/creators/${id}`}
                      className="inline-flex h-9 items-center rounded-control border border-border px-4 text-xs font-bold text-foreground hover:bg-muted"
                    >
                      View profile
                    </Link>
                  )
                }
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {visible.map(product => (
                  <MarketCard key={product.id} product={product as MarketProduct} />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Shop details */}
        <aside className="space-y-4 lg:sticky lg:top-4">
          <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
            <h2 className="flex items-center gap-2 font-display text-sm font-bold tracking-[-0.02em]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} />
              Shop details
            </h2>
            <dl className="mt-4 space-y-3 text-sm">
              {handle && (
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground">Handle</dt>
                  <dd className="font-mono text-xs font-semibold">@{handle}</dd>
                </div>
              )}
              {storefront?.response_time?.trim() && (
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground">Replies</dt>
                  <dd className="text-right text-xs font-semibold">{storefront.response_time}</dd>
                </div>
              )}
              {storefront?.support_email?.trim() && (
                <div className="flex items-start justify-between gap-3">
                  <dt className="text-muted-foreground">Support</dt>
                  <dd className="min-w-0 text-right">
                    <a
                      href={`mailto:${storefront.support_email.trim()}`}
                      className="inline-flex max-w-full items-center gap-1 truncate text-xs font-semibold text-primary hover:underline"
                    >
                      <Mail size={12} className="shrink-0" /> {storefront.support_email.trim()}
                    </a>
                  </dd>
                </div>
              )}
            </dl>
            <div className="mt-4 border-t border-border pt-4">
              <p className="flex items-start gap-2 text-[11px] leading-relaxed text-faint">
                <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-success" />
                Every purchase is protected by Kith's checkout and refund rules.
              </p>
            </div>
          </section>

          {hasPolicies && (
            <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Shop policies</h2>
              <div className="mt-3 space-y-4">
                {storefront?.refund_policy?.trim() && (
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-faint">Refunds</p>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                      {storefront.refund_policy}
                    </p>
                  </div>
                )}
                {storefront?.license_terms?.trim() && (
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-faint">Licence</p>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                      {storefront.license_terms}
                    </p>
                  </div>
                )}
                {storefront?.service_terms?.trim() && (
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-faint">Services</p>
                    <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                      {storefront.service_terms}
                    </p>
                  </div>
                )}
              </div>
            </section>
          )}

          {isMe && (
            <section className="rounded-panel border border-dashed border-border bg-surface/60 p-4">
              <p className="text-xs font-semibold">This is your shop preview.</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                Buyers see this page at your shop link. Edit the headline, bio and policies in studio
                settings.
              </p>
              <Link
                to="/studio/settings"
                className="mt-3 inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
              >
                Open shop settings <ArrowUpRight size={13} />
              </Link>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function ShopSkeleton() {
  return (
    <div className="mx-auto max-w-[1120px] px-4 pb-24 pt-6 sm:px-6" role="status" aria-live="polite" aria-busy="true" aria-label="Loading this shop">
      <div className="flex justify-center pb-4">
        <LoadingBot segment="marketplace" size={48} decorative />
      </div>
      <div className="animate-pulse">
        <div className="h-3 w-28 rounded bg-muted" />
        <div className="mt-3 overflow-hidden rounded-panel border border-border bg-surface">
          <div className="h-36 bg-muted sm:h-56" />
          <div className="px-4 pb-5 sm:px-6">
            <div className="-mt-10 h-20 w-20 rounded-full bg-muted ring-4 ring-background sm:-mt-12" />
            <div className="mt-4 h-6 w-44 rounded bg-muted" />
            <div className="mt-2 h-4 w-28 rounded bg-muted" />
            <div className="mt-4 h-4 w-full max-w-lg rounded bg-muted" />
          </div>
        </div>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className={cn('space-y-3 rounded-card border border-border bg-surface p-3')}>
              <Skeleton className="aspect-[4/3] w-full" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
