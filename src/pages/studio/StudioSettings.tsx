import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Mail,
  Palette,
  Share2,
  Sparkles,
  Store,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { auth, db } from '../../firebase';
import { doc, getDoc } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from '../../lib/storage';
import {
  fetchStorefront,
  saveStorefront,
  checkHandle,
  HANDLE_RE,
  type CreatorStorefront,
  type StorefrontPatch,
} from '../../lib/studio';
import { Button, Field, Input, Skeleton, Textarea } from '../../components/ui';
import { LoadingBot } from '../../components/loading/LoadingBot';
import { cn } from '../../lib/cn';

const ACCENTS = [
  { id: 'coral', label: 'Coral', value: '#ff6b4a' },
  { id: 'amber', label: 'Amber', value: '#ffb65c' },
  { id: 'lilac', label: 'Lilac', value: '#b69cff' },
  { id: 'mint', label: 'Mint', value: '#82e6c8' },
  { id: 'blush', label: 'Blush', value: '#f3a6c9' },
  { id: 'sky', label: 'Sky', value: '#9ad8ff' },
] as const;

const RESPONSE_TIMES = ['Within a day', 'Within 2 days', 'Within 3 days', 'Within a week'];

type HandleState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok' }
  | { status: 'error'; message: string };

interface FormState {
  handle: string;
  headline: string;
  bio: string;
  banner_url: string;
  support_email: string;
  response_time: string;
  accent_color: string;
  refund_policy: string;
  license_terms: string;
  service_terms: string;
}

const EMPTY_FORM: FormState = {
  handle: '',
  headline: '',
  bio: '',
  banner_url: '',
  support_email: '',
  response_time: '',
  accent_color: '',
  refund_policy: '',
  license_terms: '',
  service_terms: '',
};

function toForm(storefront: CreatorStorefront | null | undefined): FormState {
  if (!storefront) return EMPTY_FORM;
  return {
    handle: storefront.handle ?? '',
    headline: storefront.headline ?? '',
    bio: storefront.bio ?? '',
    banner_url: storefront.banner_url ?? '',
    support_email: storefront.support_email ?? '',
    response_time: storefront.response_time ?? '',
    accent_color: storefront.accent_color ?? '',
    refund_policy: storefront.refund_policy ?? '',
    license_terms: storefront.license_terms ?? '',
    service_terms: storefront.service_terms ?? '',
  };
}

export default function StudioSettings() {
  const uid = auth.currentUser?.uid ?? '';
  const queryClient = useQueryClient();
  const bannerInput = useRef<HTMLInputElement | null>(null);
  const id = useId();

  const storefrontQuery = useQuery({
    queryKey: ['storefront', uid],
    queryFn: () => fetchStorefront(uid),
    enabled: !!uid,
    staleTime: 30_000,
  });

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [initial, setInitial] = useState<FormState>(EMPTY_FORM);
  const [handle, setHandle] = useState<HandleState>({ status: 'idle' });
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!storefrontQuery.data) return;
    const next = toForm(storefrontQuery.data);
    setForm(next);
    setInitial(next);
  }, [storefrontQuery.data]);

  // When the row is missing entirely, seed the handle from the profile username so the creator does
  // not have to invent one before saving. The database also seeds a fallback for every member.
  const { data: profile } = useQuery({
    queryKey: ['studio-profile', uid],
    queryFn: async () => {
      const snap = await getDoc(doc(db, 'users', uid));
      return snap.exists() ? (snap.data() as Record<string, any>) : null;
    },
    enabled: !!uid && storefrontQuery.isSuccess && !storefrontQuery.data,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (storefrontQuery.data || !profile) return;
    const candidate = String(profile.username ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    if (!candidate) return;
    const seeded = candidate.slice(0, 30);
    // Seed both the form and its baseline so a first-time creator does not land on a page that
    // already looks edited. A handle the creator has typed always wins.
    setForm(current => (current.handle ? current : { ...current, handle: seeded }));
    setInitial(current => (current.handle ? current : { ...current, handle: seeded }));
  }, [profile, storefrontQuery.data]);

  const handleChanged = form.handle.trim().toLowerCase() !== initial.handle.trim().toLowerCase();
  const handleValid = HANDLE_RE.test(form.handle.trim().toLowerCase());

  useEffect(() => {
    if (!uid || !handleChanged || !handleValid) {
      setHandle({ status: 'idle' });
      return;
    }
    let cancelled = false;
    setHandle({ status: 'checking' });
    const timer = window.setTimeout(() => {
      checkHandle(form.handle, uid)
        .then(result => {
          if (cancelled) return;
          setHandle(
            result.available
              ? { status: 'ok' }
              : { status: 'error', message: result.reason ?? 'That handle is not available.' },
          );
        })
        .catch(() => {
          if (!cancelled) setHandle({ status: 'idle' });
        });
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [form.handle, handleChanged, handleValid, uid]);

  const dirty = useMemo(
    () => (Object.keys(form) as Array<keyof FormState>).some(key => form[key] !== initial[key]),
    [form, initial],
  );

  const emailInvalid =
    form.support_email.trim().length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.support_email.trim());

  const handlePreview = (form.handle || initial.handle || '').trim().toLowerCase();
  const shopPath = handlePreview ? `/creators/${handlePreview}/shop` : `/creators/${uid}/shop`;
  const shopUrl = handlePreview ? `${window.location.origin}${shopPath}` : '';

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm(current => ({ ...current, [key]: value }));

  const uploadBanner = async (file: File) => {
    if (!uid) return;
    if (!file.type.startsWith('image/')) {
      toast.error('Choose an image file');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error('Keep the banner under 8 MB');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const target = ref(null, `avatars/${uid}/storefront_${Date.now()}`);
      await uploadBytes(target, file, { contentType: file.type });
      const url = await getDownloadURL(target);
      set('banner_url', url);
      toast.success('Banner uploaded');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not upload the banner');
    } finally {
      setUploading(false);
    }
  };

  const onBannerChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void uploadBanner(file);
    event.target.value = '';
  };

  const copyLink = async () => {
    if (!shopUrl) return;
    try {
      await navigator.clipboard.writeText(shopUrl);
      setCopied(true);
      toast.success('Shop link copied');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  const save = async () => {
    setError(null);
    const nextHandle = form.handle.trim().toLowerCase();
    if (!HANDLE_RE.test(nextHandle)) {
      setError('Use 3–30 lowercase letters, numbers, hyphens or underscores for your handle.');
      return;
    }
    if (handle.status === 'error') {
      setError(handle.message);
      return;
    }
    if (emailInvalid) {
      setError('Enter a valid support email.');
      return;
    }

    setSaving(true);
    const patch: StorefrontPatch = {
      handle: nextHandle,
      headline: form.headline.trim(),
      bio: form.bio.trim(),
      banner_url: form.banner_url.trim() || null,
      support_email: form.support_email.trim() || null,
      response_time: form.response_time.trim(),
      accent_color: form.accent_color.trim() || null,
      refund_policy: form.refund_policy.trim(),
      license_terms: form.license_terms.trim(),
      service_terms: form.service_terms.trim(),
    };

    try {
      const saved = await saveStorefront(uid, patch);
      const next = toForm(saved);
      setForm(next);
      setInitial(next);
      queryClient.setQueryData(['storefront', uid], saved);
      queryClient.invalidateQueries({ queryKey: ['storefront'] });
      toast.success('Storefront saved');
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not save your storefront';
      setError(
        /does not exist|relation/i.test(message)
          ? 'Storefront settings are not deployed yet. Apply the latest database migration.'
          : /duplicate|unique/i.test(message)
            ? 'That handle is already taken. Try another one.'
            : message,
      );
    } finally {
      setSaving(false);
    }
  };

  if (storefrontQuery.isLoading) {
    return (
      <div className="space-y-4" role="status" aria-live="polite" aria-busy="true" aria-label="Loading your storefront settings">
        <div className="flex justify-center pb-1">
          <LoadingBot segment="studio" size={48} decorative />
        </div>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <Skeleton className="h-40 rounded-panel" />
            <Skeleton className="h-64 rounded-panel" />
            <Skeleton className="h-56 rounded-panel" />
          </div>
          <Skeleton className="h-80 rounded-panel" />
        </div>
      </div>
    );
  }

  if (storefrontQuery.error) {
    return (
      <div className="rounded-panel border border-destructive/30 bg-destructive/5 p-6">
        <p className="text-sm text-destructive">
          {(storefrontQuery.error as Error).message || 'Could not load your storefront settings.'}
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => storefrontQuery.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const accent = form.accent_color || '#ff6b4a';
  const savedHandle = initial.handle;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start">
      <div className="space-y-5">
        {/* Identity */}
        <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-primary/12 text-primary">
              <Store size={17} />
            </span>
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Shop identity</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                Your handle is the link you share. The headline and bio appear on your shop page.
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-4">
            <Field
              label="Shop handle"
              htmlFor={`${id}-handle`}
              error={
                handle.status === 'error'
                  ? handle.message
                  : form.handle.length > 0 && !handleValid
                    ? 'Use 3–30 lowercase letters, numbers, hyphens or underscores.'
                    : undefined
              }
              hint={
                handle.status === 'checking' ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 size={11} className="animate-spin" /> Checking availability…
                  </span>
                ) : handle.status === 'ok' ? (
                  <span className="inline-flex items-center gap-1.5 text-success">
                    <CheckCircle2 size={11} /> This handle is available
                  </span>
                ) : (
                  `${typeof window !== 'undefined' ? window.location.host : 'kith.app'}/creators/${handlePreview || 'your-handle'}/shop`
                )
              }
            >
              <div className="flex items-stretch">
                <span className="grid shrink-0 place-items-center rounded-l-control border border-r-0 border-border bg-muted px-3 text-sm text-muted-foreground">
                  @
                </span>
                <Input
                  id={`${id}-handle`}
                  value={form.handle}
                  onChange={event => set('handle', event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                  placeholder="your-handle"
                  autoComplete="off"
                  spellCheck={false}
                  className={cn('rounded-l-none', handle.status === 'error' && 'border-destructive')}
                  maxLength={30}
                  disabled={saving}
                />
              </div>
            </Field>

            <Field
              label="Headline"
              htmlFor={`${id}-headline`}
              optional
              hint="One line under your name. Keep it specific."
            >
              <Input
                id={`${id}-headline`}
                value={form.headline}
                onChange={event => set('headline', event.target.value)}
                placeholder="Design systems for small teams"
                maxLength={90}
                disabled={saving}
              />
            </Field>

            <Field
              label="Shop bio"
              htmlFor={`${id}-bio`}
              hint={`${form.bio.length}/600 · What you make, who it is for, and why it helps.`}
            >
              <Textarea
                id={`${id}-bio`}
                value={form.bio}
                onChange={event => set('bio', event.target.value)}
                placeholder="I help early-stage teams ship polished products faster with practical templates and guides."
                rows={4}
                maxLength={600}
                disabled={saving}
              />
            </Field>
          </div>
        </section>

        {/* Presentation */}
        <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-lilac/15 text-lilac">
              <ImageIcon size={17} />
            </span>
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Banner & colour</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                A wide banner sets the tone at the top of your shop.
              </p>
            </div>
          </div>

          <div className="mt-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Banner</p>
            <div className="mt-2 overflow-hidden rounded-card border border-border bg-muted">
              {form.banner_url ? (
                <img
                  src={form.banner_url}
                  alt="Shop banner preview"
                  className="aspect-[3/1] w-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div
                  className="flex aspect-[3/1] w-full items-center justify-center"
                  style={{ background: `linear-gradient(135deg, ${accent}22, ${accent}08)` }}
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                    <ImageIcon size={14} /> No banner yet
                  </span>
                </div>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                ref={bannerInput}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={onBannerChange}
                aria-label="Upload shop banner"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => bannerInput.current?.click()}
                loading={uploading}
                leftIcon={uploading ? undefined : <UploadCloud size={14} />}
                disabled={saving}
              >
                {form.banner_url ? 'Replace banner' : 'Upload banner'}
              </Button>
              {form.banner_url && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => set('banner_url', '')}
                  leftIcon={<Trash2 size={13} />}
                  disabled={saving || uploading}
                >
                  Remove
                </Button>
              )}
              <span className="text-[10px] text-faint">3:1 image · up to 8 MB</span>
            </div>
            <div className="mt-3">
              <Field label="Or paste an image URL" htmlFor={`${id}-banner-url`} optional>
                <Input
                  id={`${id}-banner-url`}
                  value={form.banner_url}
                  onChange={event => set('banner_url', event.target.value)}
                  placeholder="https://…"
                  inputMode="url"
                  disabled={saving}
                />
              </Field>
            </div>
          </div>

          <div className="mt-4">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
              <Palette size={12} /> Accent colour
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {ACCENTS.map(colour => {
                const selected = form.accent_color.toLowerCase() === colour.value;
                return (
                  <button
                    key={colour.id}
                    type="button"
                    aria-label={colour.label}
                    aria-pressed={selected}
                    onClick={() => set('accent_color', selected ? '' : colour.value)}
                    className={cn(
                      'grid h-8 w-8 place-items-center rounded-full border-2 transition-transform focus:outline-none focus-visible:ring-4 focus-visible:ring-primary/20',
                      selected ? 'scale-105 border-foreground' : 'border-transparent hover:scale-105',
                    )}
                    style={{ background: colour.value }}
                  >
                    {selected && <Check size={14} className="text-[#0e0b13]" strokeWidth={3} />}
                  </button>
                );
              })}
              {form.accent_color && (
                <button
                  type="button"
                  onClick={() => set('accent_color', '')}
                  className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                >
                  Reset
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Support */}
        <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-mint/15 text-mint">
              <Mail size={17} />
            </span>
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Buyer support</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                Where buyers go with a question. Shown on your shop and receipts.
              </p>
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field
              label="Support email"
              htmlFor={`${id}-email`}
              error={emailInvalid ? 'Enter a valid email address.' : undefined}
              hint="Defaults to your account email if left blank."
            >
              <Input
                id={`${id}-email`}
                type="email"
                value={form.support_email}
                onChange={event => set('support_email', event.target.value)}
                placeholder="hello@yourstudio.com"
                autoComplete="email"
                disabled={saving}
              />
            </Field>
            <Field label="Typical response" htmlFor={`${id}-response`} optional>
              <Input
                id={`${id}-response`}
                value={form.response_time}
                onChange={event => set('response_time', event.target.value)}
                placeholder="Within a day"
                list={`${id}-response-options`}
                maxLength={40}
                disabled={saving}
              />
              <datalist id={`${id}-response-options`}>
                {RESPONSE_TIMES.map(option => (
                  <option key={option} value={option} />
                ))}
              </datalist>
            </Field>
          </div>
        </section>

        {/* Policies */}
        <section className="rounded-panel border border-border bg-surface p-5 shadow-soft">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-control bg-amber/15 text-amber">
              <Sparkles size={17} />
            </span>
            <div>
              <h2 className="font-display text-sm font-bold tracking-[-0.02em]">Policies</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                Clear terms prevent disputes. These appear on your shop page and product pages.
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-4">
            <Field
              label="Refund policy"
              htmlFor={`${id}-refund`}
              hint="When you accept refunds, how long buyers have, and what is excluded."
            >
              <Textarea
                id={`${id}-refund`}
                value={form.refund_policy}
                onChange={event => set('refund_policy', event.target.value)}
                placeholder="Digital products are non-refundable once downloaded. If something is broken, message me within 7 days and I will make it right."
                rows={3}
                maxLength={800}
                disabled={saving}
              />
            </Field>
            <Field
              label="Licence terms"
              htmlFor={`${id}-licence`}
              hint="What buyers can do with the files: personal use, client work, resale."
            >
              <Textarea
                id={`${id}-licence`}
                value={form.license_terms}
                onChange={event => set('license_terms', event.target.value)}
                placeholder="Single-seat licence for personal and client projects. Reselling or redistributing the source files is not allowed."
                rows={3}
                maxLength={800}
                disabled={saving}
              />
            </Field>
            <Field
              label="Service terms"
              htmlFor={`${id}-service`}
              optional
              hint="For services: scope, revisions and turnaround."
            >
              <Textarea
                id={`${id}-service`}
                value={form.service_terms}
                onChange={event => set('service_terms', event.target.value)}
                placeholder="One discovery call, two revision rounds, delivery within 10 working days."
                rows={2}
                maxLength={800}
                disabled={saving}
              />
            </Field>
          </div>
        </section>

        {error && (
          <p
            role="alert"
            className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        <div className="sticky bottom-4 z-20 flex flex-wrap items-center gap-2 rounded-panel border border-border bg-surface/95 px-4 py-3 shadow-soft backdrop-blur">
          <span className="text-[11px] text-muted-foreground">
            {dirty ? 'You have unsaved changes.' : 'Everything is saved.'}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setForm(initial);
                setError(null);
              }}
              disabled={!dirty || saving}
            >
              Discard
            </Button>
            <Button
              size="sm"
              onClick={save}
              loading={saving}
              disabled={!dirty || uploading || handle.status === 'checking'}
            >
              Save storefront
            </Button>
          </div>
        </div>
      </div>

      {/* Live preview */}
      <aside className="space-y-4 lg:sticky lg:top-4">
        <section className="overflow-hidden rounded-panel border border-border bg-surface shadow-soft">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
              Live preview
            </p>
            {shopUrl && (
              <Link
                to={shopPath}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline"
              >
                Open <ExternalLink size={11} />
              </Link>
            )}
          </div>

          <div
            className="relative aspect-[3/1] w-full overflow-hidden"
            style={{ background: `linear-gradient(135deg, ${accent}33, ${accent}0d)` }}
          >
            {form.banner_url ? (
              <img
                src={form.banner_url}
                alt=""
                className="h-full w-full object-cover"
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="flex h-full items-end p-3">
                <span className="rounded-pill bg-background/70 px-2 py-0.5 font-mono text-[10px] font-semibold text-foreground/80 backdrop-blur">
                  @{handlePreview || 'your-handle'}
                </span>
              </div>
            )}
          </div>

          <div className="p-4">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: accent }}>
              Creator shop
            </p>
            <p className="mt-1 font-display text-lg font-bold leading-tight tracking-[-0.03em]">
              {form.headline.trim() || 'Your shop headline'}
            </p>
            <p className="mt-2 whitespace-pre-line text-[13px] leading-relaxed text-muted-foreground">
              {form.bio.trim() ||
                'Your bio tells buyers what you make, who it is for, and what they get when they buy.'}
            </p>

            {form.support_email.trim() && (
              <p className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Mail size={12} /> {form.support_email.trim()}
                {form.response_time.trim() && <span className="text-faint">· {form.response_time.trim()}</span>}
              </p>
            )}

            {form.refund_policy.trim() && (
              <div className="mt-3 rounded-control border border-border bg-muted/30 px-3 py-2">
                <p className="text-[9px] font-bold uppercase tracking-[0.14em] text-faint">Refunds</p>
                <p className="mt-1 whitespace-pre-line text-[11px] leading-relaxed text-muted-foreground">
                  {form.refund_policy.trim()}
                </p>
              </div>
            )}
          </div>
        </section>

        <section className="rounded-panel border border-border bg-surface p-4 shadow-soft">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
            <Share2 size={12} /> Share your shop
          </p>
          <div className="mt-2 flex items-center gap-1.5 rounded-control border border-border bg-muted/40 px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/80">
              {shopUrl || 'Add a handle to get your link'}
            </span>
            <button
              type="button"
              onClick={copyLink}
              disabled={!shopUrl}
              className="inline-flex shrink-0 items-center gap-1 rounded-[8px] px-2 py-1 text-[10px] font-bold text-primary transition-colors hover:bg-primary/10 disabled:opacity-40"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-faint">
            Your handle is public. It also resolves old @username profile links.
          </p>
        </section>

        {savedHandle && savedHandle !== handlePreview && (
          <p className="rounded-control border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] leading-relaxed text-warning">
            Saving changes the shop handle from <span className="font-mono">@{savedHandle}</span> to{' '}
            <span className="font-mono">@{handlePreview}</span>. Old handle links stop working.
          </p>
        )}

        <Link
          to="/studio/products"
          className="flex items-center justify-between gap-2 rounded-panel border border-border bg-surface px-4 py-3 text-xs font-semibold text-foreground shadow-soft transition-colors hover:bg-muted/40"
        >
          Next: add a listing
          <ArrowUpRight size={14} className="text-primary" />
        </Link>
      </aside>
    </div>
  );
}
