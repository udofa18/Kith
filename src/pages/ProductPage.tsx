import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { toast } from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  Download,
  Edit3,
  FileCheck2,
  Lock,
  PlayCircle,
  ShieldCheck,
  Star,
  Store,
} from 'lucide-react';
import { auth } from '../firebase';
import { supabase } from '../supabase';
import { Badge, Button, Card, EmptyState, Skeleton, Textarea } from '../components/ui';
import { LoadingBot } from '../components/loading/LoadingBot';
import { PremiumMark, PremiumName } from '../components/PremiumName';
import BuyButton from '../components/marketplace/BuyButton';
import MarketCard, { initialsOf, typeLabel } from '../components/marketplace/MarketCard';
import {
  fetchProductDetail,
  MARKET_COLUMNS,
  type MarketProduct,
  type ProductDetail,
  buyerPriceCents,
  buyerHourlyCents,
  pricingModeOf,
  sellerDueCents,
  ratingOf,
} from '../lib/marketplace';
import { downloadProduct, formatPrice } from '../lib/payments';
import { renderRichText } from '../lib/richText';
import { cn } from '../lib/cn';
import { getReaderInfo, type ReaderInfo } from '../lib/reader';
import {
  canAccessReader,
  canDownloadPurchasedFile,
  isReadOnlyProduct,
} from '../lib/readerPolicy';

interface ProductPurchase {
  id: string;
  created_at: string | null;
}

interface Lesson {
  id: string;
  section_title: string;
  title: string;
  duration_seconds: number | null;
  is_preview: boolean;
  content: string | null;
  position: number;
}

interface Review {
  id: string;
  rating: number;
  body: string | null;
  created_at: string;
  user_id: string;
  users: { display_name: string | null; photo_url: string | null } | null;
}

const formatDuration = (seconds: number | null) => {
  if (!seconds) return '';
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`;
};

export default function ProductPage() {
  const { id = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  // Signed-in members go back to the app marketplace; guests to the public page.
  const marketHref = auth.currentUser ? '/app/marketplace' : '/marketplace';

  const [uid, setUid] = useState<string | null>(auth.currentUser?.uid ?? null);
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [related, setRelated] = useState<MarketProduct[]>([]);
  const [purchase, setPurchase] = useState<ProductPurchase | null>(null);
  const [readerInfo, setReaderInfo] = useState<ReaderInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const wantsPreview = searchParams.get('preview') === '1';

  useEffect(() => onAuthStateChanged(auth, user => setUid(user?.uid ?? null)), []);

  useEffect(() => {
    if (searchParams.get('cancelled')) {
      toast('Checkout cancelled. You haven\'t been charged.');
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const load = useCallback(async () => {
    if (!supabase || !id) return;
    setLoading(true);
    setMissing(false);
    setReaderInfo(null);

    const data = await fetchProductDetail(id);
    if (!data || (data.status !== 'published' && data.creator_uid !== uid)) {
      setMissing(true);
      setLoading(false);
      return;
    }
    setProduct(data);

    const [lessonRes, reviewRes, relatedRes, purchaseRes, readerRes] = await Promise.all([
      supabase
        .from('product_lessons')
        .select('id, section_title, title, duration_seconds, is_preview, content, position')
        .eq('product_id', data.id)
        .order('position', { ascending: true }),
      supabase
        .from('product_reviews')
        .select('id, rating, body, created_at, user_id, users(display_name, photo_url)')
        .eq('product_id', data.id)
        .order('created_at', { ascending: false })
        .limit(20),
      data.product_type
        ? supabase
            .from('products')
            .select(MARKET_COLUMNS)
            .eq('status', 'published')
            .eq('visibility', 'public')
            .eq('product_type', data.product_type)
            .neq('id', data.id)
            .order('sales_count', { ascending: false })
            .limit(4)
        : Promise.resolve({ data: [] }),
      uid
        ? supabase
            .from('purchases')
            .select('id, created_at')
            .eq('product_id', data.id)
            .eq('buyer_id', uid)
            .eq('status', 'completed')
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // Reader capabilities come from the server so page/download rules stay in one place.
      getReaderInfo(data.id).catch(() => null),
    ]);

    setLessons((lessonRes.data ?? []) as Lesson[]);
    setReviews((reviewRes.data ?? []) as unknown as Review[]);
    setRelated((relatedRes.data ?? []) as MarketProduct[]);
    setPurchase((purchaseRes.data as ProductPurchase | null) ?? null);
    setReaderInfo(readerRes);
    setLoading(false);
  }, [id, uid]);

  useEffect(() => {
    load();
  }, [load]);

  const isOwner = !!product && uid === product.creator_uid;
  const owned = !!purchase;
  const hasAccess = isOwner || owned;
  const readOnly = product ? isReadOnlyProduct(product) : false;
  const isPdf = readerInfo ? readerInfo.isPdf : readOnly;
  // `canDownloadPurchasedFile` keeps owners and buyers of pre-read-only purchases able to download,
  // while a new read-only buyer only gets the in-app reader.
  const canDownload = product ? canDownloadPurchasedFile(product, purchase, uid) : false;
  const canRead = readerInfo
    ? readerInfo.canRead
    : !!product && readOnly && canAccessReader(product, purchase, uid);
  const rating = product ? ratingOf(product) : null;
  const isFree = product?.price_cents === 0;
  const isService = product?.product_type === 'service';
  // The buyer always sees the total charged by checkout, not the seller's list price.
  const buyerPrice = product ? buyerPriceCents(product) : 0;
  const pricingMode = product ? pricingModeOf(product) : 'fixed';
  const hourlyBuyer = product ? buyerHourlyCents(product) : 0;
  const minHours = Math.max(1, Math.round(Number(product?.min_hours) || 1));
  const buyerFee = product && product.fee_payer === 'buyer' ? buyerPrice - sellerDueCents(product) : 0;
  const priceHeading = isService
    ? pricingMode === 'deposit'
      ? 'Deposit due now'
      : pricingMode === 'hourly'
        ? 'Hourly rate'
        : 'Booking'
    : 'Price';
  const priceAmount = pricingMode === 'hourly' ? hourlyBuyer : buyerPrice;
  const previewMode = wantsPreview && isOwner && product?.status !== 'published';

  if (loading) {
    return (
      <div className="mx-auto max-w-[1200px] space-y-6 px-6 py-10" role="status" aria-live="polite" aria-busy="true" aria-label="Loading this product">
        <div className="flex justify-center pb-2">
          <LoadingBot segment="marketplace" size={48} decorative />
        </div>
        <Skeleton className="h-6 w-40" />
        <div className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <Skeleton className="aspect-[16/9] w-full" />
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </div>
          <Skeleton className="h-72 lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (missing || !product) {
    return (
      <div className="mx-auto max-w-[640px] px-6 py-20">
        <EmptyState
          icon={<AlertTriangle size={20} />}
          title="Product not found"
          description="It may have been removed or is not published yet."
          action={
            <Link to={marketHref} className="text-sm font-semibold text-primary hover:underline">
              Back to the market
            </Link>
          }
        />
      </div>
    );
  }

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadProduct(product.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  const whatIncluded = Array.isArray(product.what_included) ? product.what_included.filter(Boolean) : [];

  // A shared link opened in a fresh tab has no history, so fall back to the market.
  const goBack = () => {
    if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
    else navigate(marketHref);
  };

  return (
    <div className="h-full w-full overflow-y-auto custom-scrollbar text-foreground">
      <div className="mx-auto max-w-[1200px] px-6 pb-20 pt-6">
        <button
          type="button"
          onClick={goBack}
          className="mb-6 inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft size={16} /> Back
        </button>

        {previewMode && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
            <span className="flex items-center gap-2">
              <ShieldCheck size={16} className="text-warning" />
              <span className="font-semibold">Draft preview</span>
              <span className="text-muted-foreground">
                Only you can see this page until you publish.
              </span>
            </span>
            <Link to={`/edit/${product.id}`} className="font-semibold text-primary hover:underline">
              Back to editor
            </Link>
          </div>
        )}

        <div className="grid gap-10 lg:grid-cols-12">
          <main className="min-w-0 space-y-10 lg:col-span-8">
            <div className="overflow-hidden rounded-card border border-border bg-muted">
              {product.cover_url ? (
                <img src={product.cover_url} alt={product.title} className="aspect-[16/9] w-full object-cover" />
              ) : (
                <div className="grid aspect-[16/9] w-full place-items-center bg-[linear-gradient(135deg,var(--ds-brand-coral),var(--ds-brand-lilac))]">
                  <Badge variant="neutral" className="bg-black/30 text-white">
                    {typeLabel(product.product_type)}
                  </Badge>
                </div>
              )}
            </div>

            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="primary">{typeLabel(product.product_type)}</Badge>
                {product.status === 'draft' && <Badge variant="warning">Draft</Badge>}
                {product.visibility === 'unlisted' && <Badge variant="neutral">Unlisted</Badge>}
                {owned && <Badge variant="success">In your library</Badge>}
                {isOwner && <Badge variant="info">Your product</Badge>}
                {readerInfo?.isPdf && readOnly && <Badge variant="neutral">Read only in Kith</Badge>}
              </div>
              <h1 className="font-display text-3xl font-extrabold tracking-tight md:text-4xl">
                {product.title}
              </h1>
              {product.tagline && (
                <p className="text-lg leading-relaxed text-muted-foreground">{product.tagline}</p>
              )}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
                <Link
                  to={`/creators/${product.creator_uid}`}
                  className="flex min-w-0 items-center gap-2 font-semibold text-foreground hover:underline"
                >
                  <span className="grid h-7 w-7 place-items-center rounded-full bg-primary/15 text-[10px] font-bold text-primary">
                    {initialsOf(product.creator_name)}
                  </span>
                  <PremiumName
                    name={product.creator_name || 'Creator'}
                    userId={product.creator_uid}
                    className="truncate"
                  />
                  <PremiumMark userId={product.creator_uid} size={10} className="shrink-0" />
                </Link>
                {rating !== null && (
                  <span className="flex items-center gap-1.5">
                    <Star size={15} className="fill-accent text-accent" />
                    <span className="font-semibold text-foreground">{rating.toFixed(1)}</span>
                    <span>({product.rating_count} reviews)</span>
                  </span>
                )}
                {product.sales_count > 0 && <span>{product.sales_count} sold</span>}
              </div>
              {Array.isArray(product.tags) && product.tags.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {product.tags.slice(0, 8).map(tag => (
                    <span
                      key={tag}
                      className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {product.description && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold">About this product</h2>
                <div className="text-[15px] leading-relaxed text-muted-foreground">
                  {renderRichText(product.description)}
                </div>
              </section>
            )}

            {whatIncluded.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold">What&apos;s included</h2>
                <ul className="grid gap-2.5 sm:grid-cols-2">
                  {whatIncluded.map((item, index) => (
                    <li key={`${item}-${index}`} className="flex items-start gap-2.5 text-sm">
                      <Check size={16} className="mt-0.5 shrink-0 text-success" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {(product.product_type === 'course' || lessons.length > 0) && (
              <CurriculumSection lessons={lessons} canWatchAll={hasAccess} />
            )}

            {(product.license || product.refund_policy) && (
              <section className="grid gap-4 sm:grid-cols-2">
                {product.license && (
                  <Card variant="outline" className="space-y-2 p-5">
                    <h2 className="flex items-center gap-2 text-sm font-bold">
                      <FileCheck2 size={16} className="text-primary" /> License
                    </h2>
                    <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
                      {product.license}
                    </p>
                  </Card>
                )}
                {product.refund_policy && (
                  <Card variant="outline" className="space-y-2 p-5">
                    <h2 className="flex items-center gap-2 text-sm font-bold">
                      <ShieldCheck size={16} className="text-primary" /> Refunds
                    </h2>
                    <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
                      {product.refund_policy}
                    </p>
                  </Card>
                )}
              </section>
            )}

            <ReviewsSection
              productId={product.id}
              reviews={reviews}
              uid={uid}
              canReview={owned && !isOwner}
              onSaved={load}
            />

            {related.length > 0 && (
              <section className="space-y-4">
                <h2 className="text-lg font-bold">More like this</h2>
                <div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
                  {related.map(p => (
                    <MarketCard key={p.id} product={p} />
                  ))}
                </div>
              </section>
            )}
          </main>

          <aside className="lg:col-span-4">
            <div className="sticky top-8 space-y-5">
              <Card variant="elevated" className="space-y-6 p-6">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                      {priceHeading}
                    </p>
                    <p className={cn('text-3xl font-extrabold', isFree ? 'text-success' : 'text-foreground')}>
                      {isFree ? 'Free' : formatPrice(priceAmount, product.currency)}
                      {!isFree && pricingMode === 'hourly' && (
                        <span className="ml-1 text-base font-semibold text-muted-foreground">/hr</span>
                      )}
                    </p>
                    {!isFree && pricingMode === 'hourly' && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Minimum {minHours} {minHours === 1 ? 'hour' : 'hours'} ·{' '}
                        {formatPrice(buyerPrice, product.currency)} due now
                        {buyerFee > 0 ? ` (includes ${formatPrice(buyerFee, product.currency)} fee)` : ''}
                      </p>
                    )}
                    {!isFree && pricingMode === 'deposit' && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Scope total {formatPrice(product.price_cents, product.currency)} · balance invoiced on delivery
                      </p>
                    )}
                    {!isFree && pricingMode !== 'hourly' && buyerFee > 0 && (
                      <p className="mt-1 text-xs text-faint">
                        Includes {formatPrice(buyerFee, product.currency)} platform fee
                      </p>
                    )}
                    {!isFree && product.currency === 'NGN' && (
                      <p className="mt-1 text-xs text-faint">Charged in naira</p>
                    )}
                  </div>
                </div>

                {isService && hasAccess ? (
                  <div className="space-y-3">
                    <p className="rounded-control bg-success/10 px-4 py-3 text-sm text-success">
                      {isOwner ? 'This is your service listing.' : 'You have booked this service.'}
                    </p>
                    <Link
                      to="/library"
                      className="block text-center text-sm font-semibold text-primary hover:underline"
                    >
                      Go to your library
                    </Link>
                  </div>
                ) : !isService && (canRead || canDownload) ? (
                  <div className="space-y-2.5">
                    {canRead && (
                      <Link
                        to={`/read/${product.id}`}
                        className="flex w-full items-center justify-center gap-2 rounded-full bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground shadow-glow-primary transition hover:opacity-90"
                      >
                        <BookOpen size={18} />
                        Read in Kith
                      </Link>
                    )}
                    {canDownload && (
                      <Button
                        fullWidth
                        variant={canRead ? 'outline' : 'primary'}
                        size="lg"
                        onClick={handleDownload}
                        loading={downloading}
                        leftIcon={<Download size={18} />}
                      >
                        Download
                      </Button>
                    )}
                    <Link
                      to="/library"
                      className="block text-center text-sm font-semibold text-primary hover:underline"
                    >
                      Go to your library
                    </Link>
                  </div>
                ) : uid ? (
                  <BuyButton
                    kind="product"
                    targetId={product.id}
                    label={
                      isService
                        ? pricingMode === 'deposit'
                          ? 'Pay deposit'
                          : 'Book this service'
                        : isFree
                          ? 'Get for free'
                          : 'Buy now'
                    }
                  />
                ) : (
                  <Link
                    to="/login"
                    className="block rounded-full bg-primary px-6 py-3 text-center text-sm font-semibold text-primary-foreground shadow-glow-primary"
                  >
                    Sign in to {isService ? (pricingMode === 'deposit' ? 'pay the deposit' : 'book it') : isFree ? 'get it' : 'buy'}
                  </Link>
                )}

                <ul className="space-y-3 border-t border-border pt-5 text-sm text-muted-foreground">
                  {isService ? (
                    <>
                      {pricingMode === 'deposit' ? (
                        <Perk>Deposit now, balance invoiced on delivery</Perk>
                      ) : pricingMode === 'hourly' ? (
                        <Perk>Minimum {minHours} {minHours === 1 ? 'hour' : 'hours'} billed now</Perk>
                      ) : (
                        <Perk>Scope agreed after checkout</Perk>
                      )}
                      <Perk>Secure checkout with Paystack</Perk>
                      <Perk>Message the creator any time</Perk>
                    </>
                  ) : (
                    <>
                      <Perk>Instant access after payment</Perk>
                      <Perk>Secure checkout with Paystack</Perk>
                      {isPdf ? (
                        readOnly && !canDownload ? (
                          <Perk>Read in Kith — the original PDF stays private</Perk>
                        ) : readOnly ? (
                          <Perk>Read in Kith · your purchase still includes the downloadable PDF</Perk>
                        ) : (
                          <Perk>Read in Kith or download the PDF from your library</Perk>
                        )
                      ) : (
                        <Perk>Download any time from your library</Perk>
                      )}
                    </>
                  )}
                </ul>
              </Card>

              <Card variant="outline" className="space-y-4 p-5">
                <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                  Sold by
                </p>
                <div className="flex items-center gap-3">
                  <span className="grid h-11 w-11 place-items-center rounded-full bg-primary/15 text-sm font-bold text-primary">
                    {initialsOf(product.creator_name)}
                  </span>
                  <div className="min-w-0">
                    <p className="flex min-w-0 items-center gap-1 font-semibold">
                      <PremiumName
                        name={product.creator_name || 'Creator'}
                        userId={product.creator_uid}
                        className="truncate"
                      />
                      <PremiumMark userId={product.creator_uid} size={10} className="shrink-0" />
                    </p>
                    <p className="text-xs text-muted-foreground">Creator on Kith</p>
                  </div>
                </div>
                <Link
                  to={`/creators/${product.creator_uid}/shop`}
                  className="flex items-center justify-center gap-2 rounded-full border border-border-strong px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  <Store size={16} /> Visit storefront
                  <ArrowUpRight size={14} className="text-muted-foreground" />
                </Link>
              </Card>

              {isOwner && (
                <Link
                  to={`/edit/${product.id}`}
                  className="flex items-center justify-center gap-2 rounded-full border border-border-strong px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-muted"
                >
                  <Edit3 size={16} /> Edit product
                </Link>
              )}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

function Perk({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3">
      <Check size={15} className="shrink-0 text-success" />
      {children}
    </li>
  );
}

function CurriculumSection({ lessons, canWatchAll }: { lessons: Lesson[]; canWatchAll: boolean }) {
  const [openPreview, setOpenPreview] = useState<string | null>(null);

  if (lessons.length === 0) {
    return (
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Curriculum</h2>
        <p className="text-sm text-muted-foreground">No lessons are visible yet.</p>
      </section>
    );
  }

  const sections = lessons.reduce<Record<string, Lesson[]>>((acc, l) => {
    (acc[l.section_title || 'Lessons'] ??= []).push(l);
    return acc;
  }, {});

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-bold">Curriculum</h2>
        <span className="text-sm text-muted-foreground">{lessons.length} lessons</span>
      </div>
      {Object.entries(sections).map(([section, items]) => (
        <div key={section} className="overflow-hidden rounded-card border border-border">
          <div className="bg-muted px-4 py-2.5 text-sm font-semibold">{section}</div>
          <ul className="divide-y divide-border">
            {items.map(l => {
              const open = openPreview === l.id;
              return (
                <li key={l.id} className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => l.is_preview && l.content && setOpenPreview(open ? null : l.id)}
                    className={cn(
                      'flex w-full items-center gap-3 text-left',
                      l.is_preview && l.content ? 'cursor-pointer' : 'cursor-default',
                    )}
                  >
                    {l.is_preview ? (
                      <PlayCircle size={18} className="shrink-0 text-primary" />
                    ) : canWatchAll ? (
                      <PlayCircle size={18} className="shrink-0 text-foreground" />
                    ) : (
                      <Lock size={16} className="shrink-0 text-faint" />
                    )}
                    <span className="flex-1 text-sm">{l.title}</span>
                    {l.is_preview && <Badge variant="info">Preview</Badge>}
                    {l.duration_seconds ? (
                      <span className="text-xs text-muted-foreground">{formatDuration(l.duration_seconds)}</span>
                    ) : null}
                  </button>
                  {open && l.content && (
                    <p className="mt-3 whitespace-pre-line rounded-control bg-muted p-3 text-sm leading-relaxed text-muted-foreground">
                      {l.content}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {!canWatchAll && (
        <p className="text-xs text-faint">Buy the product to unlock the full course. Preview lessons are free.</p>
      )}
    </section>
  );
}

function ReviewsSection({
  productId,
  reviews,
  uid,
  canReview,
  onSaved,
}: {
  productId: string;
  reviews: Review[];
  uid: string | null;
  canReview: boolean;
  onSaved: () => void;
}) {
  const mine = reviews.find(r => r.user_id === uid);
  const [rating, setRating] = useState(mine?.rating ?? 0);
  const [body, setBody] = useState(mine?.body ?? '');
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (!supabase || !uid || rating < 1) return;
    setSaving(true);
    const { error } = await supabase.from('product_reviews').upsert(
      {
        product_id: productId,
        user_id: uid,
        rating,
        body: body.trim() || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'product_id,user_id' },
    );
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success('Thanks for your review');
    onSaved();
  };

  return (
    <section className="space-y-5">
      <h2 className="text-lg font-bold">Reviews</h2>

      {canReview && (
        <Card variant="outline" className="space-y-4 p-5">
          <p className="text-sm font-semibold">{mine ? 'Update your review' : 'Leave a review'}</p>
          <div className="flex gap-1" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map(n => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={rating === n}
                aria-label={`${n} star${n > 1 ? 's' : ''}`}
                onClick={() => setRating(n)}
                className="p-1"
              >
                <Star size={22} className={n <= rating ? 'fill-accent text-accent' : 'text-faint'} />
              </button>
            ))}
          </div>
          <Textarea
            value={body}
            onChange={e => setBody(e.target.value)}
            maxLength={2000}
            placeholder="What did you think?"
            rows={3}
          />
          <div className="flex justify-end">
            <Button onClick={submit} disabled={rating < 1} loading={saving}>
              {mine ? 'Update review' : 'Post review'}
            </Button>
          </div>
        </Card>
      )}

      {reviews.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No reviews yet. Reviews come from people who bought the product.
        </p>
      ) : (
        <ul className="space-y-4">
          {reviews.map(r => (
            <li key={r.id} className="space-y-2 rounded-card border border-border bg-surface p-5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="grid h-8 w-8 place-items-center rounded-full bg-primary/15 text-[11px] font-bold text-primary">
                    {initialsOf(r.users?.display_name ?? null)}
                  </span>
                  <span className="flex min-w-0 items-center gap-1 text-sm font-semibold">
                    <PremiumName
                      name={r.users?.display_name || 'Buyer'}
                      userId={r.user_id}
                      className="truncate"
                    />
                    <PremiumMark userId={r.user_id} size={10} className="shrink-0" />
                  </span>
                </div>
                <div className="flex gap-0.5" aria-label={`${r.rating} out of 5 stars`}>
                  {[1, 2, 3, 4, 5].map(n => (
                    <Star key={n} size={14} className={n <= r.rating ? 'fill-accent text-accent' : 'text-faint'} />
                  ))}
                </div>
              </div>
              {r.body && (
                <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{r.body}</p>
              )}
              <p className="text-xs text-faint">{new Date(r.created_at).toLocaleDateString()}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
