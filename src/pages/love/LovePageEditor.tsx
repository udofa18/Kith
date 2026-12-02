import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  Copy,
  Heart,
  Image as ImageIcon,
  Loader2,
  Rocket,
  Save,
  UploadCloud,
} from 'lucide-react';
import { auth } from '../../firebase';
import { getDownloadURL, ref, uploadBytesResumable } from '../../lib/storage';
import { Badge, Button, Card, Field, Input, Select, Textarea } from '../../components/ui';
import { formatPrice, toMinorUnits } from '../../lib/payments';
import {
  fetchLovePage,
  loveShareUrl,
  LOVE_PAGE_TYPES,
  saveLovePage,
  type LovePage,
  type LovePageInput,
  type LovePageType,
} from '../../lib/love';
import { cn } from '../../lib/cn';

interface FormState {
  title: string;
  story: string;
  pageType: LovePageType;
  occasion: string;
  recipientName: string;
  coverUrl: string;
  target: string;
  deadline: string;
  visibility: 'unlisted' | 'public';
  feePayer: 'seller' | 'buyer';
  allowAnonymous: boolean;
  showContributorNames: boolean;
  allowMessages: boolean;
  allowOverfunding: boolean;
}

const EMPTY_FORM: FormState = {
  title: '',
  story: '',
  pageType: 'goal',
  occasion: '',
  recipientName: '',
  coverUrl: '',
  target: '',
  deadline: '',
  visibility: 'unlisted',
  feePayer: 'buyer',
  allowAnonymous: true,
  showContributorNames: true,
  allowMessages: true,
  allowOverfunding: true,
};

function newPageId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  // The server only accepts UUIDs for page ids; keep the fallback shape identical.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = (Math.random() * 16) | 0;
    const value = character === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function uploadToStorage(file: File, folder: string, uid: string, onProgress: (pct: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const target = ref(null, `${folder}/${uid}/${Date.now()}_${file.name}`);
    const task = uploadBytesResumable(target, file);
    task.on(
      'state_changed',
      snap => onProgress((snap.bytesTransferred / snap.totalBytes) * 100),
      reject,
      async () => resolve(await getDownloadURL(task.snapshot.ref)),
    );
  });
}

function pageToForm(page: LovePage): FormState {
  return {
    title: page.title,
    story: page.story,
    pageType: page.pageType,
    occasion: page.occasion ?? '',
    recipientName: page.recipientName ?? '',
    coverUrl: page.coverUrl ?? '',
    target: page.targetCents ? String(page.targetCents / 100) : '',
    deadline: page.deadline ?? '',
    visibility: page.visibility,
    feePayer: page.feePayer,
    allowAnonymous: page.allowAnonymous,
    showContributorNames: page.showContributorNames,
    allowMessages: page.allowMessages,
    allowOverfunding: page.allowOverfunding,
  };
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-control border border-border p-3 transition-colors hover:border-border-strong">
      <input
        type="checkbox"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 rounded border-border accent-[var(--ds-primary)]"
      />
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

export default function LovePageEditor() {
  const { id: routeId } = useParams();
  const navigate = useNavigate();
  const isNew = !routeId;
  const [pageId] = useState(() => routeId ?? newPageId());
  const [uid, setUid] = useState<string | null>(auth.currentUser?.uid ?? null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [savedStatus, setSavedStatus] = useState<'draft' | 'active' | 'archived'>('draft');
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState<'draft' | 'publish' | 'archive' | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const coverInput = useRef<HTMLInputElement>(null);

  const existing = useQuery({
    queryKey: ['love-page', routeId],
    queryFn: () => fetchLovePage(routeId!),
    enabled: !!routeId,
    retry: 1,
  });

  useEffect(() => {
    const user = auth.currentUser;
    setUid(user?.uid ?? null);
  }, []);

  useEffect(() => {
    if (!existing.data) return;
    if (!existing.data.page.isOwner) {
      toast.error('That page belongs to someone else.');
      navigate('/love', { replace: true });
      return;
    }
    setForm(pageToForm(existing.data.page));
    setSavedStatus(existing.data.page.status);
    setLoading(false);
  }, [existing.data, navigate]);

  useEffect(() => {
    if (existing.error) {
      setError((existing.error as Error).message || 'Could not load this page.');
      setLoading(false);
    }
  }, [existing.error]);

  const set = (patch: Partial<FormState>) => {
    setError(null);
    setForm(previous => ({ ...previous, ...patch }));
  };

  const targetMinor = useMemo(() => {
    if (form.pageType === 'open') return null;
    if (!form.target.trim()) return null;
    try {
      return toMinorUnits(form.target, 'NGN');
    } catch {
      return null;
    }
  }, [form.pageType, form.target]);

  const pickCover = async (file: File | undefined) => {
    if (!file) return;
    if (!uid) {
      toast.error('Sign in again to upload a cover.');
      return;
    }
    setUploading(true);
    setUploadPct(0);
    try {
      const url = await uploadToStorage(file, 'previews', uid, setUploadPct);
      set({ coverUrl: url });
      toast.success('Cover uploaded');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const buildInput = (status: 'draft' | 'active' | 'archived'): LovePageInput => ({
    id: pageId,
    title: form.title.trim(),
    story: form.story.trim(),
    pageType: form.pageType,
    occasion: form.occasion.trim(),
    recipientName: form.recipientName.trim(),
    coverUrl: form.coverUrl,
    targetCents: targetMinor,
    deadline: form.deadline || null,
    status,
    visibility: form.visibility,
    feePayer: form.feePayer,
    allowAnonymous: form.allowAnonymous,
    showContributorNames: form.showContributorNames,
    allowMessages: form.allowMessages,
    allowOverfunding: form.allowOverfunding,
  });

  const save = async (mode: 'draft' | 'publish' | 'archive') => {
    setError(null);
    if (mode !== 'draft') {
      if (!form.title.trim()) return setError('Add a title before publishing.');
      if (!form.coverUrl) return setError('Add a cover image before publishing.');
      if (form.pageType !== 'open' && !(targetMinor && targetMinor > 0)) {
        return setError('Add a target amount, or choose the Open page type.');
      }
      if (form.target.trim() && !targetMinor) return setError('Enter a valid target amount.');
    }
    setSaving(mode);
    try {
      const status = mode === 'publish' ? 'active' : mode === 'archive' ? 'archived' : savedStatus === 'active' ? 'active' : 'draft';
      const page = await saveLovePage(buildInput(status));
      setSavedStatus(page.status);
      toast.success(
        mode === 'publish'
          ? 'Page published — share the link'
          : mode === 'archive'
            ? 'Page archived'
            : status === 'active'
              ? 'Changes saved'
              : 'Draft saved',
      );
      if (mode === 'publish') {
        navigate(`/love/${page.id}`);
      } else if (isNew) {
        navigate(`/love/${page.id}/edit`, { replace: true });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save this page.');
    } finally {
      setSaving(null);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(loveShareUrl(pageId));
      setCopied(true);
      toast.success('Link copied');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-4xl items-center justify-center px-4 py-20">
        <Loader2 size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  const selectedType = LOVE_PAGE_TYPES.find(type => type.id === form.pageType) ?? LOVE_PAGE_TYPES[0]!;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 pb-16 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            to="/love"
            className="inline-flex h-8 items-center gap-1 rounded-control px-2 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft size={14} /> Send Love
          </Link>
          {isNew && (
            <Link
              to="/studio/products/new"
              className="text-[11px] font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Sell a product instead
            </Link>
          )}
          {savedStatus === 'active' && <Badge variant="success" dot>Live</Badge>}
          {savedStatus === 'archived' && <Badge variant="neutral">Archived</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!isNew && (
            <>
              <Link
                to={`/love/${pageId}`}
                className="inline-flex h-9 items-center gap-1.5 rounded-control border border-border px-3 text-xs font-semibold transition-colors hover:border-border-strong hover:bg-muted"
              >
                Preview <ArrowRight size={13} />
              </Link>
              <button
                type="button"
                onClick={copyLink}
                className="inline-flex h-9 items-center gap-1.5 rounded-control border border-border px-3 text-xs font-semibold transition-colors hover:border-border-strong hover:bg-muted"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy link'}
              </button>
            </>
          )}
          <Button variant="outline" size="sm" loading={saving === 'draft'} onClick={() => save('draft')} leftIcon={<Save size={13} />}>
            {savedStatus === 'active' ? 'Save' : 'Save draft'}
          </Button>
          <Button size="sm" loading={saving === 'publish'} onClick={() => save('publish')} leftIcon={<Rocket size={13} />}>
            {savedStatus === 'active' ? 'Save changes' : 'Publish page'}
          </Button>
        </div>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <Card className="p-5">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">1 · What is it for?</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {LOVE_PAGE_TYPES.map(type => {
                const active = form.pageType === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => set({ pageType: type.id })}
                    className={cn(
                      'rounded-control border p-3 text-left transition-colors',
                      active ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{type.label}</span>
                      {active && <Check size={13} className="text-primary" />}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{type.hint}</span>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 space-y-3">
              <Field label="Title" htmlFor="love-title" hint="The first thing someone sees when the link opens.">
                <Input
                  id="love-title"
                  value={form.title}
                  onChange={event => set({ title: event.target.value })}
                  placeholder="Chidi's 30th birthday"
                  maxLength={120}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Occasion label" htmlFor="love-occasion" optional hint="Shown as a small badge.">
                  <Input
                    id="love-occasion"
                    value={form.occasion}
                    onChange={event => set({ occasion: event.target.value })}
                    placeholder={selectedType.occasionPlaceholder}
                    maxLength={80}
                  />
                </Field>
                <Field label="For" htmlFor="love-recipient" optional hint="Who the page is for.">
                  <Input
                    id="love-recipient"
                    value={form.recipientName}
                    onChange={event => set({ recipientName: event.target.value })}
                    placeholder="Chidi"
                    maxLength={100}
                  />
                </Field>
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">2 · Image and story</p>
            <div className="mt-3 flex flex-col gap-4 sm:flex-row">
              <div className="w-full shrink-0 sm:w-56">
                <div className="relative aspect-[4/3] overflow-hidden rounded-control border border-border bg-muted">
                  {form.coverUrl ? (
                    <img src={form.coverUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full place-items-center text-faint">
                      <ImageIcon size={24} />
                    </div>
                  )}
                  {uploading && (
                    <div className="absolute inset-0 grid place-items-center bg-black/45 text-xs font-semibold text-white">
                      {Math.round(uploadPct)}%
                    </div>
                  )}
                </div>
                <input
                  ref={coverInput}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={event => pickCover(event.target.files?.[0])}
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  loading={uploading}
                  onClick={() => coverInput.current?.click()}
                  leftIcon={<UploadCloud size={13} />}
                >
                  {form.coverUrl ? 'Replace cover' : 'Upload cover'}
                </Button>
                <p className="mt-1.5 text-[11px] text-faint">A 4:3 image works best on the share card.</p>
              </div>
              <div className="min-w-0 flex-1">
                <Field label="Story" htmlFor="love-story" optional hint="A short note about why this matters.">
                  <Textarea
                    id="love-story"
                    value={form.story}
                    onChange={event => set({ story: event.target.value })}
                    placeholder="We're putting together a little something for Chidi's 30th. Every gift goes toward the trip he's been planning all year."
                    rows={7}
                    maxLength={5000}
                  />
                </Field>
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">3 · Amount and deadline</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field
                label="Target (₦)"
                htmlFor="love-target"
                optional={form.pageType === 'open'}
                hint={form.pageType === 'open' ? 'Open pages have no target.' : 'What you hope to raise.'}
              >
                <Input
                  id="love-target"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={1}
                  value={form.target}
                  disabled={form.pageType === 'open'}
                  onChange={event => set({ target: event.target.value })}
                  placeholder="250000"
                />
              </Field>
              <Field label="Deadline" htmlFor="love-deadline" optional hint="Shown as days left on the page.">
                <Input
                  id="love-deadline"
                  type="date"
                  value={form.deadline}
                  onChange={event => set({ deadline: event.target.value })}
                />
              </Field>
            </div>
            {targetMinor && (
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <CalendarDays size={12} /> Target {formatPrice(targetMinor, 'NGN')}
              </p>
            )}
          </Card>
        </div>

        <div className="space-y-5">
          <Card className="p-5">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">4 · Settings</p>
            <div className="mt-3 space-y-3">
              <Field label="Who can open it?" htmlFor="love-visibility">
                <Select
                  id="love-visibility"
                  value={form.visibility}
                  onChange={event => set({ visibility: event.target.value === 'public' ? 'public' : 'unlisted' })}
                >
                  <option value="unlisted">Anyone with the link</option>
                  <option value="public">Public (listed later)</option>
                </Select>
              </Field>

              <div>
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">
                  Who pays the platform fee?
                </p>
                <div className="grid gap-2">
                  {[
                    { id: 'buyer' as const, label: 'Givers cover it', hint: 'The full gift reaches you.' },
                    { id: 'seller' as const, label: 'I cover it', hint: 'The fee comes out of what you receive.' },
                  ].map(option => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={form.feePayer === option.id}
                      onClick={() => set({ feePayer: option.id })}
                      className={cn(
                        'rounded-control border p-3 text-left transition-colors',
                        form.feePayer === option.id ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                      )}
                    >
                      <span className="block text-sm font-semibold">{option.label}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span>
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-faint">
                  A giver can still choose to cover the fee on a single gift.
                </p>
              </div>

              <div className="space-y-2">
                <Toggle
                  checked={form.allowAnonymous}
                  onChange={value => set({ allowAnonymous: value })}
                  label="Allow anonymous gifts"
                  hint="Their name stays private, but we keep a receipt contact."
                />
                <Toggle
                  checked={form.showContributorNames}
                  onChange={value => set({ showContributorNames: value })}
                  label="Show contributor names"
                  hint="Turn off to show “Someone” on every gift."
                />
                <Toggle
                  checked={form.allowMessages}
                  onChange={value => set({ allowMessages: value })}
                  label="Allow messages"
                  hint="Givers can leave a note with their gift."
                />
                <Toggle
                  checked={form.allowOverfunding}
                  onChange={value => set({ allowOverfunding: value })}
                  label="Allow overfunding"
                  hint="Keep accepting gifts after the target is reached."
                />
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
              <Heart size={11} className="fill-current text-primary" /> Preview
            </p>
            <div className="mt-3 overflow-hidden rounded-control border border-border">
              <div className="aspect-[4/3] bg-muted">
                {form.coverUrl ? (
                  <img src={form.coverUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="grid h-full place-items-center text-faint">
                    <ImageIcon size={22} />
                  </div>
                )}
              </div>
              <div className="p-3">
                {form.occasion && <p className="text-[9px] font-bold uppercase tracking-[0.16em] text-primary">{form.occasion}</p>}
                <p className="mt-1 font-display text-sm font-bold leading-tight">{form.title || 'Your page title'}</p>
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{form.story || 'Your story appears here.'}</p>
                {targetMinor ? (
                  <p className="mt-2 text-xs font-semibold">{formatPrice(targetMinor, 'NGN')} target</p>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">Open page · no target</p>
                )}
              </div>
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-faint">
              Naira only at launch. Gifts are paid out through your Kith balance.
            </p>
          </Card>

          {savedStatus === 'active' && (
            <Button
              variant="outline"
              size="sm"
              fullWidth
              loading={saving === 'archive'}
              onClick={() => save('archive')}
            >
              Archive page
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-control border border-destructive/25 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <p className="mt-8 text-center text-[11px] text-faint">Inspired by Lauren.</p>
    </div>
  );
}
