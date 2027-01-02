import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { onAuthStateChanged } from 'firebase/auth';
import { toast } from 'react-hot-toast';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  UploadCloud,
  Wallet,
} from 'lucide-react';
import { auth } from '../firebase';
import { getDownloadURL, ref, uploadBytesResumable } from '../lib/storage';
import { generateProductDescription } from '../services/geminiService';
import { Badge, Button, Card, Dialog, EmptyState, Field, Input, Skeleton, Textarea } from '../components/ui';
import RichComposer from '../components/ui/RichComposer';
import { LoadingBot } from '../components/loading/LoadingBot';
import { makeProductSlug, PRODUCT_FAMILIES, PRODUCT_TYPES, PRODUCT_TYPE_META } from '../lib/marketplace';
import {
  loadLessons,
  loadProductFile,
  loadProductForEdit,
  saveProductRecord,
  syncLessons,
  syncProductFile,
  type LessonInput,
} from '../lib/productSync';
import { formatPrice, PAYMENT_CURRENCY, PLATFORM_FEE_PERCENT, computePlatformFeeCents, toMinorUnits, type CheckoutCurrency } from '../lib/payments';
import { deleteStudioProduct } from '../lib/studio';
import { requireVerifiedEmail } from '../features/auth/verification';
import PublishChecklist, { type PublishCheckItem } from '../features/studio/PublishChecklist';
import { cn } from '../lib/cn';
import { notifyProductBackInStock, notifyProductPriceDrop } from '../lib/emailClient';
import {
  defaultDeliveryModeForUpload,
  deliveryModeOf,
  isPdfFile,
  type DeliveryMode,
} from '../lib/readerPolicy';
import { prepareReaderPdf, validateReaderPdf } from '../lib/reader';

const STEPS = ['Details', 'Delivery', 'Curriculum', 'Price & publish'] as const;
const TYPES = PRODUCT_TYPES.filter(t => t.id !== 'all');
const DRAFT_PREFIX = 'kith:product-draft:';

type EditorStatus = 'draft' | 'published' | 'paused' | 'archived';

interface FormState {
  title: string;
  tagline: string;
  productType: string;
  description: string;
  tags: string;
  whatIncluded: string;
  license: string;
  refundPolicy: string;
  fileUrl: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  /** PDFs default to reading in Kith; non-PDF files always download. */
  deliveryMode: DeliveryMode;
  previewImage: string;
  price: string;
  currency: CheckoutCurrency;
  feePayer: 'seller' | 'buyer';
  /** Service pricing. Ignored for non-service listings. */
  pricingMode: 'fixed' | 'deposit' | 'hourly';
  depositKind: 'percent' | 'amount';
  depositPercent: string;
  depositAmount: string;
  minHours: string;
  visibility: 'public' | 'unlisted';
  slug: string;
}

interface LessonDraft {
  key: string;
  id?: string;
  section_title: string;
  title: string;
  content: string;
  duration_minutes: string;
  is_preview: boolean;
}

const emptyForm: FormState = {
  title: '',
  tagline: '',
  productType: '',
  description: '',
  tags: '',
  whatIncluded: '',
  license: '',
  refundPolicy: '',
  fileUrl: '',
  fileName: '',
  fileSize: 0,
  fileType: '',
  deliveryMode: 'download',
  previewImage: '',
  price: '',
  currency: PAYMENT_CURRENCY,
  feePayer: 'seller',
  pricingMode: 'fixed',
  depositKind: 'percent',
  depositPercent: '50',
  depositAmount: '',
  minHours: '1',
  visibility: 'public',
  slug: '',
};

const newLesson = (section = 'Introduction'): LessonDraft => ({
  key: Math.random().toString(36).slice(2),
  section_title: section,
  title: '',
  content: '',
  duration_minutes: '',
  is_preview: false,
});

const newProductId = () => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `p_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const fileNameFromPath = (url: string) => {
  const marker = url.match(/^supabase:\/\/([^/]+)\/(.+)$/);
  const publicUrl = url.match(/\/storage\/v1\/object\/public\/[^/]+\/([^?]+)/);
  const firebase = url.match(/\/o\/([^?]+)/);
  const path = marker
    ? marker[2]
    : publicUrl
      ? decodeURIComponent(publicUrl[1])
      : firebase
        ? decodeURIComponent(firebase[1])
        : '';
  return path.split('/').pop()?.replace(/^\d+_/, '') ?? '';
};

const formatBytes = (bytes: number) => {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

interface StoredDraft {
  form?: Partial<FormState>;
  lessons?: LessonDraft[];
  step?: number;
  savedAt?: number;
}

/** Reads a local draft. A broken draft is never worth blocking the editor for. */
function readDraft(key: string): StoredDraft | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    return parsed?.form ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Everything a creator can edit, in a stable order. Used to tell a real unsaved edit apart from the
 * copy autosave leaves behind, so opening a saved listing never shows a bogus "restored" toast.
 */
function contentSignature(form: FormState, lessons: LessonDraft[]): string {
  const normalise = (value: unknown) => String(value ?? '').trim();
  const fields = Object.keys(form)
    .sort()
    .map(key => {
      const value = form[key as keyof FormState];
      if (key === 'price' || key === 'fileSize') return `${key}=${Number(value || 0)}`;
      // Tags and included items are typed as free text but stored as lists.
      if (key === 'tags') return `${key}=${form.tags.split(',').map(t => t.trim()).filter(Boolean).join(',')}`;
      if (key === 'whatIncluded') return `${key}=${form.whatIncluded.split('\n').map(t => t.trim()).filter(Boolean).join('\n')}`;
      return `${key}=${normalise(value)}`;
    });
  const curriculum = lessons.map(l =>
    [l.section_title, l.title, l.content]
      .map(normalise)
      .concat(String(Number(l.duration_minutes || 0)), l.is_preview ? '1' : '0')
      .join('\u0001'),
  );
  return JSON.stringify({ fields, curriculum });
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

export default function ProductEditor() {
  const { id: pathId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const routeId = pathId ?? searchParams.get('edit') ?? undefined;
  const navigate = useNavigate();
  const requestedStep = (() => {
    const raw = searchParams.get('step');
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < STEPS.length ? parsed : null;
  })();
  const requestedStepRef = useRef(requestedStep);
  const [uid, setUid] = useState<string | null>(auth.currentUser?.uid ?? null);
  const [authReady, setAuthReady] = useState(!!auth.currentUser);
  const queryClient = useQueryClient();

  const draftParam = searchParams.get('draft');
  // Every new listing gets its own draft slot. The id lives in the URL so a refresh keeps the
  // same slot, and starting a second product can never restore the first one's work.
  const [newDraftId] = useState(() => {
    if (routeId) return '';
    if (draftParam) return draftParam;
    // A new listing always starts in a fresh slot. The old shared "new" slot is deliberately
    // ignored here: it made every new listing restore the same abandoned draft.
    return `new-${newProductId()}`;
  });
  const [typeChosen, setTypeChosen] = useState(!!routeId);

  const [step, setStep] = useState(0);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [lessons, setLessons] = useState<LessonDraft[]>([]);
  const [originalLessonIds, setOriginalLessonIds] = useState<string[]>([]);
  const [productId, setProductId] = useState<string | null>(null);
  const [status, setStatus] = useState<EditorStatus | null>(null);
  const [loading, setLoading] = useState(!!routeId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<null | 'draft' | 'publish' | 'keep'>(null);
  const [confirmDeleteDraft, setConfirmDeleteDraft] = useState(false);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<null | 'file' | 'cover'>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [aiBusy, setAiBusy] = useState(false);
  const [autosaved, setAutosaved] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);

  // Checklist links open the exact step that needs attention. The URL wins over a restored draft
  // step, so "Finish" always lands on the field the creator was asked to fix.
  useEffect(() => {
    requestedStepRef.current = requestedStep;
    if (!loading && requestedStep !== null) setStep(requestedStep);
  }, [requestedStep, loading]);

  const fileInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const skipReload = useRef<string | null>(null);
  const restored = useRef(false);
  /** File URL whose PDF has already been inspected; cleared whenever the file is replaced. */
  const validatedReaderRef = useRef<string | null>(null);
  const lastSaved = useRef<string>('');
  const originalStatus = useRef<EditorStatus | null>(null);
  const originalPriceCents = useRef<number | null>(null);
  const isEdit = !!routeId;
  const isPublished = status === 'published';
  const isService = form.productType === 'service';
  const draftKey = `${DRAFT_PREFIX}${routeId ?? newDraftId}`;
  const hasUnsavedNewContent =
    !isEdit &&
    (!!form.title.trim() ||
      !!form.description.trim() ||
      !!form.productType ||
      lessons.some(l => l.title.trim() || l.content.trim()));
  // Courses and video are sold as a curriculum. Any other type only shows the curriculum step
  // when the creator has actually added lessons, so a template never sees an empty lesson editor.
  const isCurriculumType = form.productType === 'course' || form.productType === 'video';
  const showCurriculum = isCurriculumType || lessons.some(l => l.title.trim() || l.content.trim());
  const visibleSteps = useMemo(
    () => [
      { index: 0, label: STEPS[0] },
      { index: 1, label: STEPS[1] },
      ...(showCurriculum ? [{ index: 2, label: STEPS[2] }] : []),
      { index: 3, label: STEPS[3] },
    ],
    [showCurriculum],
  );
  const firstStepIndex = visibleSteps[0]!.index;
  const lastStepIndex = visibleSteps[visibleSteps.length - 1]!.index;
  const nextStepIndex = (from: number) => visibleSteps.find(s => s.index > from)?.index ?? from;
  const prevStepIndex = (from: number) => [...visibleSteps].reverse().find(s => s.index < from)?.index ?? from;

  useEffect(() => {
    return onAuthStateChanged(auth, user => {
      setUid(user?.uid ?? null);
      setAuthReady(true);
    });
  }, []);

  // Put a new listing's draft id in the URL so a refresh resumes the same slot instead of
  // starting over. The step param, when present, is preserved.
  useEffect(() => {
    if (routeId || draftParam) return;
    const params = new URLSearchParams(searchParams);
    params.set('draft', newDraftId);
    navigate(`/studio/products/new?${params.toString()}`, { replace: true });
  }, [routeId, draftParam, newDraftId, navigate, searchParams]);

  // Changing away from a course/video type hides the curriculum step. Never leave the form on a
  // step that is no longer part of the flow.
  useEffect(() => {
    if (!showCurriculum && step === 2) setStep(3);
  }, [showCurriculum, step]);

  useEffect(() => {
    if (!routeId || !authReady) return;
    if (!uid) {
      setLoadError('Sign in to edit this product.');
      setLoading(false);
      return;
    }
    if (skipReload.current === routeId) {
      skipReload.current = null;
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const data = await loadProductForEdit(routeId);
        if (cancelled) return;
        if (!data || data.creator_uid !== uid) {
          setLoadError("You can't edit this product, or it doesn't exist.");
          return;
        }
        setProductId(data.id);
        const loadedStatus: EditorStatus =
          data.status === 'published' || data.status === 'paused' || data.status === 'archived'
            ? data.status
            : 'draft';
        setStatus(loadedStatus);
        originalStatus.current = loadedStatus;
        originalPriceCents.current = Number.isFinite(Number(data.price_cents)) ? Number(data.price_cents) : 0;

        const rows = await loadLessons(data.id);
        const file = await loadProductFile(data.id);
        if (cancelled) return;

        const loadedIsPdf = isPdfFile(file?.file_name, file?.mime_type);
        const loadedDeliveryMode: DeliveryMode = loadedIsPdf
          ? deliveryModeOf(data)
          : 'download';
        const serverForm: FormState = {
          title: data.title ?? '',
          tagline: data.tagline ?? '',
          // Legacy listings can carry a type the editor no longer offers; keep the form valid.
          productType: TYPES.some(t => t.id === data.product_type) ? (data.product_type as string) : 'other',
          description: data.description ?? '',
          tags: Array.isArray(data.tags) ? data.tags.join(', ') : '',
          whatIncluded: Array.isArray(data.what_included) ? data.what_included.join('\n') : '',
          license: data.license ?? '',
          refundPolicy: data.refund_policy ?? '',
          fileUrl: file?.storage_path ?? '',
          fileName: file?.file_name ?? '',
          fileSize: file?.size_bytes ?? 0,
          fileType: file?.mime_type ?? '',
          deliveryMode: loadedDeliveryMode,
          previewImage: data.cover_url ?? '',
          price: data.price_cents > 0 ? String(data.price_cents / 100) : '',
          currency: data.currency === 'USD' ? 'USD' : 'NGN',
          feePayer: data.fee_payer === 'buyer' ? 'buyer' : 'seller',
          pricingMode:
            data.product_type === 'service' && (data.pricing_mode === 'deposit' || data.pricing_mode === 'hourly')
              ? data.pricing_mode
              : 'fixed',
          depositKind: data.deposit_amount_cents && data.deposit_amount_cents > 0 ? 'amount' : 'percent',
          depositPercent: data.deposit_percent ? String(data.deposit_percent) : '50',
          depositAmount:
            data.deposit_amount_cents && data.deposit_amount_cents > 0
              ? String(data.deposit_amount_cents / 100)
              : '',
          minHours: data.min_hours ? String(data.min_hours) : '1',
          visibility: data.visibility === 'unlisted' ? 'unlisted' : 'public',
          slug: data.slug ?? '',
        };
        // A listing already saved as read-only has a readable PDF; no need to re-validate it.
        validatedReaderRef.current =
          loadedIsPdf && loadedDeliveryMode === 'read_only' && serverForm.fileUrl
            ? serverForm.fileUrl
            : null;
        const serverLessons: LessonDraft[] = rows.map(r => ({
          key: r.id,
          id: r.id,
          section_title: r.section_title,
          title: r.title,
          content: r.content ?? '',
          duration_minutes: r.duration_seconds ? String(Math.round(r.duration_seconds / 60)) : '',
          is_preview: r.is_preview,
        }));

        // Autosave covers edits too. Hand the local copy back only when it differs from the saved
        // listing and is not clearly older than it, so reopening a saved listing stays quiet.
        const stored = readDraft(draftKey);
        const storedForm: FormState | null = stored?.form ? { ...serverForm, ...stored.form } : null;
        const storedLessons = stored?.lessons ?? serverLessons;
        const savedAt = Date.parse(data.updated_at ?? '') || 0;
        // A minute of slack absorbs clock skew between this device and the database.
        const notStale = (stored?.savedAt ?? Date.now()) > savedAt - 60_000;
        const restore = !!storedForm
          && notStale
          && contentSignature(storedForm, storedLessons) !== contentSignature(serverForm, serverLessons);

        if (storedForm && restore) {
          setForm(storedForm);
          setLessons(storedLessons);
          setRestoredDraft(true);
          if (requestedStepRef.current === null && typeof stored?.step === 'number' && stored.step >= 0 && stored.step < STEPS.length) {
            setStep(stored.step);
          }
          toast('Restored unsaved changes', { icon: '↩️' });
        } else {
          localStorage.removeItem(draftKey);
          lastSaved.current = contentSignature(serverForm, serverLessons);
          setForm(serverForm);
          setLessons(serverLessons);
        }
        setOriginalLessonIds(rows.map(r => r.id));
      } catch {
        if (!cancelled) setLoadError('We could not load this product.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [routeId, uid, authReady]);

  // A new listing keeps a local draft so a refresh or a lost connection never costs the work.
  useEffect(() => {
    if (routeId || !authReady || restored.current) return;
    restored.current = true;
    const parsed = readDraft(draftKey);
    if (!parsed?.form) return;
    setForm(prev => ({ ...prev, ...parsed.form }));
    if (parsed.form.productType) setTypeChosen(true);
    if (Array.isArray(parsed.lessons)) setLessons(parsed.lessons);
    if (requestedStepRef.current === null && typeof parsed.step === 'number' && parsed.step >= 0 && parsed.step < STEPS.length) setStep(parsed.step);
    setRestoredDraft(true);
    toast('Draft restored', { icon: '↩️' });
  }, [routeId, authReady, draftKey]);

  useEffect(() => {
    if (loading || loadError) return;
    if (routeId && !productId) return;
    const signature = contentSignature(form, lessons);
    const timer = setTimeout(() => {
      try {
        // Nothing has changed since the last successful save, so there is no draft to keep.
        const untouchedNew = !routeId && signature === contentSignature(emptyForm, []);
        if (signature === lastSaved.current || untouchedNew) {
          localStorage.removeItem(draftKey);
          return;
        }
        localStorage.setItem(draftKey, JSON.stringify({ form, lessons, step, savedAt: Date.now() }));
        setAutosaved(true);
      } catch {
        // Storage can be full or blocked; the editor still works without it.
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [form, lessons, step, loading, loadError, draftKey, routeId, productId]);

  const set = (patch: Partial<FormState>) => {
    setStepError(null);
    setForm(prev => ({ ...prev, ...patch }));
  };

  const priceMinor = Math.round(Number(form.price || 0) * 100);
  const isFree = !(priceMinor > 0);
  const servicePricingMode = isService ? form.pricingMode : 'fixed';
  const depositPercentValue = Math.min(100, Math.max(1, Math.round(Number(form.depositPercent || 0) || 50)));
  const depositAmountMinor = Math.max(0, Math.round(Number(form.depositAmount || 0) * 100));
  const minHoursValue = Math.max(1, Math.round(Number(form.minHours || 0) || 1));
  // What is collected now. Deposit and hourly services charge less than the full scope here; the
  // fee follows the amount actually collected, matching the server.
  const dueListMinor =
    servicePricingMode === 'deposit'
      ? depositAmountMinor > 0
        ? Math.min(depositAmountMinor, priceMinor)
        : Math.floor((priceMinor * depositPercentValue + 50) / 100)
      : servicePricingMode === 'hourly'
        ? priceMinor * minHoursValue
        : priceMinor;
  const feeMinor = computePlatformFeeCents(dueListMinor);
  const buyerPaysFee = form.feePayer === 'buyer';
  const buyerTotalMinor = isFree ? 0 : buyerPaysFee ? dueListMinor + feeMinor : dueListMinor;
  const sellerNetMinor = isFree ? 0 : buyerPaysFee ? dueListMinor : dueListMinor - feeMinor;
  const currencySymbol = form.currency === 'NGN' ? '₦' : '$';
  const priceFieldLabel = !isService
    ? `Price (${currencySymbol})`
    : servicePricingMode === 'hourly'
      ? `Hourly rate (${currencySymbol}/hr)`
      : servicePricingMode === 'deposit'
        ? `Total scope (${currencySymbol})`
        : `Total (${currencySymbol})`;
  const whatIncluded = form.whatIncluded
    .split('\n')
    .map(item => item.trim())
    .filter(Boolean)
    .slice(0, 12);
  const chosenType = TYPES.find(type => type.id === form.productType);
  const chosenTypeMeta = PRODUCT_TYPE_META[form.productType];

  const editorChecklist: PublishCheckItem[] = [
    {
      key: 'title',
      label: 'Give the listing a clear title',
      hint: 'Buyers see this first in search and on cards.',
      done: !!form.title.trim(),
      step: 0,
    },
    {
      key: 'description',
      label: 'Describe what buyers get',
      hint: 'A short, specific description converts better than a vague one.',
      done: !!form.description.trim(),
      step: 0,
    },
    {
      key: 'cover',
      label: 'Add a cover image',
      hint: 'Use a 4:3 image with the title readable at card size.',
      done: !!form.previewImage.trim(),
      step: 1,
    },
    {
      key: 'included',
      label: "List what's included",
      hint: 'Break the offer into 3–6 concrete items.',
      done: whatIncluded.length > 0,
      step: 0,
      required: false,
    },
    {
      key: 'price',
      label: 'Price in naira',
      hint: 'Free is fine. Paid listings are charged in naira at checkout.',
      done: isFree || form.currency === 'NGN',
      step: 3,
      required: false,
    },
    {
      key: 'refund',
      label: 'Explain your refund policy',
      hint: 'This appears on your shop page and reduces support questions.',
      done: !!form.refundPolicy.trim(),
      step: 3,
      required: false,
    },
  ];

  const validateStep = (s: number): string | null => {
    if (s === 0) {
      if (!form.title.trim()) return 'Give your product a title.';
      if (!form.productType) return 'Choose a product type.';
    }
    return null;
  };

  const goTo = (next: number) => {
    if (next > step) {
      const err = validateStep(step);
      if (err) return setStepError(err);
    }
    setStepError(null);
    setStep(next);
  };

  // Always return to the listings page. Using history here could bounce between the editor and
  // the product page after publishing, so the creator could never get back to the studio.
  const goBack = () => {
    navigate('/studio/products');
  };

  /** Throw away the local autosave copy so the editor starts clean. */
  const discardDraft = () => {
    try {
      localStorage.removeItem(draftKey);
      // Older builds used one shared slot for every new listing; clear it too.
      localStorage.removeItem(`${DRAFT_PREFIX}new`);
    } catch {
      // Storage can be blocked; clearing state below still works for this session.
    }
    setRestoredDraft(false);
    if (routeId) {
      // Reload the saved listing so the server copy replaces the restored local changes.
      window.location.reload();
      return;
    }
    setForm(emptyForm);
    setLessons([]);
    setOriginalLessonIds([]);
    setProductId(null);
    setStatus(null);
    setTypeChosen(false);
    setStep(0);
    setStepError(null);
    setAutosaved(false);
    validatedReaderRef.current = null;
    lastSaved.current = '';
    if (searchParams.has('draft')) {
      const next = new URLSearchParams(searchParams);
      next.delete('draft');
      setSearchParams(next, { replace: true });
    }
    toast.success('Draft discarded');
  };

  /** Deletes a saved draft listing entirely. Published listings must be deleted from Studio. */
  const deleteDraft = async () => {
    if (!routeId) return;
    setDeletingDraft(true);
    try {
      await deleteStudioProduct(routeId);
      try {
        localStorage.removeItem(draftKey);
      } catch {
        // Storage can be blocked; the listing is deleted either way.
      }
      void queryClient.invalidateQueries({ queryKey: ['studio-products'] });
      toast.success('Draft deleted');
      navigate('/studio/products', { replace: true });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not delete this draft');
      setConfirmDeleteDraft(false);
    } finally {
      setDeletingDraft(false);
    }
  };

  const pickFile = async (file: File | undefined, kind: 'file' | 'cover') => {
    if (!file || !uid) return;
    setUploading(kind);
    setUploadPct(0);
    try {
      const url = await uploadToStorage(file, kind === 'file' ? 'private_products' : 'previews', uid, setUploadPct);
      if (kind === 'file') {
        const nextIsPdf = isPdfFile(file.name, file.type);
        const previousWasPdf = isPdfFile(form.fileName, form.fileType);
        // New PDFs default to reading in Kith; replacing a PDF with another PDF keeps the
        // seller's choice. Non-PDF files always download.
        const nextDeliveryMode: DeliveryMode = nextIsPdf
          ? previousWasPdf
            ? form.deliveryMode
            : defaultDeliveryModeForUpload(file.name, file.type)
          : 'download';
        validatedReaderRef.current = null;
        set({
          fileUrl: url,
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type || 'application/octet-stream',
          deliveryMode: nextDeliveryMode,
        });
      } else {
        set({ previewImage: url });
      }
      toast.success(kind === 'file' ? 'File uploaded' : 'Cover uploaded');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(null);
    }
  };

  const writeAi = async () => {
    if (!form.title.trim()) return setStepError('Add a title first so the assistant knows what to write about.');
    setAiBusy(true);
    try {
      const text = await generateProductDescription({ title: form.title, tagline: form.tagline, category: form.productType });
      if (!text) throw new Error('Empty response');
      set({ description: text });
    } catch {
      toast.error('The assistant could not write a description. Try again.');
    } finally {
      setAiBusy(false);
    }
  };

  const updateLesson = (key: string, patch: Partial<LessonDraft>) =>
    setLessons(prev => prev.map(l => (l.key === key ? { ...l, ...patch } : l)));

  const moveLesson = (index: number, dir: -1 | 1) =>
    setLessons(prev => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });

  const save = async (mode: 'draft' | 'publish' | 'keep', options: { silent?: boolean } = {}) => {
    if (!uid || !auth.currentUser) return null;
    if (mode === 'publish' && !requireVerifiedEmail('publish a product')) return null;
    const titleErr = validateStep(0);
    if (titleErr) {
      setStep(0);
      setStepError(titleErr);
      if (!options.silent) toast.error(titleErr);
      return null;
    }
    if (mode === 'publish') {
      // The checklist is the source of truth: a listing cannot go live with a required item missing.
      const missing = editorChecklist.filter(item => item.required !== false && !item.done);
      if (missing.length > 0) {
        setStep(missing[0]!.step ?? 0);
        setStepError(`Finish these before publishing: ${missing.map(item => item.label.toLowerCase()).join(', ')}.`);
        if (!options.silent) toast.error('Some required details are still missing.');
        return null;
      }
      if (form.currency !== 'NGN') {
        setStep(3);
        setStepError('Switch this listing to naira before publishing. USD checkout is paused.');
        return null;
      }
      if (!isService && !form.fileUrl && lessons.filter(l => l.title.trim()).length === 0) {
        setStep(1);
        setStepError('Upload a file or add at least one lesson before publishing.');
        return null;
      }
      if (isService && !isFree && form.pricingMode === 'deposit' && form.depositKind === 'amount' && !(depositAmountMinor > 0)) {
        setStep(3);
        setStepError('Enter a deposit amount, or collect a percentage of the scope total.');
        return null;
      }
    }

    if (form.price.trim()) {
      try {
        toMinorUnits(form.price, form.currency);
      } catch (e) {
        setStep(3);
        setStepError(e instanceof Error ? e.message : 'Enter a valid price.');
        return null;
      }
    }

    const isPdfListing = isPdfFile(form.fileName, form.fileType);
    const deliveryMode: DeliveryMode = isPdfListing ? form.deliveryMode : 'download';

    // A read-only PDF must be readable before the listing is saved, so the seller finds out now
    // instead of buyers hitting an error in the reader later.
    if (
      isPdfListing &&
      deliveryMode === 'read_only' &&
      form.fileUrl &&
      validatedReaderRef.current !== form.fileUrl
    ) {
      setSaving(mode);
      setStepError(null);
      try {
        const validation = await validateReaderPdf(form.fileUrl);
        if (!validation?.ok || !validation.pageCount) {
          throw new Error('That PDF could not be read. Upload a different file or allow downloads.');
        }
        validatedReaderRef.current = form.fileUrl;
      } catch (e) {
        const message =
          e instanceof Error && e.message
            ? e.message
            : 'That PDF could not be read. Upload a different file or allow downloads.';
        setSaving(null);
        setStep(1);
        setStepError(message);
        if (!options.silent) toast.error(message);
        return null;
      }
      setSaving(null);
    }

    setSaving(mode);
    setStepError(null);
    try {
      const id = productId ?? newProductId();
      const slug = form.slug || makeProductSlug(form.title, id);
      const tags = form.tags.split(',').map(t => t.trim()).filter(Boolean).slice(0, 12);
      const nextStatus =
        mode === 'publish' ? 'published' : mode === 'keep' ? (status ?? 'draft') : 'draft';

      const saved = await saveProductRecord({
        id,
        slug,
        title: form.title.trim(),
        tagline: form.tagline.trim(),
        description: form.description.trim(),
        productType: form.productType,
        tags,
        price: isFree ? 0 : Number(form.price),
        currency: form.currency,
        feePayer: form.feePayer,
        pricingMode: isService ? form.pricingMode : 'fixed',
        depositPercent:
          isService && form.pricingMode === 'deposit' && form.depositKind === 'percent'
            ? depositPercentValue
            : null,
        depositAmountCents:
          isService && form.pricingMode === 'deposit' && form.depositKind === 'amount'
            ? depositAmountMinor
            : null,
        minHours: isService && form.pricingMode === 'hourly' ? minHoursValue : null,
        coverUrl: form.previewImage,
        deliveryMode,
        status: nextStatus,
        visibility: form.visibility,
        whatIncluded,
        license: form.license,
        refundPolicy: form.refundPolicy,
      });

      await syncProductFile(
        id,
        form.fileUrl
          ? { fileUrl: form.fileUrl, fileName: form.fileName, mimeType: form.fileType, sizeBytes: form.fileSize }
          : null,
      );

      // Build the reader pages right away. A preparation hiccup never fails the save; the reader
      // retries lazily on first open and the seller can also save again.
      if (form.fileUrl && isPdfListing) {
        try {
          await prepareReaderPdf(id);
          validatedReaderRef.current = form.fileUrl;
        } catch (prepareError) {
          console.warn('[reader] could not prepare PDF after save:', prepareError);
          if (!options.silent) {
            const message =
              prepareError instanceof Error && prepareError.message
                ? prepareError.message
                : 'The PDF could not be prepared for the Kith reader.';
            toast(message, { icon: '⚠️' });
          }
        }
      }

      const keptIds = new Set(lessons.map(l => l.id).filter(Boolean) as string[]);
      const removed = originalLessonIds.filter(lid => !keptIds.has(lid));
      const payloadLessons: LessonInput[] = lessons
        .filter(l => l.title.trim())
        .map((l, position) => ({
          ...(l.id ? { id: l.id } : {}),
          section_title: l.section_title.trim() || 'Lessons',
          title: l.title.trim(),
          content: l.content.trim() || null,
          duration_seconds: l.duration_minutes ? Math.max(0, Math.round(Number(l.duration_minutes) * 60)) : null,
          is_preview: l.is_preview,
          position,
        }));
      await syncLessons(id, payloadLessons, removed);
      // Reload so newly inserted lessons pick up their database ids. Without this, the next save
      // would treat them as new and insert duplicates.
      const persistedLessons = await loadLessons(id);
      const normalisedLessons: LessonDraft[] = persistedLessons.map(r => ({
        key: r.id,
        id: r.id,
        section_title: r.section_title,
        title: r.title,
        content: r.content ?? '',
        duration_minutes: r.duration_seconds ? String(Math.round(r.duration_seconds / 60)) : '',
        is_preview: r.is_preview,
      }));
      setLessons(normalisedLessons);
      setOriginalLessonIds(persistedLessons.map(r => r.id));

      setProductId(id);
      setStatus(nextStatus);
      if (!options.silent && routeId && originalStatus.current) {
        const oldStatus = originalStatus.current;
        const oldPriceCents = originalPriceCents.current ?? 0;
        const newPriceCents = isFree
          ? 0
          : Math.round(Number(form.price || 0) * 100);
        if (oldStatus !== 'published' && (oldStatus === 'paused' || oldStatus === 'archived') && nextStatus === 'published') {
          notifyProductBackInStock({ productId: id, revision: String(Date.now()) });
        }
        if (
          nextStatus === 'published' &&
          oldStatus === 'published' &&
          oldPriceCents > 0 &&
          newPriceCents >= 0 &&
          newPriceCents < oldPriceCents
        ) {
          notifyProductPriceDrop({
            productId: id,
            oldPriceCents,
            revision: `${oldPriceCents}-${newPriceCents}-${Date.now()}`,
          });
        }
      }
      originalStatus.current = nextStatus as EditorStatus;
      originalPriceCents.current = isFree ? 0 : Math.round(Number(form.price || 0) * 100);
      // The Studio list is cached for a few minutes. Without this, a freshly published listing
      // can still show its old draft card until a reload.
      void queryClient.invalidateQueries({ queryKey: ['studio-products'] });
      // Remember exactly what the server now holds, so autosave stops writing a redundant draft.
      const savedForm: FormState = { ...form, slug: saved.slug, deliveryMode };
      setForm(savedForm);
      lastSaved.current = contentSignature(savedForm, normalisedLessons);
      localStorage.removeItem(draftKey);
      setAutosaved(false);
      setRestoredDraft(false);
      if (!options.silent) {
        toast.success(mode === 'publish' ? 'Published to the market' : 'Draft saved');
      }

      if (mode === 'publish') {
        navigate(`/products/${saved.slug}`);
        return saved.slug;
      }
      if (!routeId) {
        // Keep the creator on the form, but make the URL refreshable.
        skipReload.current = id;
        navigate(`/studio/products/${id}/edit`, { replace: true });
      }
      return saved.slug;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not save. Please try again.';
      setStepError(message);
      if (!options.silent) toast.error(message);
      return null;
    } finally {
      setSaving(null);
    }
  };

  const preview = async () => {
    // Keep an existing status (draft, paused or archived) instead of accidentally publishing or
    // reverting it just because the creator opened a preview.
    const slug = await save(status ? 'keep' : 'draft', { silent: true });
    if (slug) navigate(`/products/${slug}?preview=1`);
  };

  const summaryLessons = useMemo(() => lessons.filter(l => l.title.trim()).length, [lessons]);

  if (loading) {
    return (
      <div className="mx-auto max-w-[880px] space-y-6 px-6 py-10" role="status" aria-live="polite" aria-busy="true" aria-label="Loading this product">
        <div className="flex justify-center pb-1">
          <LoadingBot segment="studio" size={48} decorative />
        </div>
        <Skeleton className="h-8 w-1/3" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-auto max-w-[640px] px-6 py-20">
        <EmptyState
          icon={<AlertTriangle size={20} />}
          title="Can't open this product"
          description={loadError}
          action={<Link to="/studio/products" className="text-sm font-semibold text-primary hover:underline">Back to your listings</Link>}
        />
      </div>
    );
  }

  if (!typeChosen) {
    return (
      <div className="h-full w-full overflow-y-auto custom-scrollbar text-foreground">
        <div className="mx-auto max-w-[880px] space-y-8 px-6 pb-20 pt-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <button
                type="button"
                onClick={goBack}
                className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeft size={16} /> Back
              </button>
              <h1 className="font-display text-3xl font-extrabold tracking-tight">New listing</h1>
              <p className="text-sm text-muted-foreground">Sell a product or service, or start a Send Love gift page.</p>
            </div>
            {form.productType && (
              <Button variant="ghost" size="sm" onClick={() => setTypeChosen(true)}>
                Cancel
              </Button>
            )}
          </div>
          <TypePicker
            value={form.productType}
            onSelect={productType => {
              set({ productType });
              setTypeChosen(true);
              setStep(0);
            }}
            onSendLove={() => navigate('/love/new?from=listing')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-y-auto custom-scrollbar text-foreground">
      <div className="mx-auto max-w-[880px] space-y-8 px-6 pb-20 pt-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={goBack}
              className="inline-flex items-center gap-2 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft size={16} /> Back
            </button>
            <h1 className="font-display text-3xl font-extrabold tracking-tight">{isEdit ? 'Edit listing' : 'New listing'}</h1>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isEdit && status && (
                <Badge
                  variant={
                    status === 'published'
                      ? 'success'
                      : status === 'draft'
                        ? 'neutral'
                        : 'info'
                  }
                >
                  {status === 'published'
                    ? 'Published'
                    : status === 'draft'
                      ? 'Draft'
                      : status === 'paused'
                        ? 'Paused'
                        : 'Archived'}
                </Badge>
              )}
              <span className="text-xs text-muted-foreground">
                {autosaved ? 'Draft autosaved' : 'Autosave is on'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isEdit && !restoredDraft && hasUnsavedNewContent && (
              <Button
                variant="ghost"
                size="sm"
                onClick={discardDraft}
                leftIcon={<Trash2 size={14} />}
              >
                Discard draft
              </Button>
            )}
            {isEdit && status === 'draft' && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDeleteDraft(true)}
                leftIcon={<Trash2 size={14} />}
              >
                Delete draft
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={preview}
              loading={saving === 'keep' || saving === 'draft'}
              leftIcon={<Eye size={15} />}
            >
              Preview
            </Button>
          </div>
        </div>

        {restoredDraft && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
            <p className="text-muted-foreground">
              {routeId
                ? 'We restored unsaved changes from this device.'
                : 'We restored a saved draft for this new listing.'}
            </p>
            <Button variant="ghost" size="sm" onClick={discardDraft} leftIcon={<Trash2 size={14} />}>
              Discard draft
            </Button>
          </div>
        )}

        <Stepper current={step} steps={visibleSteps} onSelect={goTo} />

        {step === lastStepIndex && (
          <PublishChecklist
            items={editorChecklist}
            title="Publish checklist"
            description="A listing goes live only when the required items are done."
          />
        )}

        {form.currency === 'NGN' && !isFree && (
          <div className="flex items-start gap-3 rounded-card border border-border bg-surface p-4 text-sm">
            <Wallet size={18} className="mt-0.5 shrink-0 text-primary" />
            <p>
              This listing is priced in naira (₦). Buyers pay through Kith’s secure checkout and prices
              are never converted between currencies.
            </p>
          </div>
        )}

        <Card variant="elevated" className="space-y-8 p-6 md:p-8">
          {step === 0 && (
            <div className="space-y-6">
              <Field label="Title" htmlFor="p-title">
                <Input id="p-title" value={form.title} onChange={e => set({ title: e.target.value })} maxLength={120} placeholder="e.g. Launch your first digital product" />
              </Field>
              <Field label="Tagline" optional htmlFor="p-tagline">
                <Input id="p-tagline" value={form.tagline} onChange={e => set({ tagline: e.target.value })} maxLength={140} placeholder="One line that sells it" />
              </Field>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-border bg-surface px-4 py-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Type</p>
                  <p className="mt-0.5 flex items-center gap-1.5 text-sm font-semibold">
                    {chosenTypeMeta && <span aria-hidden>{chosenTypeMeta.emoji}</span>}
                    {chosenType?.label ?? 'Not chosen'}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setTypeChosen(false)}>
                  Change
                </Button>
              </div>

              <Field
                label="Description"
                htmlFor="p-desc"
                hint="Say what buyers get and who it's for. Use the toolbar or type formatting like **bold**, *italic*, - lists and # headings — it shows formatted on the product page."
              >
                <div className="space-y-2">
                  <div className="rounded-control border border-border bg-surface px-4 py-3 transition-colors focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/10">
                    <RichComposer
                      id="p-desc"
                      value={form.description}
                      onChange={markdown => set({ description: markdown })}
                      placeholder="Say what buyers get and who it's for."
                      limit={5000}
                      toolbar="always"
                      editorClassName="min-h-[150px] text-sm leading-relaxed text-foreground"
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button variant="soft" size="sm" onClick={writeAi} loading={aiBusy} leftIcon={<Sparkles size={14} />}>
                      Write it for me
                    </Button>
                  </div>
                </div>
              </Field>

              <Field label="Tags" optional htmlFor="p-tags" hint="Comma separated, up to 12.">
                <Input id="p-tags" value={form.tags} onChange={e => set({ tags: e.target.value })} placeholder="design, notion, beginner" />
              </Field>

              <Field
                label="What's included"
                optional
                htmlFor="p-included"
                hint="One item per line. Buyers see this as a checklist on the product page."
              >
                <Textarea
                  id="p-included"
                  rows={4}
                  value={form.whatIncluded}
                  onChange={e => set({ whatIncluded: e.target.value })}
                  placeholder={'12 lessons, 2 hours of video\nNotion template\nLifetime updates'}
                />
              </Field>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-8">
              {!isService && (
                <div className="space-y-3">
                  <p className="text-sm font-semibold">Main file</p>
                  <p className="text-sm text-muted-foreground">
                    The file buyers receive. It stays private and is only shared with people who buy it.
                    PDFs can be read inside Kith without sharing the original file; other files download.
                  </p>
                  <input ref={fileInput} type="file" hidden onChange={e => pickFile(e.target.files?.[0], 'file')} />
                  <DropZone
                    busy={uploading === 'file'}
                    progress={uploadPct}
                    onClick={() => fileInput.current?.click()}
                    icon={<FileText size={22} />}
                    label={form.fileUrl ? form.fileName || 'File uploaded' : 'Upload the file'}
                    hint={
                      form.fileUrl
                        ? [formatBytes(form.fileSize), 'Click to replace it'].filter(Boolean).join(' · ')
                        : 'PDF, ZIP, video, or any file'
                    }
                    done={!!form.fileUrl}
                  />
                </div>
              )}

              {isService && (
                <div className="rounded-card border border-border bg-surface p-5 text-sm text-muted-foreground">
                  <p className="font-semibold text-foreground">Service delivery</p>
                  <p className="mt-1">
                    Buyers pay up front and you agree the scope together after checkout. A file is optional —
                    add a brief, proposal template or scope document if it helps.
                  </p>
                  <input ref={fileInput} type="file" hidden onChange={e => pickFile(e.target.files?.[0], 'file')} />
                  <div className="mt-4">
                    <DropZone
                      busy={uploading === 'file'}
                      progress={uploadPct}
                      onClick={() => fileInput.current?.click()}
                      icon={<FileText size={22} />}
                      label={form.fileUrl ? form.fileName || 'File uploaded' : 'Add an optional file'}
                      hint={form.fileUrl ? [formatBytes(form.fileSize), 'Click to replace it'].filter(Boolean).join(' · ') : 'Scope, brief or proposal'}
                      done={!!form.fileUrl}
                    />
                  </div>
                </div>
              )}

              {form.fileUrl && isPdfFile(form.fileName, form.fileType) && (
                <div className="space-y-3">
                  <div>
                    <p className="text-sm font-semibold">How buyers receive this PDF</p>
                    <p className="text-sm text-muted-foreground">
                      You can change this later. Buyers who purchased while downloads were allowed keep
                      their download access.
                    </p>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {([
                      {
                        id: 'read_only' as const,
                        label: 'Read only in Kith',
                        hint: 'Buyers read every page in the Kith reader. The original PDF is never sent to their browser.',
                        icon: <BookOpen size={17} className="shrink-0" />,
                      },
                      {
                        id: 'download' as const,
                        label: 'Allow download',
                        hint: 'Buyers can read in Kith and also download the original PDF.',
                        icon: <Download size={17} className="shrink-0" />,
                      },
                    ]).map(option => {
                      const active = form.deliveryMode === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => set({ deliveryMode: option.id })}
                          className={cn(
                            'rounded-control border p-4 text-left transition-colors',
                            active ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                          )}
                        >
                          <span className="flex items-center gap-2 text-sm font-semibold">
                            {option.icon}
                            {option.label}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">{option.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                  {form.deliveryMode === 'read_only' && (
                    <p className="text-xs text-muted-foreground">
                      No download or print controls are shown in the reader. Existing buyers who purchased
                      before you switched to read-only can still download the PDF.
                    </p>
                  )}
                </div>
              )}

              <div className="space-y-3">
                <p className="text-sm font-semibold">Cover image</p>
                <input ref={coverInput} type="file" accept="image/*" hidden onChange={e => pickFile(e.target.files?.[0], 'cover')} />
                <div className="flex items-center gap-5">
                  <div className="grid h-28 w-40 place-items-center overflow-hidden rounded-card border border-border bg-muted">
                    {form.previewImage ? (
                      <img src={form.previewImage} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <ImageIcon size={24} className="text-faint" />
                    )}
                  </div>
                  <div className="space-y-2">
                    <Button variant="outline" size="sm" onClick={() => coverInput.current?.click()} loading={uploading === 'cover'} leftIcon={<UploadCloud size={14} />}>
                      {form.previewImage ? 'Replace cover' : 'Upload cover'}
                    </Button>
                    <p className="text-xs text-muted-foreground">A 4:3 image looks best.</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {showCurriculum && step === 2 && (
            <CurriculumEditor
              lessons={lessons}
              onAdd={() => setLessons(prev => [...prev, newLesson(prev.at(-1)?.section_title)])}
              onUpdate={updateLesson}
              onRemove={key => setLessons(prev => prev.filter(l => l.key !== key))}
              onMove={moveLesson}
            />
          )}

          {step === 3 && (
            <div className="space-y-8">
              <div className="space-y-4">
                <div>
                  <p className="text-sm font-semibold">Price</p>
                  <p className="text-sm text-muted-foreground">Leave it free, or set a price in naira. Existing dollar listings can be switched to naira.</p>
                </div>
                <div className="flex gap-2">
                  <Button variant={isFree ? 'primary' : 'outline'} size="sm" onClick={() => set({ price: '' })}>Free</Button>
                  <Button variant={!isFree ? 'primary' : 'outline'} size="sm" onClick={() => set({ price: form.price || (form.currency === 'NGN' ? '5000' : '10') })}>Paid</Button>
                </div>
                {!isFree && (
                  <div className="space-y-5">
                    {isService && (
                      <div className="space-y-2">
                        <p className="text-sm font-semibold">How do you charge?</p>
                        <div className="grid gap-2 sm:grid-cols-3">
                          {([
                            { id: 'fixed', label: 'Fixed', hint: 'One price for the scope' },
                            { id: 'deposit', label: 'Deposit', hint: 'Collect part now' },
                            { id: 'hourly', label: 'Hourly', hint: 'Rate × minimum hours' },
                          ] as const).map(option => {
                            const active = form.pricingMode === option.id;
                            return (
                              <button
                                key={option.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => set({ pricingMode: option.id })}
                                className={cn(
                                  'rounded-control border p-3 text-left transition-colors',
                                  active ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                                )}
                              >
                                <span className="block text-sm font-semibold">{option.label}</span>
                                <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    <div className="space-y-2">
                      <p className="text-sm font-semibold">Who pays the platform fee?</p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {([
                          { id: 'seller', label: 'I cover it', hint: 'Deducted from what you collect now.' },
                          { id: 'buyer', label: 'Buyer covers it', hint: 'Added at checkout; you receive the full amount due now.' },
                        ] as const).map(option => {
                          const active = form.feePayer === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => set({ feePayer: option.id })}
                              className={cn(
                                'rounded-control border p-4 text-left transition-colors',
                                active ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                              )}
                            >
                              <span className="block text-sm font-semibold">{option.label}</span>
                              <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-4">
                      <Field label={priceFieldLabel} htmlFor="p-price">
                        <Input
                          id="p-price"
                          type="number"
                          inputMode="decimal"
                          min={1}
                          step={form.currency === 'NGN' ? 1 : 0.5}
                          value={form.price}
                          onChange={e => set({ price: e.target.value })}
                          placeholder={form.currency === 'NGN' ? '5000' : '10'}
                        />
                      </Field>
                      {isService && servicePricingMode === 'deposit' && (
                        <div className="space-y-3 rounded-control border border-border p-3">
                          <p className="text-sm font-semibold">Collect now</p>
                          <div className="flex gap-2">
                            <Button variant={form.depositKind === 'percent' ? 'primary' : 'outline'} size="sm" onClick={() => set({ depositKind: 'percent' })}>
                              Percentage
                            </Button>
                            <Button variant={form.depositKind === 'amount' ? 'primary' : 'outline'} size="sm" onClick={() => set({ depositKind: 'amount' })}>
                              Fixed amount
                            </Button>
                          </div>
                          {form.depositKind === 'percent' ? (
                            <Field label="Deposit (%)" htmlFor="p-deposit-percent" hint="The rest is invoiced on delivery.">
                              <Input
                                id="p-deposit-percent"
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={100}
                                step={1}
                                value={form.depositPercent}
                                onChange={e => set({ depositPercent: e.target.value })}
                              />
                            </Field>
                          ) : (
                            <Field label={`Deposit (${currencySymbol})`} htmlFor="p-deposit-amount" hint="The rest is invoiced on delivery.">
                              <Input
                                id="p-deposit-amount"
                                type="number"
                                inputMode="decimal"
                                min={1}
                                step={form.currency === 'NGN' ? 1 : 0.5}
                                value={form.depositAmount}
                                onChange={e => set({ depositAmount: e.target.value })}
                                placeholder={form.currency === 'NGN' ? '50000' : '50'}
                              />
                            </Field>
                          )}
                          <p className="text-xs text-muted-foreground">
                            Due now {formatPrice(dueListMinor, form.currency)} of {formatPrice(priceMinor, form.currency)}.
                          </p>
                        </div>
                      )}
                      {isService && servicePricingMode === 'hourly' && (
                        <Field label="Minimum hours" htmlFor="p-min-hours" hint="Checkout collects this minimum; extra hours are agreed after.">
                          <Input
                            id="p-min-hours"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            step={1}
                            value={form.minHours}
                            onChange={e => set({ minHours: e.target.value })}
                          />
                        </Field>
                      )}
                      <div className="space-y-2">
                        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Currency</p>
                        <div className="flex gap-2">
                          {(['NGN', 'USD'] as const).map(code => {
                            // USD checkout is paused, so a naira listing must not be switchable to
                            // dollars. An existing dollar listing can still switch back to naira.
                            const locked = code === 'USD' && form.currency !== 'USD';
                            return (
                              <button
                                key={code}
                                type="button"
                                aria-pressed={form.currency === code}
                                disabled={locked}
                                title={locked ? 'USD checkout is paused. Price this listing in naira.' : undefined}
                                onClick={() => { if (!locked) set({ currency: code }); }}
                                className={cn(
                                  'rounded-control border px-3 py-2 text-sm font-semibold transition-colors',
                                  form.currency === code
                                    ? 'border-primary bg-primary/10 text-foreground'
                                    : 'border-border text-muted-foreground hover:border-border-strong hover:text-foreground',
                                  locked && 'cursor-not-allowed opacity-50 hover:border-border hover:text-muted-foreground',
                                )}
                              >
                                {code} {code === 'NGN' ? '₦' : '$'}
                              </button>
                            );
                          })}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {form.currency === 'NGN'
                            ? 'Charged in naira at checkout. Naira prices are stored as kobo. Switching currency never converts the number.'
                            : 'This listing is in US dollars. USD checkout is paused, so switch to naira to make it buyable again.'}
                        </p>
                      </div>
                    </div>
                    <div className="space-y-1.5 self-start rounded-control bg-muted p-4 text-sm">
                      {servicePricingMode === 'deposit' ? (
                        <>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Scope total</span>
                            <span>{formatPrice(priceMinor, form.currency)}</span>
                          </div>
                          <div className="flex justify-between text-muted-foreground">
                            <span>Deposit due now</span>
                            <span>{formatPrice(dueListMinor, form.currency)}</span>
                          </div>
                        </>
                      ) : servicePricingMode === 'hourly' ? (
                        <div className="flex justify-between text-muted-foreground">
                          <span>Rate × {minHoursValue} hr minimum</span>
                          <span>{formatPrice(dueListMinor, form.currency)}</span>
                        </div>
                      ) : (
                        <div className="flex justify-between text-muted-foreground">
                          <span>List price</span>
                          <span>{formatPrice(priceMinor, form.currency)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-muted-foreground">
                        <span>Platform fee ({PLATFORM_FEE_PERCENT}%)</span>
                        <span>{formatPrice(feeMinor, form.currency)}</span>
                      </div>
                      <div className="flex justify-between border-t border-border/60 pt-1.5 font-semibold">
                        <span>{servicePricingMode === 'fixed' ? 'Buyer pays' : 'Buyer pays now'}</span>
                        <span>{formatPrice(buyerTotalMinor, form.currency)}</span>
                      </div>
                      <div className="flex justify-between text-muted-foreground">
                        <span>{servicePricingMode === 'fixed' ? 'You receive' : 'You receive now'}</span>
                        <span>{formatPrice(sellerNetMinor, form.currency)}</span>
                      </div>
                    </div>
                    </div>
                  </div>
                )}
              </div>

              {!isFree && (
                <div className="flex items-start gap-3 rounded-card border border-border bg-surface p-4 text-sm">
                  <Wallet size={18} className="mt-0.5 shrink-0 text-primary" />
                  <div className="flex-1 space-y-1">
                    <p className="font-semibold">Naira payouts are live</p>
                    <p className="text-muted-foreground">
                      Paid listings are charged in naira at checkout. Add your bank in{' '}
                      <Link to="/studio/payouts" className="font-semibold text-primary hover:underline">
                        Studio payouts
                      </Link>{' '}
                      to withdraw your earnings.
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <div>
                  <p className="text-sm font-semibold">Visibility</p>
                  <p className="text-sm text-muted-foreground">Public listings appear in the market. Unlisted listings are only reachable by link.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([
                    { id: 'public', label: 'Public', hint: 'Show in the marketplace and search' },
                    { id: 'unlisted', label: 'Unlisted', hint: 'Share the link directly' },
                  ] as const).map(option => {
                    const active = form.visibility === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => set({ visibility: option.id })}
                        className={cn(
                          'rounded-control border p-4 text-left transition-colors',
                          active ? 'border-primary bg-primary/10' : 'border-border hover:border-border-strong',
                        )}
                      >
                        <span className="block text-sm font-semibold">{option.label}</span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">{option.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-5 sm:grid-cols-2">
                <Field label="License" optional htmlFor="p-license" hint="How buyers may use the work.">
                  <Textarea id="p-license" rows={3} value={form.license} onChange={e => set({ license: e.target.value })} placeholder="Personal use. No resale or redistribution." maxLength={600} />
                </Field>
                <Field label="Refund policy" optional htmlFor="p-refund" hint="Keep it short and fair.">
                  <Textarea id="p-refund" rows={3} value={form.refundPolicy} onChange={e => set({ refundPolicy: e.target.value })} placeholder="All sales are final. Message me if something is wrong with the file." maxLength={600} />
                </Field>
              </div>

              <div className="space-y-3 rounded-card border border-border p-5">
                <p className="text-sm font-semibold">Summary</p>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">Title</dt>
                  <dd className="truncate">{form.title || '—'}</dd>
                  <dt className="text-muted-foreground">Type</dt>
                  <dd className="flex items-center gap-1.5">
                    {chosenTypeMeta && <span aria-hidden>{chosenTypeMeta.emoji}</span>}
                    {chosenType?.label ?? '—'}
                  </dd>
                  <dt className="text-muted-foreground">Delivery</dt>
                  <dd>
                    {!form.fileUrl
                      ? isService
                        ? 'Service'
                        : 'None'
                      : isPdfFile(form.fileName, form.fileType)
                        ? form.deliveryMode === 'read_only'
                          ? 'PDF · Read only in Kith'
                          : 'PDF · Download allowed'
                        : 'File download'}
                  </dd>
                  <dt className="text-muted-foreground">Lessons</dt>
                  <dd>{summaryLessons}</dd>
                  <dt className="text-muted-foreground">What's included</dt>
                  <dd>{whatIncluded.length > 0 ? `${whatIncluded.length} item${whatIncluded.length === 1 ? '' : 's'}` : '—'}</dd>
                  <dt className="text-muted-foreground">Pricing</dt>
                  <dd>
                    {isFree
                      ? 'Free'
                      : !isService
                        ? 'One-time'
                        : servicePricingMode === 'deposit'
                          ? 'Deposit'
                          : servicePricingMode === 'hourly'
                            ? 'Hourly'
                            : 'Fixed price'}
                  </dd>
                  <dt className="text-muted-foreground">
                    {servicePricingMode === 'hourly' ? 'Hourly rate' : servicePricingMode === 'deposit' ? 'Scope total' : 'List price'}
                  </dt>
                  <dd>{isFree ? '—' : formatPrice(priceMinor, form.currency)}</dd>
                  {!isFree && servicePricingMode === 'hourly' && (
                    <>
                      <dt className="text-muted-foreground">Minimum</dt>
                      <dd>{minHoursValue} hr</dd>
                    </>
                  )}
                  {!isFree && (
                    <>
                      {servicePricingMode !== 'fixed' && (
                        <>
                          <dt className="text-muted-foreground">Due now</dt>
                          <dd>{formatPrice(dueListMinor, form.currency)}</dd>
                        </>
                      )}
                      <dt className="text-muted-foreground">Platform fee</dt>
                      <dd>
                        {formatPrice(feeMinor, form.currency)} · {form.feePayer === 'buyer' ? 'buyer pays' : 'you pay'}
                      </dd>
                      <dt className="text-muted-foreground">Buyer pays{servicePricingMode === 'fixed' ? '' : ' now'}</dt>
                      <dd>{formatPrice(buyerTotalMinor, form.currency)}</dd>
                      <dt className="text-muted-foreground">You receive{servicePricingMode === 'fixed' ? '' : ' now'}</dt>
                      <dd>{formatPrice(sellerNetMinor, form.currency)}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Visibility</dt>
                  <dd className="capitalize">{form.visibility}</dd>
                  {form.slug && (
                    <>
                      <dt className="text-muted-foreground">Link</dt>
                      <dd className="truncate text-primary">/products/{form.slug}</dd>
                    </>
                  )}
                </dl>
              </div>
            </div>
          )}
        </Card>

        {stepError && (
          <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
            <AlertTriangle size={16} /> {stepError}
          </p>
        )}

        {uploading && (
          <p className="text-sm text-muted-foreground">
            Uploading… {Math.round(uploadPct)}%
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" onClick={() => (step === firstStepIndex ? goBack() : goTo(prevStepIndex(step)))} leftIcon={<ArrowLeft size={16} />}>
            Back
          </Button>

          {step < lastStepIndex ? (
            <Button onClick={() => goTo(nextStepIndex(step))} rightIcon={<ArrowRight size={16} />}>
              Continue
            </Button>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!isPublished && (
                <Button variant="outline" onClick={() => save('draft')} loading={saving === 'draft'} disabled={!!saving}>
                  Save draft
                </Button>
              )}
              <Button onClick={() => save('publish')} loading={saving === 'publish'} disabled={!!saving || !!uploading} leftIcon={<CheckCircle2 size={16} />}>
                {isPublished ? 'Save changes' : 'Publish'}
              </Button>
            </div>
          )}
        </div>

        <Dialog
          open={confirmDeleteDraft}
          onClose={() => (deletingDraft ? undefined : setConfirmDeleteDraft(false))}
          title="Delete this draft?"
          description="This removes the draft listing and its local autosave copy. This cannot be undone."
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDeleteDraft(false)} disabled={deletingDraft}>
                Keep draft
              </Button>
              <Button variant="danger" onClick={deleteDraft} loading={deletingDraft} leftIcon={<Trash2 size={14} />}>
                Delete draft
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted-foreground">
            If you only want to start over with a blank form, use “Discard draft” instead.
          </p>
        </Dialog>
      </div>
    </div>
  );
}

interface StepItem {
  index: number;
  label: string;
}

function TypePicker({
  value,
  onSelect,
  onSendLove,
}: {
  value: string;
  onSelect: (id: string) => void;
  onSendLove: () => void;
}) {
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">Gift page</p>
          <p className="text-xs text-muted-foreground">Collect any amount for a moment that matters.</p>
        </div>
        <button
          type="button"
          onClick={onSendLove}
          className="group relative flex w-full items-start gap-4 overflow-hidden rounded-panel border border-[#f3a6c9]/40 bg-gradient-to-r from-[#f3a6c9]/14 via-surface to-surface p-4 text-left transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-[#f3a6c9]/70 hover:shadow-lift sm:p-5"
        >
          <span
            aria-hidden
            className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-[#f3a6c9]/25 opacity-60 blur-3xl transition-opacity duration-300 group-hover:opacity-100"
          />
          <span className="relative grid h-12 w-12 shrink-0 place-items-center rounded-card bg-[#f3a6c9]/15 text-2xl" aria-hidden>
            💌
          </span>
          <span className="relative min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-display text-base font-bold">Send Love page</span>
              <span className="rounded-pill bg-[#f3a6c9]/20 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-[#b96b8e]">
                Gift
              </span>
            </span>
            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
              A shareable page for a birthday, goal, item or farewell. Anyone can gift the full amount
              or add what they can — no account needed.
            </span>
          </span>
          <ArrowRight
            size={16}
            className="relative mt-1 shrink-0 text-[#c97fa0] transition-transform duration-200 group-hover:translate-x-1"
          />
        </button>
      </section>

      {PRODUCT_FAMILIES.map(family => {
        const types = PRODUCT_TYPES.filter(
          type => type.id !== 'all' && (family.types as readonly string[]).includes(type.id),
        );
        if (types.length === 0) return null;
        return (
          <section key={family.id} className="space-y-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground">{family.label}</p>
              <p className="text-xs text-muted-foreground">{family.hint}</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {types.map(type => {
                const active = value === type.id;
                const meta = PRODUCT_TYPE_META[type.id] ?? {
                  emoji: '✨',
                  blurb: 'A new kind of listing',
                  accent: 'var(--ds-brand-lilac)',
                };
                const tint = `color-mix(in oklab, ${meta.accent} 15%, var(--ds-surface))`;
                return (
                  <button
                    key={type.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSelect(type.id)}
                    style={
                      active
                        ? {
                            borderColor: `color-mix(in oklab, ${meta.accent} 65%, transparent)`,
                            backgroundColor: tint,
                          }
                        : undefined
                    }
                    className={cn(
                      'group relative flex min-h-[7rem] flex-col gap-3 overflow-hidden rounded-card border bg-surface p-4 text-left',
                      'transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-border-strong hover:shadow-lift',
                      active ? 'shadow-soft' : 'border-border',
                    )}
                  >
                    <span
                      aria-hidden
                      className="pointer-events-none absolute -right-8 -top-10 h-24 w-24 rounded-full opacity-0 blur-2xl transition-opacity duration-300 group-hover:opacity-30"
                      style={{ backgroundColor: meta.accent }}
                    />
                    <span
                      aria-hidden
                      className="relative grid h-10 w-10 place-items-center rounded-control text-[21px] leading-none"
                      style={{
                        backgroundColor: tint,
                        boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${meta.accent} 30%, transparent)`,
                      }}
                    >
                      {meta.emoji}
                    </span>
                    <span className="relative min-w-0">
                      <span className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold">{type.label}</span>
                        {active && <Check size={13} style={{ color: meta.accent }} />}
                      </span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        {meta.blurb}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Stepper({ current, steps, onSelect }: { current: number; steps: StepItem[]; onSelect: (i: number) => void }) {
  const currentPos = Math.max(0, steps.findIndex(step => step.index === current));
  return (
    <ol className="grid gap-2" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
      {steps.map((step, i) => {
        const done = i < currentPos;
        const active = i === currentPos;
        return (
          <li key={step.index}>
            <button
              type="button"
              onClick={() => onSelect(step.index)}
              aria-current={active ? 'step' : undefined}
              className={cn('flex w-full items-center gap-2 rounded-control border px-3 py-2.5 text-left text-xs font-semibold transition-colors sm:text-sm', active ? 'border-primary bg-primary/10' : done ? 'border-border text-foreground' : 'border-border text-muted-foreground')}
            >
              <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px]', done || active ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
                {done ? '✓' : i + 1}
              </span>
              <span className="truncate">{step.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function DropZone({
  busy,
  progress,
  onClick,
  icon,
  label,
  hint,
  done,
}: {
  busy: boolean;
  progress: number;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint: string;
  done: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={cn(
        'flex w-full flex-col items-center justify-center gap-2 rounded-card border border-dashed p-8 text-center transition-colors',
        done ? 'border-success/50 bg-success/5' : 'border-border-strong hover:bg-muted',
      )}
    >
      <span className={cn('grid h-11 w-11 place-items-center rounded-full', done ? 'bg-success/15 text-success' : 'bg-primary/12 text-primary')}>
        {busy ? <Loader2 className="animate-spin" size={20} /> : done ? <CheckCircle2 size={20} /> : icon}
      </span>
      <span className="text-sm font-semibold">{busy ? `Uploading ${Math.round(progress)}%` : label}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

function CurriculumEditor({
  lessons,
  onAdd,
  onUpdate,
  onRemove,
  onMove,
}: {
  lessons: LessonDraft[];
  onAdd: () => void;
  onUpdate: (key: string, patch: Partial<LessonDraft>) => void;
  onRemove: (key: string) => void;
  onMove: (index: number, dir: -1 | 1) => void;
}) {
  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-semibold">Curriculum</p>
        <p className="text-sm text-muted-foreground">
          Lessons are optional, but they're how a course is sold. Mark a lesson as a preview to let anyone read it before buying.
        </p>
      </div>

      {lessons.length === 0 && (
        <p className="rounded-control border border-dashed border-border-strong p-6 text-center text-sm text-muted-foreground">
          No lessons yet.
        </p>
      )}

      <ol className="space-y-4">
        {lessons.map((l, i) => (
          <li key={l.key} className="space-y-3 rounded-card border border-border bg-surface p-4">
            <div className="flex items-center gap-2">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-bold">{i + 1}</span>
              <Input aria-label={`Lesson ${i + 1} title`} value={l.title} onChange={e => onUpdate(l.key, { title: e.target.value })} placeholder="Lesson title" maxLength={120} className="flex-1" />
              <button type="button" aria-label="Move up" onClick={() => onMove(i, -1)} disabled={i === 0} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30"><ArrowUp size={16} /></button>
              <button type="button" aria-label="Move down" onClick={() => onMove(i, 1)} disabled={i === lessons.length - 1} className="p-2 text-muted-foreground hover:text-foreground disabled:opacity-30"><ArrowDown size={16} /></button>
              <button type="button" aria-label="Remove lesson" onClick={() => onRemove(l.key)} className="p-2 text-muted-foreground hover:text-destructive"><Trash2 size={16} /></button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Input aria-label={`Lesson ${i + 1} section`} value={l.section_title} onChange={e => onUpdate(l.key, { section_title: e.target.value })} placeholder="Section" maxLength={80} />
              <Input aria-label={`Lesson ${i + 1} minutes`} type="number" min={0} value={l.duration_minutes} onChange={e => onUpdate(l.key, { duration_minutes: e.target.value })} placeholder="Minutes" />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={l.is_preview} onChange={e => onUpdate(l.key, { is_preview: e.target.checked })} className="h-4 w-4 accent-[var(--ds-primary)]" />
                Free preview
              </label>
            </div>
            <Textarea aria-label={`Lesson ${i + 1} content`} rows={4} value={l.content} onChange={e => onUpdate(l.key, { content: e.target.value })} placeholder="Lesson notes or text. Plain text." maxLength={20000} />
          </li>
        ))}
      </ol>

      <Button variant="outline" onClick={onAdd} leftIcon={<Plus size={16} />}>
        Add lesson
      </Button>
    </div>
  );
}
