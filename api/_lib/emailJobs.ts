/**
 * Scheduled engagement email jobs (Phase 2):
 *  - quiet-hours queue delivery and daily/weekly activity digests;
 *  - server-side event reminders honoring `settings.events.reminders`;
 *  - boost/product-promotion expiry reminders.
 *
 * Every job is best-effort and idempotent: sends dedupe through `email_logs` keys and per-event
 * reminder keys, so running a job more than once (or from both the daily cron and an external
 * scheduler) never double-sends.
 */
import { firestoreAdmin } from './firebaseApp.js';
import { supabaseAdmin } from './supabaseAdmin.js';
import { notixConfigured } from './notix.js';
import {
  emailAppUrl,
  emailEnabledForType,
  isEmailSuppressed,
  isWithinQuietHours,
  loadUserSettings,
  notificationLabelForType,
  notificationLinkPath,
  opsRecipients,
  resolveRecipient,
  sendEmail,
  sendEventReminderEmail,
  sendLifecycleEmail,
  sendOpsDailySummary,
  sendQueuedNotificationEmail,
  sendReviewRequestForOrder,
  unsubscribeUrlFor,
  type NotificationSettingsShape,
  type QueuedNotification,
} from './emails.js';
import {
  boostExpiryEmail,
  digestEmail,
  type DigestEmailItem,
} from './emailTemplates.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface DigestJobResult {
  ok: boolean;
  scanned: number;
  digestsSent: number;
  delivered: number;
  dropped: number;
  deferred: number;
  errors: number;
}

export interface ReminderJobResult {
  ok: boolean;
  events: number;
  sent: number;
  queued: number;
  skipped: number;
  errors: number;
}

export interface BoostExpiryJobResult {
  ok: boolean;
  scanned: number;
  sent: number;
  errors: number;
}

export interface LifecycleJobResult {
  ok: boolean;
  scanned: number;
  sent: number;
  skipped: number;
  errors: number;
}

export interface ReviewRequestJobResult {
  ok: boolean;
  scanned: number;
  sent: number;
  queued: number;
  skipped: number;
  errors: number;
}

export interface OpsSummaryJobResult {
  ok: boolean;
  sent: boolean;
  dateLabel?: string;
  skipped?: string | null;
  errors: number;
}

export interface EmailJobsResult {
  ok: boolean;
  digests: DigestJobResult;
  reminders: ReminderJobResult;
  boosts: BoostExpiryJobResult;
  lifecycle: LifecycleJobResult;
  reviews: ReviewRequestJobResult;
  opsSummary: OpsSummaryJobResult;
}

function safeFirestore() {
  try {
    return firestoreAdmin();
  } catch {
    return null;
  }
}

async function readCollection(
  fs: any,
  path: string,
  limit = 500,
): Promise<Array<{ id: string; data: Record<string, any> }>> {
  const query = typeof fs.collection === 'function' ? fs.collection(path) : null;
  if (!query) return [];
  const limited = typeof query.limit === 'function' ? query.limit(limit) : query;
  const snap = await limited.get();
  const docs = Array.isArray(snap?.docs) ? snap.docs : [];
  return docs.map((doc: any) => ({
    id: String(doc.id ?? ''),
    data: typeof doc.data === 'function' ? doc.data() ?? {} : {},
  }));
}

async function deleteDoc(fs: any, path: string): Promise<void> {
  try {
    const ref = fs.doc(path);
    if (ref && typeof ref.delete === 'function') await ref.delete();
  } catch (error) {
    console.warn('Could not delete email queue document:', path, error);
  }
}

// ---------------------------------------------------------------------------
// Quiet-hours delivery + digests
// ---------------------------------------------------------------------------

interface QueueDoc {
  docPath: string;
  data: Partial<QueuedNotification> & { createdAt?: string; category?: string };
}

/** UTC period key: one per day for daily digests, one per ISO week (Monday start) for weekly. */
export function digestPeriodKey(cadence: 'daily' | 'weekly', now: Date): string {
  if (cadence === 'daily') return `daily:${now.toISOString().slice(0, 10)}`;
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayOffset = (monday.getUTCDay() + 6) % 7;
  monday.setUTCDate(monday.getUTCDate() - dayOffset);
  return `weekly:${monday.toISOString().slice(0, 10)}`;
}

function parseDateMs(value: unknown): number {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return Date.parse(value);
}

export async function processEmailDigests(now: Date = new Date()): Promise<DigestJobResult> {
  const result: DigestJobResult = {
    ok: true,
    scanned: 0,
    digestsSent: 0,
    delivered: 0,
    dropped: 0,
    deferred: 0,
    errors: 0,
  };
  if (!notixConfigured()) return result;

  const fs = safeFirestore();
  if (!fs) {
    result.ok = false;
    return result;
  }

  let docs: Array<{ id: string; data: Record<string, any> }>;
  try {
    docs = await readCollection(fs, 'email_digest_queue', 500);
  } catch (error) {
    result.ok = false;
    result.errors += 1;
    console.error('Could not read email digest queue:', error);
    return result;
  }

  result.scanned = docs.length;
  const byRecipient = new Map<string, QueueDoc[]>();
  for (const doc of docs) {
    const recipientId =
      typeof doc.data.recipientId === 'string' ? doc.data.recipientId.trim() : '';
    if (!recipientId || !doc.id) {
      result.dropped += 1;
      if (doc.id) await deleteDoc(fs, `email_digest_queue/${doc.id}`);
      continue;
    }
    const list = byRecipient.get(recipientId) ?? [];
    list.push({ docPath: `email_digest_queue/${doc.id}`, data: doc.data as QueueDoc['data'] });
    byRecipient.set(recipientId, list);
  }

  for (const [recipientId, items] of byRecipient) {
    try {
      await processRecipientQueue(fs, recipientId, items, now, result);
    } catch (error) {
      result.errors += 1;
      console.error('Email digest processing failed for', recipientId, error);
    }
  }
  return result;
}

async function processRecipientQueue(
  fs: any,
  recipientId: string,
  items: QueueDoc[],
  now: Date,
  result: DigestJobResult,
): Promise<void> {
  const settings = await loadUserSettings(recipientId).catch(() => null);
  const notifications = (settings?.notifications ?? {}) as NotificationSettingsShape;

  // Pause keeps items queued; they are re-evaluated when the pause ends.
  const pauseUntil = parseDateMs(notifications.pauseUntil);
  if (Number.isFinite(pauseUntil) && pauseUntil > now.getTime()) {
    result.deferred += items.length;
    return;
  }

  // Drop items whose category email toggle was turned off (or that lack routing metadata).
  const enabled: QueueDoc[] = [];
  for (const item of items) {
    const type = typeof item.data.type === 'string' ? item.data.type : '';
    const eventId = typeof item.data.eventId === 'string' ? item.data.eventId : '';
    if (!type || !eventId) {
      await deleteDoc(fs, item.docPath);
      result.dropped += 1;
      continue;
    }
    if (!emailEnabledForType(notifications, type)) {
      await deleteDoc(fs, item.docPath);
      result.dropped += 1;
      continue;
    }
    enabled.push(item);
  }
  if (enabled.length === 0) return;

  const cadence =
    notifications.digest === 'daily' || notifications.digest === 'weekly'
      ? notifications.digest
      : null;

  if (cadence) {
    if (isWithinQuietHours(notifications.quietHours, now)) {
      result.deferred += enabled.length;
      return;
    }

    const periodKey = digestPeriodKey(cadence, now);
    let state: Record<string, any> = {};
    try {
      const snap = await fs.doc(`email_digest_state/${recipientId}`).get();
      if (snap?.exists) state = snap.data() ?? {};
    } catch {
      /* first digest run */
    }
    const lastPeriodKey =
      typeof state.lastPeriodKey === 'string' && state.lastPeriodKey
        ? state.lastPeriodKey
        : Number.isFinite(parseDateMs(state.lastSentAt))
          ? digestPeriodKey(cadence, new Date(parseDateMs(state.lastSentAt)))
          : null;
    if (state.cadence === cadence && lastPeriodKey === periodKey) {
      result.deferred += enabled.length;
      return;
    }

    const recipient = await resolveRecipient(recipientId);
    if (!recipient) {
      for (const item of enabled) await deleteDoc(fs, item.docPath);
      result.dropped += enabled.length;
      return;
    }
    if (await isEmailSuppressed(recipient.email)) {
      for (const item of enabled) await deleteDoc(fs, item.docPath);
      result.dropped += enabled.length;
      return;
    }

    const appUrl = emailAppUrl();
    const digestItems: DigestEmailItem[] = enabled.map((item) => ({
      typeLabel: notificationLabelForType(String(item.data.type)),
      senderName: item.data.senderName ?? null,
      content: typeof item.data.content === 'string' ? item.data.content : '',
      url: `${appUrl}${notificationLinkPath(
        String(item.data.type),
        item.data.relatedId ?? undefined,
        item.data.communityId ?? undefined,
      )}`,
    }));
    const settingsUrl = `${appUrl}/settings?tab=notifications`;
    const unsubscribeUrl = unsubscribeUrlFor(recipientId) || settingsUrl;

    const outcome = await sendEmail({
      key: `digest:${recipientId}:${periodKey}`,
      to: recipient.email,
      template: 'digest',
      rendered: digestEmail({
        name: recipient.name,
        cadence,
        items: digestItems,
        appUrl,
        unsubscribeUrl,
        settingsUrl,
      }),
    });

    if (
      outcome.ok ||
      outcome.skipped === 'duplicate' ||
      outcome.skipped === 'suppressed' ||
      outcome.skipped === 'invalid_recipient'
    ) {
      try {
        await fs.doc(`email_digest_state/${recipientId}`).set(
          {
            lastSentAt: now.toISOString(),
            lastPeriodKey: periodKey,
            cadence,
            lastCount: enabled.length,
            updatedAt: now.toISOString(),
          },
          { merge: true },
        );
      } catch (error) {
        console.warn('Could not record email digest state:', recipientId, error);
      }
      for (const item of enabled) await deleteDoc(fs, item.docPath);
      if (outcome.ok) result.digestsSent += 1;
    } else {
      result.deferred += enabled.length;
    }
    return;
  }

  // Realtime (or digest turned off): deliver queued quiet-hours notifications once due.
  for (const item of enabled) {
    const deliverAfter = parseDateMs(item.data.deliverAfter);
    if (Number.isFinite(deliverAfter) && deliverAfter > now.getTime()) {
      result.deferred += 1;
      continue;
    }
    if (isWithinQuietHours(notifications.quietHours, now)) {
      result.deferred += 1;
      continue;
    }

    const outcome = await sendQueuedNotificationEmail({
      recipientId,
      type: String(item.data.type),
      content: typeof item.data.content === 'string' ? item.data.content : '',
      senderName: item.data.senderName ?? null,
      relatedId: item.data.relatedId ?? null,
      communityId: item.data.communityId ?? null,
      eventId: String(item.data.eventId),
    });

    if (outcome.ok) {
      await deleteDoc(fs, item.docPath);
      result.delivered += 1;
    } else if (
      outcome.skipped === 'duplicate' ||
      outcome.skipped === 'suppressed' ||
      outcome.skipped === 'invalid_recipient' ||
      outcome.skipped === 'no_recipient' ||
      outcome.skipped === 'preference'
    ) {
      await deleteDoc(fs, item.docPath);
      result.dropped += 1;
    } else {
      result.deferred += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// Event reminders
// ---------------------------------------------------------------------------

const REMINDER_LEADS: Record<string, { ms: number; label: string }> = {
  '10m': { ms: 10 * 60_000, label: 'in 10 minutes' },
  '1h': { ms: HOUR_MS, label: 'in 1 hour' },
  '1d': { ms: DAY_MS, label: 'tomorrow' },
};

export async function processEventReminderEmails(
  now: Date = new Date(),
): Promise<ReminderJobResult> {
  const result: ReminderJobResult = { ok: true, events: 0, sent: 0, queued: 0, skipped: 0, errors: 0 };
  if (!notixConfigured()) return result;

  const fs = safeFirestore();
  if (!fs) {
    result.ok = false;
    return result;
  }

  let events: Array<{ id: string; data: Record<string, any> }>;
  try {
    events = await readCollection(fs, 'events', 200);
  } catch (error) {
    result.ok = false;
    result.errors += 1;
    console.error('Could not read events for reminders:', error);
    return result;
  }

  const nowMs = now.getTime();
  const horizonMs = nowMs + DAY_MS + HOUR_MS;

  for (const event of events) {
    const data = event.data;
    if (data.status === 'cancelled' || data.status === 'ended' || data.status === 'completed') continue;
    const startMs = parseDateMs(data.startDate);
    if (!Number.isFinite(startMs) || startMs <= nowMs || startMs > horizonMs) continue;
    const untilStart = startMs - nowMs;
    const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Event';

    const recipientIds = new Set<string>();
    if (typeof data.hostId === 'string' && data.hostId) recipientIds.add(data.hostId);
    try {
      const registrations = await readCollection(fs, `events/${event.id}/registrations`, 500);
      for (const reg of registrations) {
        const uid =
          typeof reg.data.userId === 'string' && reg.data.userId
            ? reg.data.userId
            : reg.id;
        if (uid) recipientIds.add(uid);
      }
    } catch {
      /* registrations are optional */
    }
    if (recipientIds.size === 0) continue;
    result.events += 1;

    const startsAt = new Date(startMs).toISOString();
    const locationName =
      typeof data.locationName === 'string' && data.locationName.trim()
        ? data.locationName.trim()
        : null;
    const isOnline = data.isOffline !== true;

    for (const uid of recipientIds) {
      try {
        const settings = await loadUserSettings(uid).catch(() => null);
        const lead = settings?.events?.reminders ?? '1h';
        if (lead === 'none') {
          result.skipped += 1;
          continue;
        }
        const leadSpec = REMINDER_LEADS[lead];
        if (!leadSpec) {
          result.skipped += 1;
          continue;
        }
        if (untilStart > leadSpec.ms) {
          result.skipped += 1;
          continue;
        }

        const reminderKey = `event-reminder:${event.id}:${uid}:${lead}`;
        const outcome = await sendEventReminderEmail({
          recipientId: uid,
          eventId: event.id,
          reminderKey,
          eventTitle: title,
          startsAt,
          leadLabel: leadSpec.label,
          locationName,
          isOnline,
        });
        if (outcome.ok) result.sent += 1;
        else if (Boolean(outcome.skipped?.startsWith('queued'))) result.queued += 1;
        else result.skipped += 1;
      } catch (error) {
        result.errors += 1;
        console.warn('Event reminder failed for', event.id, uid, error);
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Boost / promotion expiry reminders
// ---------------------------------------------------------------------------

export async function processBoostExpiryEmails(
  now: Date = new Date(),
): Promise<BoostExpiryJobResult> {
  const result: BoostExpiryJobResult = { ok: true, scanned: 0, sent: 0, errors: 0 };
  if (!notixConfigured()) return result;

  const nowMs = now.getTime();
  const horizonMs = nowMs + DAY_MS;
  const appUrl = emailAppUrl();

  // Event boosts live in Firestore: `boosts/{orderId}` and `events/{eventId}.promotion`.
  const fs = safeFirestore();
  if (fs) {
    let boosts: Array<{ id: string; data: Record<string, any> }> = [];
    try {
      boosts = await readCollection(fs, 'boosts', 500);
    } catch {
      boosts = [];
    }
    for (const boost of boosts) {
      const uid = typeof boost.data.uid === 'string' ? boost.data.uid : '';
      const eventId = typeof boost.data.eventId === 'string' ? boost.data.eventId : '';
      if (!uid || !eventId || !boost.id) continue;
      try {
        const eventSnap = await fs.doc(`events/${eventId}`).get();
        if (!eventSnap?.exists) continue;
        const event = eventSnap.data() ?? {};
        const promotion = event.promotion;
        if (!promotion || promotion.status !== 'active') continue;
        // When several boosts were stacked, only the order that owns the current end date reminds.
        if (typeof promotion.orderId === 'string' && promotion.orderId !== boost.id) continue;
        const endsMs = parseDateMs(promotion.endsAt ?? boost.data.expiresAt);
        if (!Number.isFinite(endsMs) || endsMs <= nowMs || endsMs > horizonMs) continue;

        result.scanned += 1;
        const recipient = await resolveRecipient(uid);
        if (!recipient) continue;
        const outcome = await sendEmail({
          key: `boost-expiry:${boost.id}:24h`,
          to: recipient.email,
          template: 'boost_expiry',
          rendered: boostExpiryEmail({
            name: recipient.name,
            kind: 'event',
            targetName:
              typeof event.title === 'string' && event.title.trim() ? event.title.trim() : 'Your event',
            endsAt: new Date(endsMs).toISOString(),
            renewUrl: `${appUrl}/events/${eventId}`,
            appUrl,
          }),
        });
        if (outcome.ok) result.sent += 1;
      } catch (error) {
        result.errors += 1;
        console.warn('Event boost expiry email failed for', boost.id, error);
      }
    }
  }

  // Product promotions live in Supabase (`products.promoted_until`).
  try {
    const { data, error } = await supabaseAdmin()
      .from('products')
      .select('id, title, creator_uid, promoted_until, promoted_order_id')
      .not('promoted_until', 'is', null)
      .gt('promoted_until', now.toISOString())
      .lte('promoted_until', new Date(horizonMs).toISOString())
      .limit(200);
    if (error) throw error;
    for (const product of Array.isArray(data) ? data : []) {
      const uid = product.creator_uid ? String(product.creator_uid) : '';
      const endsMs = parseDateMs(product.promoted_until);
      if (!uid || !Number.isFinite(endsMs)) continue;
      result.scanned += 1;
      try {
        const recipient = await resolveRecipient(uid);
        if (!recipient) continue;
        const keyRef = product.promoted_order_id || product.id;
        const outcome = await sendEmail({
          key: `boost-expiry:${keyRef}:24h`,
          to: recipient.email,
          template: 'boost_expiry',
          rendered: boostExpiryEmail({
            name: recipient.name,
            kind: 'product',
            targetName:
              typeof product.title === 'string' && product.title.trim()
                ? product.title
                : 'Your product',
            endsAt: new Date(endsMs).toISOString(),
            renewUrl: `${appUrl}/products/${product.id}`,
            appUrl,
          }),
        });
        if (outcome.ok) result.sent += 1;
      } catch (error) {
        result.errors += 1;
        console.warn('Product promotion expiry email failed for', product.id, error);
      }
    }
  } catch (error) {
    result.errors += 1;
    console.warn('Could not scan product promotions for expiry emails:', error);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Phase 3: lifecycle tips/re-engagement, review requests and the daily ops summary
// ---------------------------------------------------------------------------

async function readUserLifecycleRows(): Promise<Array<Record<string, any>>> {
  try {
    const { data } = await supabaseAdmin()
      .from('users')
      .select('id, created_at, updated_at, settings')
      .limit(500);
    return Array.isArray(data) ? (data as Array<Record<string, any>>) : [];
  } catch {
    return [];
  }
}

export async function processLifecycleEmails(now: Date = new Date()): Promise<LifecycleJobResult> {
  const result: LifecycleJobResult = { ok: true, scanned: 0, sent: 0, skipped: 0, errors: 0 };
  if (!notixConfigured()) return result;

  const rows = await readUserLifecycleRows();
  const nowMs = now.getTime();
  const monthKey = now.toISOString().slice(0, 7);

  for (const row of rows) {
    const uid = typeof row?.id === 'string' ? row.id : '';
    if (!uid) continue;
    result.scanned += 1;
    try {
      const createdMs = parseDateMs(row.created_at);
      const activityMs = parseDateMs(row.updated_at) || createdMs;
      if (!Number.isFinite(createdMs)) {
        result.skipped += 1;
        continue;
      }
      const ageDays = (nowMs - createdMs) / DAY_MS;

      if (ageDays >= 1 && ageDays < 7) {
        const outcome = await sendLifecycleEmail({
          uid,
          campaign: 'onboarding',
          tipNumber: 1,
          key: `lifecycle:onboarding:1:${uid}`,
        });
        if (outcome.ok) result.sent += 1;
        else result.skipped += 1;
        continue;
      }
      if (ageDays >= 7 && ageDays < 14) {
        const outcome = await sendLifecycleEmail({
          uid,
          campaign: 'onboarding',
          tipNumber: 2,
          key: `lifecycle:onboarding:2:${uid}`,
        });
        if (outcome.ok) result.sent += 1;
        else result.skipped += 1;
        continue;
      }
      if (Number.isFinite(activityMs) && nowMs - activityMs >= 30 * DAY_MS) {
        const outcome = await sendLifecycleEmail({
          uid,
          campaign: 're_engagement',
          key: `lifecycle:re_engagement:${uid}:${monthKey}`,
        });
        if (outcome.ok) result.sent += 1;
        else result.skipped += 1;
        continue;
      }
      result.skipped += 1;
    } catch (error) {
      result.errors += 1;
      console.warn('Lifecycle email failed for', uid, error);
    }
  }
  return result;
}

export async function processReviewRequestEmails(
  now: Date = new Date(),
): Promise<ReviewRequestJobResult> {
  const result: ReviewRequestJobResult = { ok: true, scanned: 0, sent: 0, queued: 0, skipped: 0, errors: 0 };
  if (!notixConfigured()) return result;

  const cutoffIso = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const oldestIso = new Date(now.getTime() - 14 * DAY_MS).toISOString();
  let orders: Array<Record<string, any>> = [];
  try {
    const { data, error } = await supabaseAdmin()
      .from('orders')
      .select('id, buyer_id, target_id, paid_at, created_at')
      .eq('kind', 'product')
      .eq('status', 'paid')
      .gt('paid_at', oldestIso)
      .lte('paid_at', cutoffIso)
      .limit(200);
    if (error) throw error;
    orders = Array.isArray(data) ? (data as Array<Record<string, any>>) : [];
  } catch (error) {
    console.warn('Could not scan paid orders for review requests:', error);
    return result;
  }

  const db = supabaseAdmin();
  for (const order of orders) {
    const orderId = order?.id ? String(order.id) : '';
    const buyerId = order?.buyer_id ? String(order.buyer_id) : '';
    if (!orderId || !buyerId) continue;
    result.scanned += 1;
    try {
      let productIds: string[] = [];
      try {
        const { data: items } = await db
          .from('order_items')
          .select('product_id')
          .eq('order_id', orderId);
        productIds = [
          ...new Set(
            (Array.isArray(items) ? items : [])
              .map((item: any) => (item?.product_id ? String(item.product_id) : ''))
              .filter(Boolean),
          ),
        ];
      } catch {
        productIds = [];
      }
      if (productIds.length === 0 && order.target_id) productIds = [String(order.target_id)];

      for (const productId of productIds) {
        let reviewed = false;
        try {
          const { data: review } = await db
            .from('product_reviews')
            .select('id')
            .eq('product_id', productId)
            .eq('user_id', buyerId)
            .maybeSingle();
          reviewed = Boolean(review);
        } catch {
          reviewed = false;
        }
        if (reviewed) {
          result.skipped += 1;
          continue;
        }

        let product: Record<string, any> | null = null;
        try {
          const { data } = await db
            .from('products')
            .select('id, title, status')
            .eq('id', productId)
            .maybeSingle();
          product = (data as Record<string, any>) ?? null;
        } catch {
          product = null;
        }
        if (!product || product.status !== 'published') {
          result.skipped += 1;
          continue;
        }

        const outcome = await sendReviewRequestForOrder({
          orderId,
          buyerId,
          productId,
          productTitle: String(product.title || 'your purchase'),
        });
        if (outcome.ok) result.sent += 1;
        else if (Boolean(outcome.skipped?.startsWith('queued'))) result.queued += 1;
        else result.skipped += 1;
      }
    } catch (error) {
      result.errors += 1;
      console.warn('Review request email failed for order', orderId, error);
    }
  }
  return result;
}

export async function processOpsDailySummary(
  now: Date = new Date(),
): Promise<OpsSummaryJobResult> {
  const result: OpsSummaryJobResult = { ok: true, sent: false, errors: 0 };
  if (!notixConfigured()) {
    result.skipped = 'not_configured';
    return result;
  }
  if (opsRecipients().length === 0) {
    result.skipped = 'no_ops_recipient';
    return result;
  }

  const endMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startMs = endMs - DAY_MS;
  const dateKey = new Date(startMs).toISOString().slice(0, 10);
  result.dateLabel = dateKey;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  const revenueByCurrency = new Map<string, { grossCents: number; orders: number; refundsCents: number }>();
  const payoutByCurrency = new Map<string, { paidCents: number; failedCents: number; count: number; failedCount: number }>();
  const db = supabaseAdmin();

  try {
    const { data: orders } = await db
      .from('orders')
      .select('id, total_cents, currency, status, paid_at')
      .not('paid_at', 'is', null)
      .gt('paid_at', new Date(startMs - 1).toISOString())
      .lte('paid_at', endIso)
      .limit(1000);
    for (const order of Array.isArray(orders) ? orders : []) {
      const paidMs = parseDateMs(order?.paid_at);
      if (!Number.isFinite(paidMs) || paidMs < startMs || paidMs >= endMs) continue;
      const status = String(order?.status || '');
      if (status !== 'paid' && status !== 'partially_refunded' && status !== 'refunded') continue;
      const currency = String(order?.currency || 'NGN').toUpperCase();
      const row = revenueByCurrency.get(currency) ?? { grossCents: 0, orders: 0, refundsCents: 0 };
      row.grossCents += Number(order?.total_cents) || 0;
      row.orders += 1;
      revenueByCurrency.set(currency, row);
    }
  } catch (error) {
    result.errors += 1;
    console.warn('Could not aggregate daily revenue:', error);
  }

  try {
    const { data: refunds } = await db
      .from('order_refunds')
      .select('amount_cents, currency, status, created_at')
      .eq('status', 'succeeded')
      .gt('created_at', new Date(startMs - 1).toISOString())
      .lte('created_at', endIso)
      .limit(500);
    for (const refund of Array.isArray(refunds) ? refunds : []) {
      const createdMs = parseDateMs(refund?.created_at);
      if (!Number.isFinite(createdMs) || createdMs < startMs || createdMs >= endMs) continue;
      const currency = String(refund?.currency || 'NGN').toUpperCase();
      const row = revenueByCurrency.get(currency) ?? { grossCents: 0, orders: 0, refundsCents: 0 };
      row.refundsCents += Number(refund?.amount_cents) || 0;
      revenueByCurrency.set(currency, row);
    }
  } catch {
    /* refunds are optional */
  }

  try {
    const { data: payouts } = await db
      .from('creator_payouts')
      .select('amount_cents, currency, status, created_at, paid_at')
      .gt('created_at', new Date(startMs - 1).toISOString())
      .lte('created_at', endIso)
      .limit(500);
    for (const payout of Array.isArray(payouts) ? payouts : []) {
      const currency = String(payout?.currency || 'NGN').toUpperCase();
      const row = payoutByCurrency.get(currency) ?? {
        paidCents: 0,
        failedCents: 0,
        count: 0,
        failedCount: 0,
      };
      const status = String(payout?.status || '');
      if (status === 'paid') {
        row.paidCents += Number(payout?.amount_cents) || 0;
        row.count += 1;
      } else if (status === 'failed') {
        row.failedCents += Number(payout?.amount_cents) || 0;
        row.failedCount += 1;
      } else {
        continue;
      }
      payoutByCurrency.set(currency, row);
    }
  } catch (error) {
    result.errors += 1;
    console.warn('Could not aggregate daily payouts:', error);
  }

  const outcome = await sendOpsDailySummary({
    dateKey,
    dateLabel: dateKey,
    revenue: [...revenueByCurrency.entries()].map(([currency, row]) => ({
      currency,
      grossCents: row.grossCents,
      orders: row.orders,
      refundsCents: row.refundsCents,
    })),
    payouts: [...payoutByCurrency.entries()].map(([currency, row]) => ({
      currency,
      paidCents: row.paidCents,
      failedCents: row.failedCents,
      count: row.count,
      failedCount: row.failedCount,
    })),
  });
  result.sent = outcome.ok;
  result.skipped = outcome.skipped ?? null;
  return result;
}

// ---------------------------------------------------------------------------
// Orchestrator (called from the nightly reconcile cron and the explicit endpoints)
// ---------------------------------------------------------------------------

export async function processEmailJobs(now: Date = new Date()): Promise<EmailJobsResult> {
  const normalize = <T extends { ok: boolean }>(value: unknown, fallback: T): T =>
    value && typeof value === 'object' ? (value as T) : fallback;

  const [digests, reminders, boosts, lifecycle, reviews, opsSummary] = await Promise.all([
    processEmailDigests(now).catch((error) => {
      console.error('Digest job failed:', error);
      return normalize<DigestJobResult>(null, {
        ok: false,
        scanned: 0,
        digestsSent: 0,
        delivered: 0,
        dropped: 0,
        deferred: 0,
        errors: 1,
      });
    }),
    processEventReminderEmails(now).catch((error) => {
      console.error('Reminder job failed:', error);
      return normalize<ReminderJobResult>(null, {
        ok: false,
        events: 0,
        sent: 0,
        queued: 0,
        skipped: 0,
        errors: 1,
      });
    }),
    processBoostExpiryEmails(now).catch((error) => {
      console.error('Boost expiry job failed:', error);
      return normalize<BoostExpiryJobResult>(null, { ok: false, scanned: 0, sent: 0, errors: 1 });
    }),
    processLifecycleEmails(now).catch((error) => {
      console.error('Lifecycle email job failed:', error);
      return normalize<LifecycleJobResult>(null, {
        ok: false,
        scanned: 0,
        sent: 0,
        skipped: 0,
        errors: 1,
      });
    }),
    processReviewRequestEmails(now).catch((error) => {
      console.error('Review request job failed:', error);
      return normalize<ReviewRequestJobResult>(null, {
        ok: false,
        scanned: 0,
        sent: 0,
        queued: 0,
        skipped: 0,
        errors: 1,
      });
    }),
    processOpsDailySummary(now).catch((error) => {
      console.error('Ops daily summary job failed:', error);
      return normalize<OpsSummaryJobResult>(null, { ok: false, sent: false, errors: 1 });
    }),
  ]);

  return {
    ok: digests.ok && reminders.ok && boosts.ok && lifecycle.ok && reviews.ok && opsSummary.ok,
    digests,
    reminders,
    boosts,
    lifecycle,
    reviews,
    opsSummary,
  };
}
