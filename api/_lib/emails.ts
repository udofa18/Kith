/**
 * High-level email service: recipient lookup, suppression, idempotent logging, preference checks
 * and the transactional helpers called from payments and API routes.
 *
 * Everything here is best-effort by design. Payment fulfilment and user actions must never fail
 * because an email could not be sent, so callers catch errors and this module never throws for
 * provider/network issues.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { firebaseApp, firestoreAdmin } from './firebaseApp.js';
import { supabaseAdmin } from './supabaseAdmin.js';
import { notixConfigured, sendNotixEmail } from './notix.js';
import {
  accountDeletionCompletedEmail,
  activityNotificationEmail,
  backInStockEmail,
  boostExpiryEmail,
  boostReceiptEmail,
  communityAcceptedEmail,
  dataExportReadyEmail,
  disputeEmail,
  downloadReadyEmail,
  eventReminderEmail,
  eventUpdateEmail,
  lifecycleEmail,
  loveContributionAlertEmail,
  loveContributionReceiptEmail,
  loveMilestoneEmail,
  membershipReminderEmail,
  newArticleEmail,
  newSaleEmail,
  notificationEmail,
  opsAlertEmail,
  opsDailySummaryEmail,
  orderReceiptEmail,
  passwordResetEmail,
  paymentFailedEmail,
  payoutUpdateEmail,
  priceDropEmail,
  refundUpdateEmail,
  reviewRequestEmail,
  securityAlertEmail,
  subscriptionUpdateEmail,
  supportAcknowledgementEmail,
  supportForwardEmail,
  welcomeEmail,
  type DisputeStatus,
  type EmailLineItem,
  type LifecycleCampaign,
  type MembershipReminderStage,
  type OpsAlertField,
  type RenderedEmail,
} from './emailTemplates.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PLACEHOLDER_SUFFIX = '@users.kith.local';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SENDING_STALE_MS = 10 * 60 * 1000;

export function emailAppUrl(): string {
  return (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (!email || email.endsWith(PLACEHOLDER_SUFFIX) || !EMAIL_RE.test(email)) return null;
  return email;
}

function safeFirestore() {
  try {
    return firestoreAdmin();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Suppression & delivery state
// ---------------------------------------------------------------------------

export function suppressionDocId(email: string): string {
  return sha256(email.trim().toLowerCase());
}

export function deliveryDocId(providerEmailId: string): string {
  return sha256(providerEmailId);
}

export function logDocId(key: string): string {
  return sha256(key);
}

export async function isEmailSuppressed(email: string): Promise<boolean> {
  const fs = safeFirestore();
  if (!fs) return false;
  try {
    const snap = await fs.doc(`email_suppressions/${suppressionDocId(email)}`).get();
    return Boolean(snap?.exists);
  } catch {
    return false;
  }
}

export async function suppressEmail(
  email: string,
  reason: string,
  meta: Record<string, unknown> = {},
): Promise<void> {
  const address = normalizeEmail(email);
  if (!address) return;
  const fs = safeFirestore();
  if (!fs) return;
  try {
    await fs.doc(`email_suppressions/${suppressionDocId(address)}`).set(
      {
        email: address,
        reason,
        ...meta,
        suppressedAt: new Date().toISOString(),
      },
      { merge: true },
    );
  } catch (error) {
    console.warn('Could not record email suppression:', error);
  }
}

// ---------------------------------------------------------------------------
// Recipient lookup
// ---------------------------------------------------------------------------

export interface EmailRecipient {
  email: string;
  name: string;
}

/** Looks up a member's real contact address from Supabase, falling back to Firebase Auth. */
export async function resolveRecipient(uid: string): Promise<EmailRecipient | null> {
  if (!uid) return null;

  try {
    const { data } = await supabaseAdmin()
      .from('users')
      .select('email, display_name, username')
      .eq('id', uid)
      .maybeSingle();
    const email = normalizeEmail(data?.email);
    if (email) {
      const name =
        (typeof data?.display_name === 'string' && data.display_name.trim()) ||
        (typeof data?.username === 'string' && data.username.trim()) ||
        email.split('@')[0];
      return { email, name };
    }
  } catch (error) {
    console.warn('Email recipient lookup in Supabase failed:', error);
  }

  try {
    const user = await firebaseApp().auth().getUser(uid);
    const email = normalizeEmail(user.email);
    if (!email) return null;
    const name =
      (user.displayName && user.displayName.trim()) || email.split('@')[0] || 'there';
    return { email, name };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Core send with idempotency log
// ---------------------------------------------------------------------------

export interface SendEmailOptions {
  /** Stable key per logical send, e.g. `order:<id>:buyer-receipt`. */
  key: string;
  to: string;
  template: string;
  rendered: RenderedEmail;
  replyTo?: string;
  headers?: Record<string, string>;
}

export interface SendEmailOutcome {
  ok: boolean;
  skipped?: string;
  emailId?: string;
  error?: string;
}

/**
 * Sends one rendered email, deduplicating on `key` via Firestore `email_logs` and Notix's
 * `Idempotency-Key`. Failed sends can be retried; sent/recently-sending keys are skipped.
 */
export async function sendEmail(options: SendEmailOptions): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };

  const email = normalizeEmail(options.to);
  if (!email) return { ok: false, skipped: 'invalid_recipient' };

  if (await isEmailSuppressed(email)) return { ok: false, skipped: 'suppressed' };

  const fs = safeFirestore();
  const logRef = fs ? fs.doc(`email_logs/${logDocId(options.key)}`) : null;
  if (logRef) {
    try {
      const existing = await logRef.get();
      if (existing?.exists) {
        const data = existing.data() || {};
        if (data.status === 'sent') return { ok: false, skipped: 'duplicate' };
        if (
          data.status === 'sending' &&
          Date.now() - Date.parse(String(data.updatedAt || '')) < SENDING_STALE_MS
        ) {
          return { ok: false, skipped: 'duplicate' };
        }
      }
      await logRef.set(
        {
          key: options.key,
          template: options.template,
          to: email,
          status: 'sending',
          updatedAt: new Date().toISOString(),
        },
        { merge: true },
      );
    } catch (error) {
      console.warn('Email log check failed; sending anyway:', error);
    }
  }

  const result = await sendNotixEmail({
    to: email,
    subject: options.rendered.subject,
    html: options.rendered.html,
    text: options.rendered.text,
    replyTo: options.replyTo || process.env.NOTIX_REPLY_TO || undefined,
    headers: options.headers,
    idempotencyKey: options.key,
  });

  const now = new Date().toISOString();
  if (result.ok) {
    if (logRef) {
      try {
        await logRef.set(
          {
            status: 'sent',
            providerEmailId: result.emailId ?? null,
            sentAt: now,
            error: null,
            updatedAt: now,
          },
          { merge: true },
        );
      } catch (error) {
        console.warn('Could not update email log:', error);
      }
    }
    if (result.emailId && fs) {
      try {
        await fs.doc(`email_delivery/${deliveryDocId(result.emailId)}`).set(
          {
            emailId: result.emailId,
            key: options.key,
            template: options.template,
            to: email,
            status: 'sent',
            updatedAt: now,
          },
          { merge: true },
        );
      } catch {
        /* delivery tracking is best-effort */
      }
    }
    return { ok: true, emailId: result.emailId };
  }

  if (result.skipped === 'not_configured') return { ok: false, skipped: 'not_configured' };

  if (logRef) {
    try {
      await logRef.set(
        {
          status: 'failed',
          error: result.error || 'Notix send failed',
          updatedAt: now,
        },
        { merge: true },
      );
    } catch {
      /* ignore log write failure */
    }
  }
  return { ok: false, error: result.error || 'Notix send failed' };
}

// ---------------------------------------------------------------------------
// Account & security emails
// ---------------------------------------------------------------------------

export async function sendWelcomeEmail(uid: string): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(uid);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  return sendEmail({
    key: `welcome:${uid}`,
    to: recipient.email,
    template: 'welcome',
    rendered: welcomeEmail({ name: recipient.name, appUrl: emailAppUrl() }),
  });
}

const SECURITY_ALERTS: Record<string, { title: string; detail: string }> = {
  password_changed: {
    title: 'Password changed',
    detail:
      'Your Kith password was changed. If you did not make this change, reset your password and contact support immediately.',
  },
  email_added: {
    title: 'Sign-in email added',
    detail:
      'A new email and password sign-in was added to your Kith account. If you did not make this change, contact support immediately.',
  },
  sign_in_new_device: {
    title: 'New sign-in',
    detail:
      'Your Kith account was signed in to from a new device or location. If this was not you, change your password right away.',
  },
  suspicious_activity: {
    title: 'Suspicious sign-in activity',
    detail:
      'We noticed a sign-in from an unusual location or time zone. If this was not you, change your password and contact support immediately.',
  },
  account_deletion_requested: {
    title: 'Account deletion requested',
    detail:
      'We received a request to delete your Kith account. Our team will review it and confirm before anything is removed. If you did not request this, contact support immediately.',
  },
  account_restricted: {
    title: 'Account restricted',
    detail:
      'Your Kith account has been restricted for violating our Community Guidelines. Sign in to review your account or contact support.',
  },
  account_reinstated: {
    title: 'Account reinstated',
    detail:
      'Your Kith account restriction has been lifted. You can use Kith again.',
  },
};

export function securityAlertDefinition(event: string): { title: string; detail: string } | null {
  return SECURITY_ALERTS[event] || null;
}

export async function sendSecurityAlertToUser(
  uid: string,
  event: string,
  detailOverride?: string,
  keyId?: string | null,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const alert = securityAlertDefinition(event);
  if (!alert) return { ok: false, skipped: 'unknown_event' };

  const recipient = await resolveRecipient(uid);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };

  return sendEmail({
    key: `security:${event}:${uid}:${keyId || randomUUID()}`,
    to: recipient.email,
    template: 'security_alert',
    rendered: securityAlertEmail({
      name: recipient.name,
      title: alert.title,
      detail: detailOverride?.trim().slice(0, 500) || alert.detail,
      occurredAt: new Date().toISOString(),
      appUrl: emailAppUrl(),
      actionUrl: `${emailAppUrl()}/settings`,
      actionLabel: 'Review account security',
    }),
  });
}

// ---------------------------------------------------------------------------
// Activity email unsubscribe links
// ---------------------------------------------------------------------------

const NOTIFICATION_CATEGORIES = [
  'social',
  'messages',
  'communities',
  'events',
  'marketplace',
  'challenges',
  'rewards',
  'platform',
] as const;

function unsubscribeSecret(): string | null {
  const secret =
    process.env.EMAIL_UNSUBSCRIBE_SECRET ||
    process.env.NOTIX_WEBHOOK_SECRET ||
    process.env.NOTIX_API_KEY;
  return secret && secret.trim() ? secret.trim() : null;
}

export function createUnsubscribeToken(uid: string): string | null {
  const secret = unsubscribeSecret();
  if (!secret || !uid) return null;
  const payload = Buffer.from(uid, 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyUnsubscribeToken(token: string): string | null {
  const secret = unsubscribeSecret();
  if (!secret || typeof token !== 'string') return null;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  try {
    const uid = Buffer.from(payload, 'base64url').toString('utf8');
    return uid || null;
  } catch {
    return null;
  }
}

export function unsubscribeUrlFor(uid: string): string | null {
  const token = createUnsubscribeToken(uid);
  return token ? `${emailAppUrl()}/api/email/unsubscribe?token=${encodeURIComponent(token)}` : null;
}

/** Turns off every activity email category and digest for a member (one-click unsubscribe). */
export async function applyActivityEmailUnsubscribe(uid: string): Promise<boolean> {
  if (!uid) return false;
  const settings = (await loadUserSettings(uid)) ?? {};
  const notifications = settings.notifications ?? {};
  const matrix: Record<string, { inApp?: boolean; push?: boolean; email?: boolean }> = {
    ...(notifications.matrix ?? {}),
  };
  for (const category of NOTIFICATION_CATEGORIES) {
    matrix[category] = { ...(matrix[category] ?? {}), email: false };
  }
  const nextSettings: UserSettingsShape = {
    ...settings,
    notifications: { ...notifications, matrix, digest: 'off' },
  };

  let wrote = false;
  const fs = safeFirestore();
  if (fs) {
    try {
      await fs.doc(`users/${uid}`).set({ settings: nextSettings }, { merge: true });
      wrote = true;
    } catch (error) {
      console.warn('Firestore unsubscribe update failed:', error);
    }
  }
  try {
    const { error } = await supabaseAdmin()
      .from('users')
      .update({ settings: nextSettings })
      .eq('id', uid);
    if (!error) wrote = true;
  } catch {
    /* Supabase mirror is best-effort */
  }
  return wrote;
}

export async function sendPasswordResetEmailTo(
  email: string,
  resetUrl: string,
  name?: string | null,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const address = normalizeEmail(email);
  if (!address) return { ok: false, skipped: 'invalid_recipient' };
  return sendEmail({
    key: `password-reset:${sha256(address)}:${randomUUID()}`,
    to: address,
    template: 'password_reset',
    rendered: passwordResetEmail({ name, resetUrl }),
  });
}

export async function sendPayoutAccountChangedEmail(
  uid: string,
  account: { accountName?: string | null; accountLast4?: string | null },
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(uid);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  const label = account.accountName?.trim() || 'a bank account';
  const last4 = account.accountLast4?.trim();
  const destination = last4 ? `${label} ending in ${last4}` : label;
  return sendEmail({
    key: `security:payout-account:${uid}:${randomUUID()}`,
    to: recipient.email,
    template: 'security_alert',
    rendered: securityAlertEmail({
      name: recipient.name,
      title: 'Payout bank account updated',
      detail: `Your payout bank account was updated to ${destination}. If you did not make this change, contact Kith support immediately.`,
      occurredAt: new Date().toISOString(),
      appUrl: emailAppUrl(),
      actionUrl: `${emailAppUrl()}/studio/payouts`,
      actionLabel: 'Review payout settings',
    }),
  });
}

// ---------------------------------------------------------------------------
// Notification preference evaluation (activity emails)
// ---------------------------------------------------------------------------

type SettingsNotificationCategory =
  | 'social'
  | 'messages'
  | 'communities'
  | 'events'
  | 'marketplace'
  | 'challenges'
  | 'rewards'
  | 'platform';

export interface NotificationSettingsShape {
  matrix?: Record<string, { email?: boolean } | undefined>;
  quietHours?: { enabled?: boolean; start?: string; end?: string };
  digest?: string;
  pauseUntil?: string;
}

export interface UserSettingsShape {
  notifications?: NotificationSettingsShape;
  events?: { reminders?: string };
  [key: string]: unknown;
}

const DEFAULT_EMAIL_MATRIX: Record<SettingsNotificationCategory, boolean> = {
  social: false,
  messages: true,
  communities: false,
  events: false,
  marketplace: true,
  challenges: false,
  rewards: false,
  platform: true,
};

/** Mirrors `settingsCategoryForType` in src/lib/notificationTaxonomy.ts. */
export function settingsCategoryForType(type?: string | null): SettingsNotificationCategory {
  switch (type) {
    case 'like':
    case 'comment':
    case 'mention':
    case 'repost':
    case 'quote':
    case 'new_post':
      return 'social';
    case 'message':
    case 'message_request':
      return 'messages';
    case 'channel_mention':
    case 'community':
    case 'community_post':
      return 'communities';
    case 'challenge':
      return 'challenges';
    case 'purchase':
    case 'payout':
      return 'marketplace';
    case 'xp_gift':
    case 'wallet':
      return 'rewards';
    case 'event_invite':
    case 'event_reminder':
    case 'event_update':
      return 'events';
    case 'system':
    default:
      return 'platform';
  }
}

/** True when the category's email column is enabled (defaults mirror the settings UI). */
export function emailEnabledForType(
  settings: NotificationSettingsShape | null | undefined,
  type: string,
): boolean {
  const category = settingsCategoryForType(type);
  const emailEnabled = settings?.matrix?.[category]?.email ?? DEFAULT_EMAIL_MATRIX[category];
  return emailEnabled === true;
}

function minutesFromHHMM(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function isWithinQuietHours(
  quietHours: NotificationSettingsShape['quietHours'],
  now: Date = new Date(),
): boolean {
  if (!quietHours?.enabled) return false;
  const start = minutesFromHHMM(quietHours.start);
  const end = minutesFromHHMM(quietHours.end);
  if (start === null || end === null || start === end) return false;
  // Settings are stored as local wall-clock times; server evaluation uses UTC until per-user
  // timezones are stored.
  const value = now.getUTCHours() * 60 + now.getUTCMinutes();
  return start < end ? value >= start && value < end : value >= start || value < end;
}

/** When the current quiet-hours window ends (UTC), or null when not inside a window. */
export function quietHoursEndsAt(
  quietHours: NotificationSettingsShape['quietHours'],
  now: Date = new Date(),
): Date | null {
  if (!isWithinQuietHours(quietHours, now)) return null;
  const end = minutesFromHHMM(quietHours?.end);
  if (end === null) return null;
  const endAt = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      Math.floor(end / 60),
      end % 60,
      0,
      0,
    ),
  );
  if (endAt.getTime() <= now.getTime()) endAt.setUTCDate(endAt.getUTCDate() + 1);
  return endAt;
}

export interface NotificationEmailDecision {
  allowed: boolean;
  reason?: 'preference' | 'paused' | 'quiet_hours' | 'digest';
}

export function evaluateNotificationPreferences(
  settings: NotificationSettingsShape | null | undefined,
  type: string,
  now: Date = new Date(),
): NotificationEmailDecision {
  if (!emailEnabledForType(settings, type)) return { allowed: false, reason: 'preference' };

  const pauseUntil = settings?.pauseUntil ? Date.parse(settings.pauseUntil) : NaN;
  if (Number.isFinite(pauseUntil) && pauseUntil > now.getTime()) {
    return { allowed: false, reason: 'paused' };
  }

  if (isWithinQuietHours(settings?.quietHours, now)) {
    return { allowed: false, reason: 'quiet_hours' };
  }

  if (settings?.digest === 'daily' || settings?.digest === 'weekly') {
    return { allowed: false, reason: 'digest' };
  }

  return { allowed: true };
}

/** Loads the stored settings object from Supabase, falling back to Firestore. */
export async function loadUserSettings(uid: string): Promise<UserSettingsShape | null> {
  try {
    const { data } = await supabaseAdmin()
      .from('users')
      .select('settings')
      .eq('id', uid)
      .maybeSingle();
    const settings = data?.settings;
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      return settings as UserSettingsShape;
    }
  } catch {
    /* fall through to Firestore */
  }

  const fs = safeFirestore();
  if (!fs) return null;
  try {
    const snap = await fs.doc(`users/${uid}`).get();
    const settings = snap?.exists ? snap.data()?.settings : null;
    return settings && typeof settings === 'object' && !Array.isArray(settings)
      ? (settings as UserSettingsShape)
      : null;
  } catch {
    return null;
  }
}

export async function loadNotificationSettings(
  uid: string,
): Promise<NotificationSettingsShape | null> {
  const settings = await loadUserSettings(uid);
  return settings?.notifications && typeof settings.notifications === 'object'
    ? settings.notifications
    : null;
}

const NOTIFICATION_LABELS: Record<string, string> = {
  like: 'New like',
  comment: 'New comment',
  mention: 'You were mentioned',
  repost: 'New repost',
  quote: 'New quote',
  new_post: 'New post',
  message: 'New message',
  message_request: 'New message request',
  xp_gift: 'You received a gift',
  challenge: 'Challenge update',
  channel_mention: 'Channel mention',
  community: 'Community update',
  community_post: 'Community post',
  purchase: 'Purchase update',
  payout: 'Payout update',
  event_invite: 'Event invite',
  event_reminder: 'Event reminder',
  event_update: 'Event update',
  system: 'Kith update',
  wallet: 'Wallet update',
};

export function notificationLabelForType(type: string): string {
  return NOTIFICATION_LABELS[type] || 'New activity';
}

export function notificationLinkPath(
  type: string,
  relatedId?: string | null,
  communityId?: string | null,
): string {
  if (type === 'message' || type === 'message_request') return '/feed?view=messages';
  if (type === 'channel_mention' || type === 'community' || type === 'community_post') {
    return communityId ? `/community/${communityId}` : '/feed?view=communities';
  }
  if (type === 'event_invite' || type === 'event_reminder' || type === 'event_update') {
    return relatedId ? `/events/${relatedId}` : '/events';
  }
  if (type === 'challenge') {
    return relatedId ? `/challenges/${relatedId}` : '/challenges';
  }
  if (
    (type === 'like' ||
      type === 'comment' ||
      type === 'mention' ||
      type === 'repost' ||
      type === 'quote' ||
      type === 'new_post') &&
    relatedId
  ) {
    return `/post/${relatedId}`;
  }
  if (type === 'xp_gift' || type === 'wallet') return '/feed?view=notifications';
  if (type === 'payout') return '/studio/payouts';
  if (type === 'purchase') return '/library';
  return '/feed?view=notifications';
}

export interface NotificationEmailInput {
  recipientId: string;
  type: string;
  content: string;
  senderName?: string | null;
  relatedId?: string | null;
  communityId?: string | null;
  /** Unique id for this notification event, used as the idempotency key. */
  eventId?: string | null;
}

function queueDocId(recipientId: string, eventId: string): string {
  return sha256(`queue:${recipientId}:${eventId}`);
}

export interface QueuedNotification {
  recipientId: string;
  type: string;
  content: string;
  senderName?: string | null;
  relatedId?: string | null;
  communityId?: string | null;
  eventId: string;
  reason: 'quiet_hours' | 'digest';
  deliverAfter?: string | null;
}

/** Writes a preference-eligible activity email to the queue for quiet-hours/digest delivery. */
export async function queueNotificationEmail(item: QueuedNotification): Promise<boolean> {
  const fs = safeFirestore();
  if (!fs) return false;
  try {
    await fs.doc(`email_digest_queue/${queueDocId(item.recipientId, item.eventId)}`).set(
      {
        recipientId: item.recipientId,
        type: item.type,
        category: settingsCategoryForType(item.type),
        content: item.content.slice(0, 500),
        senderName: item.senderName || null,
        relatedId: item.relatedId || null,
        communityId: item.communityId || null,
        eventId: item.eventId,
        reason: item.reason,
        deliverAfter: item.deliverAfter || null,
        createdAt: new Date().toISOString(),
      },
      { merge: true },
    );
    return true;
  } catch (error) {
    console.warn('Could not queue notification email:', error);
    return false;
  }
}

async function deliverActivity(
  recipient: EmailRecipient,
  input: NotificationEmailInput,
  eventId: string,
): Promise<SendEmailOutcome> {
  return sendEmail({
    key: `notify:${eventId}`,
    to: recipient.email,
    template: 'notification',
    rendered: activityNotificationEmail({
      name: recipient.name,
      type: input.type,
      senderName: input.senderName,
      content: input.content.slice(0, 500),
      appUrl: emailAppUrl(),
      linkPath: notificationLinkPath(input.type, input.relatedId || undefined, input.communityId || undefined),
    }),
  });
}

export async function sendQueuedNotificationEmail(
  item: Omit<QueuedNotification, 'reason' | 'deliverAfter'>,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(item.recipientId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  return deliverActivity(
    recipient,
    {
      recipientId: item.recipientId,
      type: item.type,
      content: item.content,
      senderName: item.senderName,
      relatedId: item.relatedId,
      communityId: item.communityId,
      eventId: item.eventId,
    },
    item.eventId,
  );
}

export async function sendNotificationEmail(input: NotificationEmailInput): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };

  const now = new Date();
  const settings = await loadNotificationSettings(input.recipientId);
  const decision = evaluateNotificationPreferences(settings, input.type, now);
  if (
    !decision.allowed &&
    decision.reason !== 'quiet_hours' &&
    decision.reason !== 'digest'
  ) {
    return { ok: false, skipped: decision.reason };
  }

  const recipient = await resolveRecipient(input.recipientId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };

  const eventId = input.eventId?.trim() || randomUUID();
  if (!decision.allowed) {
    const reason = decision.reason === 'digest' ? 'digest' : 'quiet_hours';
    const queued = await queueNotificationEmail({
      recipientId: input.recipientId,
      type: input.type,
      content: input.content,
      senderName: input.senderName,
      relatedId: input.relatedId,
      communityId: input.communityId,
      eventId,
      reason,
      deliverAfter:
        reason === 'quiet_hours'
          ? quietHoursEndsAt(settings?.quietHours, now)?.toISOString() ?? null
          : null,
    });
    return {
      ok: false,
      skipped: queued
        ? reason === 'digest'
          ? 'queued_digest'
          : 'queued_quiet_hours'
        : 'queue_unavailable',
    };
  }

  return deliverActivity(recipient, input, eventId);
}

export interface EventReminderEmailInput {
  recipientId: string;
  eventId: string;
  reminderKey: string;
  eventTitle: string;
  startsAt: string;
  leadLabel?: string | null;
  locationName?: string | null;
  isOnline?: boolean;
}

/** Sends a dedicated event reminder (or queues it during quiet hours / digest mode). */
export async function sendEventReminderEmail(
  input: EventReminderEmailInput,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };

  const now = new Date();
  const settings = await loadNotificationSettings(input.recipientId);
  const decision = evaluateNotificationPreferences(settings, 'event_reminder', now);
  if (
    !decision.allowed &&
    decision.reason !== 'quiet_hours' &&
    decision.reason !== 'digest'
  ) {
    return { ok: false, skipped: decision.reason };
  }

  const recipient = await resolveRecipient(input.recipientId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };

  if (!decision.allowed) {
    const reason = decision.reason === 'digest' ? 'digest' : 'quiet_hours';
    const queued = await queueNotificationEmail({
      recipientId: input.recipientId,
      type: 'event_reminder',
      content: `reminder: “${input.eventTitle}” starts ${input.leadLabel || 'soon'}`,
      senderName: 'Kith',
      relatedId: input.eventId,
      eventId: input.reminderKey,
      reason,
      deliverAfter:
        reason === 'quiet_hours'
          ? quietHoursEndsAt(settings?.quietHours, now)?.toISOString() ?? null
          : null,
    });
    return { ok: false, skipped: queued ? 'queued' : 'queue_unavailable' };
  }

  return sendEmail({
    key: `notify:${input.reminderKey}`,
    to: recipient.email,
    template: 'event_reminder',
    rendered: eventReminderEmail({
      name: recipient.name,
      eventTitle: input.eventTitle,
      startsAt: input.startsAt,
      leadLabel: input.leadLabel,
      locationName: input.locationName,
      isOnline: input.isOnline,
      url: `${emailAppUrl()}/events/${input.eventId}`,
      appUrl: emailAppUrl(),
    }),
  });
}

// ---------------------------------------------------------------------------
// Payment, payout, refund and subscription emails
// ---------------------------------------------------------------------------

interface OrderEmailRow {
  id: string;
  kind: string;
  buyer_id: string;
  target_id?: string | null;
  total_cents: number;
  currency: string;
  metadata?: any;
  seller_id?: string | null;
  seller_cents?: number | null;
  fee_cents?: number | null;
  funds_held?: boolean | null;
  paid_at?: string | null;
  created_at?: string | null;
}

function orderKindLabel(kind: string, metadata: any, extra?: string | null): string {
  switch (kind) {
    case 'product':
      return 'Marketplace order';
    case 'event_ticket':
      return extra ? `Ticket — ${extra}` : 'Event ticket';
    case 'event_boost':
      return 'Event boost';
    case 'product_boost':
      return 'Product boost';
    case 'community_membership':
      return extra ? `${extra} membership` : 'Community membership';
    case 'platform_subscription':
      return 'Kith Premium';
    case 'love_contribution':
      return 'Send Love contribution';
    default:
      return metadata?.title || 'Kith order';
  }
}

function orderLinkPath(kind: string, targetId?: string | null): string {
  switch (kind) {
    case 'product':
      return '/library';
    case 'event_ticket':
      return targetId ? `/events/${targetId}` : '/app/events';
    case 'community_membership':
      return targetId ? `/community/${targetId}` : '/feed?view=communities';
    case 'platform_subscription':
      return '/billing';
    case 'event_boost':
    case 'product_boost':
      return '/studio';
    default:
      return '/feed';
  }
}

async function firestoreTitle(path: string, field = 'title'): Promise<string | null> {
  const fs = safeFirestore();
  if (!fs) return null;
  try {
    const snap = await fs.doc(path).get();
    const value = snap?.exists ? snap.data()?.[field] : null;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

async function orderLineItems(order: OrderEmailRow): Promise<{ items: EmailLineItem[]; extraLabel: string | null }> {
  const db = supabaseAdmin();
  const fallback: EmailLineItem[] = [{ name: orderKindLabel(order.kind, order.metadata), amountCents: order.total_cents }];

  if (order.kind === 'product') {
    try {
      const { data: rows } = await db
        .from('order_items')
        .select('product_id, unit_price_cents')
        .eq('order_id', order.id);
      const list = Array.isArray(rows) ? rows : [];
      if (list.length === 0) return { items: fallback, extraLabel: null };
      const ids = [...new Set(list.map((row: any) => String(row.product_id)))];
      const { data: products } = await db.from('products').select('id, title').in('id', ids);
      const titles = new Map<string, string>(
        (Array.isArray(products) ? products : []).map((p: any) => [String(p.id), String(p.title || 'Product')]),
      );
      return {
        items: list.map((row: any) => ({
          name: titles.get(String(row.product_id)) || 'Product',
          amountCents: Number(row.unit_price_cents) || 0,
        })),
        extraLabel: null,
      };
    } catch {
      return { items: fallback, extraLabel: null };
    }
  }

  if (order.kind === 'event_ticket' && order.target_id) {
    const title = await firestoreTitle(`events/${order.target_id}`);
    return {
      items: [{ name: title ? `Ticket — ${title}` : 'Event ticket', amountCents: order.total_cents }],
      extraLabel: title,
    };
  }

  if (order.kind === 'community_membership' && order.target_id) {
    const name = await firestoreTitle(`communities/${order.target_id}`, 'name');
    return {
      items: [{ name: name ? `${name} membership` : 'Community membership', amountCents: order.total_cents }],
      extraLabel: name,
    };
  }

  if (order.kind === 'platform_subscription') {
    const interval = order.metadata?.interval === 'year' ? 'yearly' : 'monthly';
    return {
      items: [{ name: `Kith Premium (${interval})`, amountCents: order.total_cents }],
      extraLabel: null,
    };
  }

  if (order.kind === 'event_boost' || order.kind === 'product_boost') {
    const tier = typeof order.metadata?.tierId === 'string' ? ` (${order.metadata.tierId})` : '';
    return {
      items: [{ name: `${orderKindLabel(order.kind, order.metadata)}${tier}`, amountCents: order.total_cents }],
      extraLabel: null,
    };
  }

  return { items: fallback, extraLabel: null };
}

const BOOST_TIER_LABELS: Record<string, string> = {
  feed_3d: 'Feed boost · 3 days',
  spotlight_3d: 'Spotlight · 3 days',
  spotlight_7d: 'Spotlight · 7 days',
  promo_7d: 'Promoted · 7 days',
  promo_30d: 'Promoted · 30 days',
};

function boostTierLabel(tierId: unknown, kind: string): string {
  if (typeof tierId === 'string' && BOOST_TIER_LABELS[tierId]) return BOOST_TIER_LABELS[tierId];
  if (typeof tierId === 'string' && tierId.trim()) return tierId.replace(/_/g, ' ');
  return kind === 'event_boost' ? 'Event boost' : 'Product promotion';
}

async function boostReceiptInfo(row: OrderEmailRow): Promise<{
  targetName: string;
  tierLabel: string;
  endsAt: string | null;
  url: string;
}> {
  const appUrl = emailAppUrl();
  const tierLabel = boostTierLabel(row.metadata?.tierId, row.kind);
  if (row.kind === 'event_boost' && row.target_id) {
    let targetName = 'Your event';
    let endsAt: string | null = null;
    const fs = safeFirestore();
    if (fs) {
      try {
        const snap = await fs.doc(`events/${row.target_id}`).get();
        if (snap?.exists) {
          const event = snap.data() ?? {};
          if (typeof event.title === 'string' && event.title.trim()) targetName = event.title.trim();
          const promotion = event.promotion;
          if (promotion?.status === 'active' && typeof promotion.endsAt === 'string') {
            endsAt = promotion.endsAt;
          }
        }
      } catch {
        /* fall back to generic copy */
      }
    }
    return { targetName, tierLabel, endsAt, url: `${appUrl}/events/${row.target_id}` };
  }
  if (row.kind === 'product_boost' && row.target_id) {
    let targetName = 'Your product';
    let endsAt: string | null = null;
    try {
      const { data: product } = await supabaseAdmin()
        .from('products')
        .select('title, promoted_until')
        .eq('id', row.target_id)
        .maybeSingle();
      if (product?.title) targetName = String(product.title);
      if (typeof product?.promoted_until === 'string') endsAt = product.promoted_until;
    } catch {
      /* fall back to generic copy */
    }
    return { targetName, tierLabel, endsAt, url: `${appUrl}/products/${row.target_id}` };
  }
  return { targetName: 'Your promotion', tierLabel, endsAt: null, url: `${appUrl}/studio` };
}

/** Sends the buyer receipt and seller sale alert for a paid order. Idempotent per order/role. */
export async function notifyOrderPaid(orderId: string): Promise<void> {
  if (!notixConfigured()) return;

  const { data: order } = await supabaseAdmin()
    .from('orders')
    .select('id, kind, buyer_id, target_id, total_cents, currency, metadata, seller_id, seller_cents, fee_cents, funds_held, paid_at, created_at')
    .eq('id', orderId)
    .maybeSingle();
  if (!order) return;
  const row = order as OrderEmailRow;
  // Send Love has its own contributor/host emails (the buyer is a synthetic guest account).
  if (row.kind === 'love_contribution') return;

  const { items, extraLabel } = await orderLineItems(row);
  const kindLabel = orderKindLabel(row.kind, row.metadata, extraLabel);
  const appUrl = emailAppUrl();
  const isSubscription = row.kind === 'platform_subscription' || row.kind === 'community_membership';
  const isBoost = row.kind === 'event_boost' || row.kind === 'product_boost';
  const periodEnd =
    isSubscription && typeof row.metadata?.periodEnd === 'string' ? row.metadata.periodEnd : null;

  const buyer = await resolveRecipient(row.buyer_id);
  if (buyer && isBoost) {
    const boost = await boostReceiptInfo(row);
    await sendEmail({
      key: `order:${row.id}:buyer-receipt`,
      to: buyer.email,
      template: 'boost_receipt',
      rendered: boostReceiptEmail({
        name: buyer.name,
        kind: row.kind === 'event_boost' ? 'event' : 'product',
        targetName: boost.targetName,
        tierLabel: boost.tierLabel,
        endsAt: boost.endsAt,
        url: boost.url,
        appUrl,
      }),
    });
  } else if (buyer) {
    await sendEmail({
      key: `order:${row.id}:buyer-receipt`,
      to: buyer.email,
      template: 'order_receipt',
      rendered: orderReceiptEmail({
        name: buyer.name,
        orderId: row.id,
        kindLabel,
        items,
        totalCents: Number(row.total_cents) || 0,
        currency: row.currency || 'NGN',
        paidAt: row.paid_at || row.created_at || new Date().toISOString(),
        appUrl,
        linkPath: orderLinkPath(row.kind, row.target_id),
        periodEnd,
        isSubscription,
      }),
    });
  }

  if (buyer && row.kind === 'product') {
    await sendEmail({
      key: `order:${row.id}:download-ready`,
      to: buyer.email,
      template: 'download_ready',
      rendered: downloadReadyEmail({
        name: buyer.name,
        items: items.map((item) => item.name),
        libraryUrl: `${appUrl}/library`,
        appUrl,
      }),
    });
  }

  if (row.seller_id && row.seller_id !== row.buyer_id && Number(row.seller_cents) > 0) {
    const seller = await resolveRecipient(row.seller_id);
    if (seller) {
      await sendEmail({
        key: `order:${row.id}:seller-sale`,
        to: seller.email,
        template: 'new_sale',
        rendered: newSaleEmail({
          name: seller.name,
          orderId: row.id,
          items,
          grossCents: Number(row.total_cents) || 0,
          netCents: Number(row.seller_cents) || 0,
          currency: row.currency || 'NGN',
          appUrl,
          linkPath: '/studio/orders',
        }),
      });
    }
  }
}

/** Sends the contributor receipt and host alert for a paid Send Love contribution. */
export async function notifyLoveContributionPaid(order: {
  id: string;
  buyer_id: string;
  total_cents: number;
  currency: string;
  metadata?: any;
}): Promise<void> {
  if (!notixConfigured()) return;
  const metadata = order.metadata ?? {};
  const pageId = typeof metadata.pageId === 'string' ? metadata.pageId : '';
  const contributorEmail = normalizeEmail(metadata.contributorEmail);
  const contributorName = String(metadata.contributorName ?? 'A friend').slice(0, 120);
  const amountCents = Number(metadata.contributionAmountMinor);
  const message = typeof metadata.message === 'string' && metadata.message.trim() ? metadata.message.trim() : null;
  const anonymous = metadata.anonymous === true;
  if (!pageId || !contributorEmail || !Number.isSafeInteger(amountCents) || amountCents <= 0) return;

  const { data: page } = await supabaseAdmin()
    .from('love_pages')
    .select('id, owner_id, title, target_cents, currency')
    .eq('id', pageId)
    .maybeSingle();
  if (!page) return;

  const appUrl = emailAppUrl();
  const pageUrl = `${appUrl}/love/${page.id}`;
  const pageTitle = String(page.title || 'Send Love');
  const host = await resolveRecipient(String(page.owner_id));
  const currency = order.currency || 'NGN';

  await sendEmail({
    key: `order:${order.id}:love-receipt`,
    to: contributorEmail,
    template: 'love_receipt',
    rendered: loveContributionReceiptEmail({
      name: contributorName,
      pageTitle,
      hostName: host?.name ?? null,
      amountCents,
      currency,
      message,
      pageUrl,
      appUrl,
    }),
  });

  if (host && host.email !== contributorEmail) {
    await sendEmail({
      key: `order:${order.id}:love-host-alert`,
      to: host.email,
      template: 'love_host_alert',
      rendered: loveContributionAlertEmail({
        name: host.name,
        contributorName,
        anonymous,
        pageTitle,
        amountCents,
        currency,
        message,
        pageUrl,
        appUrl,
      }),
    });
  }

  if (host) {
    try {
      await notifyLoveMilestone({
        page,
        orderId: order.id,
        host,
        pageTitle,
        pageUrl,
        appUrl,
      });
    } catch (error) {
      console.warn('Send Love milestone email skipped:', error);
    }
  }
}

const LOVE_COUNT_MILESTONES = [10, 25, 50, 100, 250, 500, 1000];
const LOVE_PERCENT_MILESTONES = [25, 50, 75, 100];

async function notifyLoveMilestone(input: {
  page: { id: string; owner_id: string; title?: string; target_cents?: number | null; currency?: string | null };
  orderId: string;
  host: EmailRecipient;
  pageTitle: string;
  pageUrl: string;
  appUrl: string;
}): Promise<void> {
  const db = supabaseAdmin();
  let rows: Array<{ order_id?: string; net_cents?: number }> = [];
  try {
    const { data } = await db
      .from('love_contributions')
      .select('order_id, net_cents')
      .eq('page_id', input.page.id);
    rows = Array.isArray(data) ? (data as Array<{ order_id?: string; net_cents?: number }>) : [];
  } catch {
    return;
  }
  if (rows.length === 0) return;

  const totalRaised = rows.reduce((sum, row) => sum + Math.max(0, Number(row.net_cents) || 0), 0);
  const current = rows.find((row) => String(row.order_id) === input.orderId);
  const currentNet = current ? Math.max(0, Number(current.net_cents) || 0) : 0;
  const previousTotal = Math.max(0, totalRaised - currentNet);
  const count = rows.length;
  const previousCount = Math.max(0, count - (current ? 1 : 0));
  const targetCents = Number(input.page.target_cents) || 0;
  const currency = (input.page.currency as string) || 'NGN';

  let milestoneKey: string | null = null;
  let milestoneLabel: string | null = null;

  if (targetCents > 0) {
    let bestPct = 0;
    for (const pct of LOVE_PERCENT_MILESTONES) {
      const threshold = Math.round((targetCents * pct) / 100);
      if (previousTotal < threshold && totalRaised >= threshold && pct > bestPct) {
        bestPct = pct;
      }
    }
    if (bestPct > 0) {
      milestoneKey = `target-${bestPct}`;
      milestoneLabel = `${bestPct}% of the target`;
    }
  }

  if (!milestoneKey) {
    let bestCount = 0;
    for (const step of LOVE_COUNT_MILESTONES) {
      if (previousCount < step && count >= step && step > bestCount) bestCount = step;
    }
    if (bestCount === 0 && count >= 10 && count % 10 === 0 && previousCount < count) {
      bestCount = count;
    }
    if (bestCount > 0) {
      milestoneKey = `contributors-${bestCount}`;
      milestoneLabel = `${bestCount} contributors`;
    }
  }

  if (!milestoneKey || !milestoneLabel) return;

  await sendEmail({
    key: `love-milestone:${input.page.id}:${milestoneKey}`,
    to: input.host.email,
    template: 'love_milestone',
    rendered: loveMilestoneEmail({
      name: input.host.name,
      pageTitle: input.pageTitle,
      milestoneLabel,
      totalRaisedCents: totalRaised,
      currency,
      targetCents: targetCents > 0 ? targetCents : null,
      url: input.pageUrl,
      appUrl: input.appUrl,
    }),
  });
}

export interface MembershipReminderEmailInput {
  /** Stable reminder doc id (per community/member/stage/period) used for dedupe. */
  reminderId: string;
  memberId: string;
  communityId: string;
  communityName: string;
  stage: MembershipReminderStage;
  amountCents: number;
  currency: string;
  periodEnd: string;
  accessUntil: string;
  nonRenewing: boolean;
}

/** Transactional membership renewal / dunning notice. Bypasses the activity matrix and quiet hours. */
export async function notifyMembershipReminder(
  input: MembershipReminderEmailInput,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(input.memberId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  const appUrl = emailAppUrl();
  return sendEmail({
    key: `membership-reminder:${input.reminderId}`,
    to: recipient.email,
    template: 'membership_reminder',
    rendered: membershipReminderEmail({
      name: recipient.name,
      communityName: input.communityName,
      stage: input.stage,
      amountCents: input.amountCents,
      currency: input.currency,
      periodEnd: input.periodEnd,
      accessUntil: input.accessUntil,
      nonRenewing: input.nonRenewing,
      url: `${appUrl}/community/${input.communityId}`,
      appUrl,
    }),
  });
}

export interface CommunityAcceptedEmailInput {
  communityId: string;
  communityName: string;
  applicantId: string;
  mode: 'accepted' | 'approved_pending_payment';
  /**
   * Stable per approval/payment cycle (e.g. request createdAt or order id). Included in the
   * idempotency key so a re-join after leaving can receive a fresh email.
   */
  cycleKey?: string | null;
  feeLabel?: string | null;
}

/** Transactional acceptance / approved-awaiting-payment notice for a community join request. */
export async function sendCommunityAcceptedEmail(
  input: CommunityAcceptedEmailInput,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(input.applicantId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  const appUrl = emailAppUrl();
  const cycle = (input.cycleKey || 'joined').replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 80) || 'joined';
  return sendEmail({
    key: `community-accepted:${input.communityId}:${input.applicantId}:${cycle}:${input.mode}`,
    to: recipient.email,
    template: 'community_accepted',
    rendered: communityAcceptedEmail({
      name: recipient.name,
      communityName: input.communityName,
      mode: input.mode,
      feeLabel: input.feeLabel || null,
      url: `${appUrl}/community/${input.communityId}`,
      appUrl,
    }),
  });
}

export interface PaymentFailedEmailInput {
  orderId: string;
  /** Provider event/attempt key, so each failed attempt notifies at most once. */
  attemptKey?: string | null;
  reason?: string | null;
}

/** One-off order payment failure notice (buyer). Does not send when the order is already paid. */
export async function notifyPaymentFailed(input: PaymentFailedEmailInput): Promise<void> {
  if (!notixConfigured()) return;
  if (!UUID_RE.test(input.orderId)) return;
  const { data: order } = await supabaseAdmin()
    .from('orders')
    .select('id, kind, buyer_id, target_id, total_cents, currency, metadata, status')
    .eq('id', input.orderId)
    .maybeSingle();
  if (!order) return;
  if (order.status === 'paid' || order.status === 'refunded' || order.status === 'partially_refunded') return;
  const row = order as OrderEmailRow & { status?: string };
  const metadata = row.metadata ?? {};

  let recipient = await resolveRecipient(row.buyer_id);
  if (!recipient && row.kind === 'love_contribution') {
    const address = normalizeEmail(metadata.contributorEmail);
    if (address) {
      recipient = {
        email: address,
        name: String(metadata.contributorName ?? 'there').slice(0, 120) || 'there',
      };
    }
  }
  if (!recipient) return;

  const appUrl = emailAppUrl();
  const linkPath =
    row.kind === 'love_contribution' && typeof metadata.pageId === 'string'
      ? `/love/${metadata.pageId}`
      : orderLinkPath(row.kind, row.target_id);
  await sendEmail({
    key: `payment-failed:${row.id}:${input.attemptKey || 'attempt'}`,
    to: recipient.email,
    template: 'payment_failed',
    rendered: paymentFailedEmail({
      name: recipient.name,
      itemLabel: orderKindLabel(row.kind, metadata, null),
      amountCents: Number(row.total_cents) || 0,
      currency: row.currency || 'NGN',
      orderId: row.id,
      reason: input.reason || null,
      retryUrl: `${appUrl}${linkPath}`,
      appUrl,
    }),
  });
}

export interface PayoutUpdateInput {
  payoutId: string;
  status: 'pending' | 'paid' | 'failed';
  creatorId?: string | null;
  amountCents?: number | null;
  currency?: string | null;
  failureReason?: string | null;
}

export async function notifyPayoutUpdate(input: PayoutUpdateInput): Promise<void> {
  if (!notixConfigured()) return;
  const db = supabaseAdmin();

  let creatorId = input.creatorId || null;
  let amountCents = input.amountCents ?? null;
  let currency = input.currency || null;
  let reason = input.failureReason || null;

  if (!creatorId || amountCents === null || !currency) {
    try {
      const { data: payout } = await db
        .from('creator_payouts')
        .select('creator_id, amount_cents, currency, failure_reason')
        .eq('id', input.payoutId)
        .maybeSingle();
      if (!payout) return;
      creatorId = creatorId || payout.creator_id;
      amountCents = amountCents ?? (Number(payout.amount_cents) || 0);
      currency = currency || payout.currency || 'NGN';
      reason = reason || payout.failure_reason || null;
    } catch {
      return;
    }
  }
  if (!creatorId || amountCents === null || !currency) return;

  let accountName: string | null = null;
  let accountLast4: string | null = null;
  try {
    const { data: account } = await db
      .from('creator_accounts')
      .select('account_name, account_last4')
      .eq('user_id', creatorId)
      .maybeSingle();
    accountName = typeof account?.account_name === 'string' ? account.account_name : null;
    accountLast4 = typeof account?.account_last4 === 'string' ? account.account_last4 : null;
  } catch {
    /* bank label is optional */
  }

  if (input.status === 'failed') {
    await sendOpsAlert({
      key: `ops:payout-failed:${input.payoutId}`,
      kind: 'payout_failed',
      title: 'Creator payout failed',
      detail: reason || null,
      fields: [
        { label: 'Payout', value: input.payoutId },
        { label: 'Creator', value: creatorId },
        { label: 'Amount', value: formatMoneyForEmail(amountCents, currency) },
      ],
      linkPath: '/admin',
    }).catch(() => undefined);
  }

  const recipient = await resolveRecipient(creatorId);
  if (!recipient) return;

  await sendEmail({
    key: `payout:${input.payoutId}:${input.status}`,
    to: recipient.email,
    template: 'payout_update',
    rendered: payoutUpdateEmail({
      name: recipient.name,
      status: input.status,
      amountCents,
      currency,
      payoutId: input.payoutId,
      accountLast4,
      accountName,
      reason,
      appUrl: emailAppUrl(),
      linkPath: '/studio/payouts',
    }),
  });
}

export async function notifyRefundUpdate(input: {
  refundId: string;
  status: 'completed' | 'failed';
}): Promise<void> {
  if (!notixConfigured()) return;
  const db = supabaseAdmin();

  const { data: refund } = await db
    .from('order_refunds')
    .select('id, order_id, order_item_id, creator_id, amount_cents, currency, reason, failure_reason')
    .eq('id', input.refundId)
    .maybeSingle();
  if (!refund) return;

  let buyerId: string | null = null;
  try {
    const { data: order } = await db
      .from('orders')
      .select('buyer_id')
      .eq('id', refund.order_id)
      .maybeSingle();
    buyerId = order?.buyer_id ? String(order.buyer_id) : null;
  } catch {
    /* optional */
  }

  let itemName: string | null = null;
  try {
    const { data: item } = await db
      .from('order_items')
      .select('product_id')
      .eq('id', refund.order_item_id)
      .maybeSingle();
    if (item?.product_id) {
      const { data: product } = await db
        .from('products')
        .select('title')
        .eq('id', item.product_id)
        .maybeSingle();
      itemName = typeof product?.title === 'string' ? product.title : null;
    }
  } catch {
    /* optional */
  }

  const amountCents = Number(refund.amount_cents) || 0;
  const currency = refund.currency || 'NGN';
  const reason =
    input.status === 'failed'
      ? refund.failure_reason || refund.reason || null
      : refund.reason || null;
  const appUrl = emailAppUrl();

  if (buyerId) {
    const buyer = await resolveRecipient(buyerId);
    if (buyer) {
      await sendEmail({
        key: `refund:${refund.id}:${input.status}:buyer`,
        to: buyer.email,
        template: 'refund_update',
        rendered: refundUpdateEmail({
          name: buyer.name,
          role: 'buyer',
          status: input.status,
          amountCents,
          currency,
          orderId: refund.order_id,
          itemName,
          reason,
          appUrl,
          linkPath: '/library',
        }),
      });
    }
  }

  const seller = refund.creator_id ? await resolveRecipient(String(refund.creator_id)) : null;
  if (seller) {
    await sendEmail({
      key: `refund:${refund.id}:${input.status}:seller`,
      to: seller.email,
      template: 'refund_update',
      rendered: refundUpdateEmail({
        name: seller.name,
        role: 'seller',
        status: input.status,
        amountCents,
        currency,
        orderId: refund.order_id,
        itemName,
        reason,
        appUrl,
        linkPath: '/studio/orders',
      }),
    });
  }

  if (input.status === 'failed') {
    await sendOpsAlert({
      key: `ops:refund-failed:${refund.id}`,
      kind: 'refund_failed',
      title: 'Refund failed',
      detail: reason || null,
      fields: [
        { label: 'Refund', value: String(refund.id) },
        { label: 'Order', value: String(refund.order_id) },
        { label: 'Amount', value: formatMoneyForEmail(amountCents, currency) },
        ...(itemName ? [{ label: 'Item', value: itemName }] : []),
      ],
      linkPath: '/admin',
    }).catch(() => undefined);
  }
}

export interface SubscriptionUpdateInput {
  uid: string;
  /** Stable key per subscription state change. */
  key: string;
  planName: string;
  status: 'cancelled' | 'payment_failed';
  periodEnd?: string | null;
  accessUntil?: string | null;
  amountCents?: number | null;
  currency?: string | null;
  reason?: string | null;
  linkPath?: string;
  /** True for a follow-up grace-period retry reminder. */
  retryNotice?: boolean;
  retryStage?: string | null;
}

export async function notifySubscriptionUpdate(input: SubscriptionUpdateInput): Promise<void> {
  if (!notixConfigured()) return;
  const recipient = await resolveRecipient(input.uid);
  if (!recipient) return;
  await sendEmail({
    key: input.key,
    to: recipient.email,
    template: 'subscription_update',
    rendered: subscriptionUpdateEmail({
      name: recipient.name,
      status: input.status,
      planName: input.planName,
      periodEnd: input.periodEnd,
      accessUntil: input.accessUntil,
      amountCents: input.amountCents,
      currency: input.currency,
      reason: input.reason,
      retryNotice: input.retryNotice,
      retryStage: input.retryStage,
      appUrl: emailAppUrl(),
      linkPath: input.linkPath || '/billing',
    }),
  });
}

// ---------------------------------------------------------------------------
// Phase 3: operations, support, lifecycle, commerce and account notices
// ---------------------------------------------------------------------------

function splitEmails(value: string | undefined): string[] {
  return (value || '')
    .split(/[,\s;]+/)
    .map((item) => normalizeEmail(item))
    .filter((item): item is string => Boolean(item));
}

/** Internal alert inboxes. OPS_EMAIL is primary; EMAIL_OPS_RECIPIENTS may list more. */
export function opsRecipients(): string[] {
  const list = [...splitEmails(process.env.OPS_EMAIL), ...splitEmails(process.env.EMAIL_OPS_RECIPIENTS)];
  return [...new Set(list)];
}

/** Support auto-forward recipient: SUPPORT_EMAIL, then OPS_EMAIL, then NOTIX_REPLY_TO. */
export function supportRecipient(): string | null {
  return (
    normalizeEmail(process.env.SUPPORT_EMAIL) ||
    normalizeEmail(process.env.OPS_EMAIL) ||
    normalizeEmail(process.env.NOTIX_REPLY_TO)
  );
}

export interface OpsAlertInput {
  /** Stable dedupe key for this alert. */
  key: string;
  kind: string;
  title: string;
  detail?: string | null;
  fields?: OpsAlertField[];
  occurredAt?: string | null;
  linkPath?: string | null;
}

/** Best-effort internal alert. Skipped silently when no ops inbox is configured. */
export async function sendOpsAlert(input: OpsAlertInput): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipients = opsRecipients();
  if (recipients.length === 0) return { ok: false, skipped: 'no_ops_recipient' };

  const appUrl = emailAppUrl();
  const rendered = opsAlertEmail({
    kind: input.kind,
    title: input.title,
    detail: input.detail,
    fields: input.fields,
    occurredAt: input.occurredAt,
    linkUrl: input.linkPath
      ? `${appUrl}${input.linkPath.startsWith('/') ? input.linkPath : `/${input.linkPath}`}`
      : null,
    appUrl,
  });

  let ok = false;
  let emailId: string | undefined;
  let lastError: string | undefined;
  for (const address of recipients) {
    try {
      const outcome = await sendEmail({
        key: recipients.length > 1 ? `${input.key}:${sha256(address).slice(0, 12)}` : input.key,
        to: address,
        template: 'ops_alert',
        rendered,
      });
      if (outcome.ok) {
        ok = true;
        emailId = outcome.emailId ?? emailId;
      } else if (!outcome.skipped) {
        lastError = outcome.error;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  return ok ? { ok, emailId } : { ok: false, error: lastError };
}

export async function sendOpsDailySummary(input: {
  dateKey: string;
  dateLabel: string;
  revenue: Array<{ currency: string; grossCents: number; orders: number; refundsCents?: number }>;
  payouts: Array<{ currency: string; paidCents: number; failedCents: number; count: number; failedCount: number }>;
}): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipients = opsRecipients();
  if (recipients.length === 0) return { ok: false, skipped: 'no_ops_recipient' };
  const rendered = opsDailySummaryEmail({
    dateLabel: input.dateLabel,
    revenue: input.revenue,
    payouts: input.payouts,
    appUrl: emailAppUrl(),
  });
  let ok = false;
  let emailId: string | undefined;
  for (const address of recipients) {
    try {
      const outcome = await sendEmail({
        key: `ops-summary:${input.dateKey}:${sha256(address).slice(0, 12)}`,
        to: address,
        template: 'ops_daily_summary',
        rendered,
      });
      if (outcome.ok) {
        ok = true;
        emailId = outcome.emailId ?? emailId;
      }
    } catch (error) {
      console.warn('Ops daily summary send failed:', error);
    }
  }
  return ok ? { ok, emailId } : { ok: false };
}

export interface SupportRequestEmailInput {
  uid: string;
  referenceId: string;
  email: string;
  name?: string | null;
  subject: string;
  message: string;
}

/** Sends the member acknowledgement and forwards the request to the support inbox. */
export async function sendSupportRequestEmails(
  input: SupportRequestEmailInput,
): Promise<{ acknowledgement: SendEmailOutcome; forward: SendEmailOutcome }> {
  if (!notixConfigured()) {
    return {
      acknowledgement: { ok: false, skipped: 'not_configured' },
      forward: { ok: false, skipped: 'not_configured' },
    };
  }
  const appUrl = emailAppUrl();
  const acknowledgement = await sendEmail({
    key: `support:ack:${input.referenceId}`,
    to: input.email,
    template: 'support_acknowledgement',
    rendered: supportAcknowledgementEmail({
      name: input.name,
      subject: input.subject,
      message: input.message,
      referenceId: input.referenceId,
      appUrl,
    }),
  });

  const support = supportRecipient();
  if (!support) return { acknowledgement, forward: { ok: false, skipped: 'no_support_recipient' } };
  const forward = await sendEmail({
    key: `support:forward:${input.referenceId}`,
    to: support,
    template: 'support_forward',
    rendered: supportForwardEmail({
      name: input.name,
      email: input.email,
      uid: input.uid,
      subject: input.subject,
      message: input.message,
      referenceId: input.referenceId,
      appUrl,
    }),
    replyTo: input.email,
  });
  return { acknowledgement, forward };
}

export async function notifyReportSubmitted(input: {
  reportId?: string | null;
  reporterUid: string;
  targetType: string;
  targetId: string;
  reason: string;
  details?: string | null;
  communityId?: string | null;
  channelId?: string | null;
}): Promise<SendEmailOutcome> {
  const reportId = input.reportId?.trim() || randomUUID();
  return sendOpsAlert({
    key: `ops:report:${reportId}`,
    kind: 'report',
    title: 'New report in the moderation queue',
    detail: input.details?.trim() ? input.details.trim().slice(0, 800) : null,
    fields: [
      { label: 'Report', value: reportId },
      { label: 'Target', value: `${input.targetType}: ${input.targetId}` },
      { label: 'Reason', value: input.reason },
      ...(input.communityId ? [{ label: 'Community', value: input.communityId }] : []),
      ...(input.channelId ? [{ label: 'Channel', value: input.channelId }] : []),
      { label: 'Reporter', value: input.reporterUid },
    ],
    linkPath: '/admin',
  });
}

// ---------------------------------------------------------------------------
// Preference-controlled dedicated emails (events, products, reviews, articles)
// ---------------------------------------------------------------------------

interface PreferenceEmailInput {
  recipientId: string;
  type: string;
  /** Dedupe/queue event id. */
  eventId: string;
  queueContent: string;
  senderName?: string | null;
  relatedId?: string | null;
  communityId?: string | null;
  template: string;
  key?: string;
  render: (recipient: EmailRecipient) => RenderedEmail;
}

async function sendPreferenceControlledEmail(
  input: PreferenceEmailInput,
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };

  const now = new Date();
  const settings = await loadNotificationSettings(input.recipientId);
  const decision = evaluateNotificationPreferences(settings, input.type, now);
  if (!decision.allowed && decision.reason !== 'quiet_hours' && decision.reason !== 'digest') {
    return { ok: false, skipped: decision.reason };
  }

  const recipient = await resolveRecipient(input.recipientId);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };

  if (!decision.allowed) {
    const reason = decision.reason === 'digest' ? 'digest' : 'quiet_hours';
    const queued = await queueNotificationEmail({
      recipientId: input.recipientId,
      type: input.type,
      content: input.queueContent,
      senderName: input.senderName,
      relatedId: input.relatedId,
      communityId: input.communityId,
      eventId: input.eventId,
      reason,
      deliverAfter:
        reason === 'quiet_hours'
          ? quietHoursEndsAt(settings?.quietHours, now)?.toISOString() ?? null
          : null,
    });
    return {
      ok: false,
      skipped: queued
        ? reason === 'digest'
          ? 'queued_digest'
          : 'queued_quiet_hours'
        : 'queue_unavailable',
    };
  }

  return sendEmail({
    key: input.key || `notify:${input.eventId}`,
    to: recipient.email,
    template: input.template,
    rendered: input.render(recipient),
  });
}

export type EventUpdateKind = 'updated' | 'rescheduled' | 'cancelled';

export interface EventUpdateResult {
  recipients: number;
  sent: number;
  queued: number;
  skipped: number;
  errors: number;
}

/** Notifies event registrants (and the host when someone else made the change). */
export async function notifyEventUpdate(input: {
  eventId: string;
  kind: EventUpdateKind;
  changes?: string[];
  updateId?: string | null;
  actorUid?: string | null;
  event?: Record<string, any> | null;
}): Promise<EventUpdateResult> {
  const result: EventUpdateResult = { recipients: 0, sent: 0, queued: 0, skipped: 0, errors: 0 };
  if (!notixConfigured()) return result;

  const fs = safeFirestore();
  let event = input.event ?? null;
  if (!event && fs) {
    try {
      const snap = await fs.doc(`events/${input.eventId}`).get();
      if (snap?.exists) event = (snap.data() ?? null) as Record<string, any> | null;
    } catch {
      event = null;
    }
  }
  if (!event) return result;

  const title =
    typeof event.title === 'string' && event.title.trim() ? event.title.trim() : 'Event';
  const startsAt = typeof event.startDate === 'string' ? event.startDate : null;
  const locationName =
    typeof event.locationName === 'string' && event.locationName.trim()
      ? event.locationName.trim()
      : null;
  const isOnline = event.isOffline !== true;
  const changes = Array.isArray(input.changes)
    ? input.changes.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
    : [];

  const recipientIds = new Set<string>();
  const hostId = typeof event.hostId === 'string' ? event.hostId : '';
  if (hostId && hostId !== input.actorUid) recipientIds.add(hostId);
  if (fs && typeof fs.collection === 'function') {
    try {
      let query: any = fs.collection(`events/${input.eventId}/registrations`);
      if (typeof query.limit === 'function') query = query.limit(500);
      const snap = await query.get();
      const docs = Array.isArray(snap?.docs) ? snap.docs : [];
      for (const doc of docs) {
        const data = typeof doc.data === 'function' ? doc.data() ?? {} : {};
        const uid =
          typeof data.userId === 'string' && data.userId ? data.userId : String(doc.id ?? '');
        if (uid && uid !== input.actorUid) recipientIds.add(uid);
      }
    } catch {
      /* registrations are optional */
    }
  }
  result.recipients = recipientIds.size;
  const updateId = input.updateId?.trim() || randomUUID();
  const appUrl = emailAppUrl();

  for (const uid of recipientIds) {
    try {
      const eventId = `event-update:${input.eventId}:${uid}:${updateId}`;
      const outcome = await sendPreferenceControlledEmail({
        recipientId: uid,
        type: 'event_update',
        eventId,
        queueContent:
          input.kind === 'cancelled'
            ? `“${title}” was cancelled`
            : input.kind === 'rescheduled'
              ? `“${title}” was rescheduled`
              : `“${title}” was updated`,
        senderName: 'Kith',
        relatedId: input.eventId,
        template: 'event_update',
        key: `notify:${eventId}`,
        render: (recipient) =>
          eventUpdateEmail({
            name: recipient.name,
            eventTitle: title,
            kind: input.kind,
            changes,
            startsAt,
            locationName,
            isOnline,
            url: `${appUrl}/events/${input.eventId}`,
            appUrl,
          }),
      });
      if (outcome.ok) result.sent += 1;
      else if (Boolean(outcome.skipped?.startsWith('queued'))) result.queued += 1;
      else result.skipped += 1;
    } catch (error) {
      result.errors += 1;
      console.warn('Event update email failed for', input.eventId, uid, error);
    }
  }
  return result;
}

async function productBuyerIds(productId: string): Promise<string[]> {
  const db = supabaseAdmin();
  const buyers = new Set<string>();
  try {
    const { data } = await db
      .from('purchases')
      .select('buyer_id')
      .eq('product_id', productId)
      .eq('status', 'completed');
    for (const row of Array.isArray(data) ? data : []) {
      if (row?.buyer_id) buyers.add(String(row.buyer_id));
    }
  } catch {
    /* fall through to order items */
  }
  if (buyers.size === 0) {
    try {
      const { data: items } = await db
        .from('order_items')
        .select('order_id')
        .eq('product_id', productId);
      const orderIds = [
        ...new Set((Array.isArray(items) ? items : []).map((row: any) => String(row.order_id))),
      ];
      if (orderIds.length > 0) {
        const { data: orders } = await db
          .from('orders')
          .select('buyer_id, status')
          .in('id', orderIds)
          .eq('status', 'paid');
        for (const row of Array.isArray(orders) ? orders : []) {
          if (row?.buyer_id) buyers.add(String(row.buyer_id));
        }
      }
    } catch {
      /* best-effort audience lookup */
    }
  }
  return [...buyers];
}

/** Alerts previous buyers when a published product's price drops. */
export async function notifyProductPriceDrop(input: {
  productId: string;
  oldPriceCents: number;
  newPriceCents: number;
  keySuffix?: string | null;
}): Promise<{ sent: number; queued: number; skipped: number }> {
  const summary = { sent: 0, queued: 0, skipped: 0 };
  if (!notixConfigured()) return summary;
  if (
    !Number.isFinite(input.oldPriceCents) ||
    !Number.isFinite(input.newPriceCents) ||
    input.oldPriceCents <= input.newPriceCents ||
    input.newPriceCents < 0
  ) {
    return summary;
  }

  const { data: product } = await supabaseAdmin()
    .from('products')
    .select('id, title, currency, price_cents, status')
    .eq('id', input.productId)
    .maybeSingle();
  if (!product || product.status !== 'published') return summary;
  const title = typeof product.title === 'string' && product.title.trim() ? product.title.trim() : 'Product';
  const currency = String(product.currency || 'NGN');
  const buyers = await productBuyerIds(input.productId);
  const appUrl = emailAppUrl();
  const priceLabel = formatMoneyForEmail(input.newPriceCents, currency);
  const cycle = input.keySuffix?.trim().slice(0, 80) || `${input.oldPriceCents}-${input.newPriceCents}`;

  for (const uid of buyers) {
    try {
      const eventId = `price-drop:${input.productId}:${uid}:${cycle}`;
      const outcome = await sendPreferenceControlledEmail({
        recipientId: uid,
        type: 'purchase',
        eventId,
        queueContent: `${title} dropped to ${priceLabel}`,
        senderName: 'Kith',
        relatedId: input.productId,
        template: 'price_drop',
        key: `product-price-drop:${input.productId}:${uid}:${cycle}`,
        render: (recipient) =>
          priceDropEmail({
            name: recipient.name,
            productTitle: title,
            oldPriceCents: input.oldPriceCents,
            newPriceCents: input.newPriceCents,
            currency,
            url: `${appUrl}/products/${input.productId}`,
            appUrl,
          }),
      });
      if (outcome.ok) summary.sent += 1;
      else if (Boolean(outcome.skipped?.startsWith('queued'))) summary.queued += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.skipped += 1;
      console.warn('Price drop email failed for', input.productId, uid, error);
    }
  }
  return summary;
}

function formatMoneyForEmail(minor: number, currency: string): string {
  const amount = (Number.isFinite(minor) ? minor : 0) / 100;
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: (currency || 'NGN').toUpperCase(),
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount}`;
  }
}

/** Alerts previous buyers when a product is published again after being unavailable. */
export async function notifyProductBackInStock(input: {
  productId: string;
  cycleKey?: string | null;
}): Promise<{ sent: number; queued: number; skipped: number }> {
  const summary = { sent: 0, queued: 0, skipped: 0 };
  if (!notixConfigured()) return summary;

  const { data: product } = await supabaseAdmin()
    .from('products')
    .select('id, title, currency, price_cents, status, updated_at')
    .eq('id', input.productId)
    .maybeSingle();
  if (!product || product.status !== 'published') return summary;
  const title = typeof product.title === 'string' && product.title.trim() ? product.title.trim() : 'Product';
  const currency = String(product.currency || 'NGN');
  const priceCents = Number.isFinite(Number(product.price_cents)) ? Number(product.price_cents) : null;
  const buyers = await productBuyerIds(input.productId);
  const appUrl = emailAppUrl();
  const cycle =
    input.cycleKey?.trim().slice(0, 80) ||
    (typeof product.updated_at === 'string' && product.updated_at
      ? product.updated_at.slice(0, 24)
      : new Date().toISOString().slice(0, 10));

  for (const uid of buyers) {
    try {
      const eventId = `back-in-stock:${input.productId}:${uid}:${cycle}`;
      const outcome = await sendPreferenceControlledEmail({
        recipientId: uid,
        type: 'purchase',
        eventId,
        queueContent: `${title} is available again`,
        senderName: 'Kith',
        relatedId: input.productId,
        template: 'back_in_stock',
        key: `back-in-stock:${input.productId}:${uid}:${cycle}`,
        render: (recipient) =>
          backInStockEmail({
            name: recipient.name,
            productTitle: title,
            priceCents,
            currency,
            url: `${appUrl}/products/${input.productId}`,
            appUrl,
          }),
      });
      if (outcome.ok) summary.sent += 1;
      else if (Boolean(outcome.skipped?.startsWith('queued'))) summary.queued += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.skipped += 1;
      console.warn('Back-in-stock email failed for', input.productId, uid, error);
    }
  }
  return summary;
}

/** Emails followers the first time an article is published. */
export async function notifyNewArticlePublished(input: {
  articleId: string;
  authorId?: string | null;
}): Promise<{ sent: number; queued: number; skipped: number }> {
  const summary = { sent: 0, queued: 0, skipped: 0 };
  if (!notixConfigured()) return summary;
  const fs = safeFirestore();
  if (!fs) return summary;

  let article: Record<string, any> | null = null;
  try {
    const snap = await fs.doc(`articles/${input.articleId}`).get();
    if (snap?.exists) article = (snap.data() ?? {}) as Record<string, any>;
  } catch {
    return summary;
  }
  if (!article || article.status !== 'published') return summary;
  const authorId =
    input.authorId ||
    (typeof article.authorUid === 'string' ? article.authorUid : '') ||
    (typeof article.authorId === 'string' ? article.authorId : '');
  if (!authorId) return summary;

  const title =
    typeof article.title === 'string' && article.title.trim() ? article.title.trim() : 'New story';
  const excerpt =
    typeof article.subtitle === 'string' && article.subtitle.trim()
      ? article.subtitle.trim().slice(0, 300)
      : typeof article.excerpt === 'string' && article.excerpt.trim()
        ? article.excerpt.trim().slice(0, 300)
        : null;
  let authorName =
    typeof article.authorName === 'string' && article.authorName.trim()
      ? article.authorName.trim()
      : '';
  if (!authorName) {
    const author = await resolveRecipient(authorId).catch(() => null);
    authorName = author?.name || 'A creator you follow';
  }

  const followers = new Set<string>();
  try {
    const { data } = await supabaseAdmin()
      .from('user_followers')
      .select('follower_id')
      .eq('user_id', authorId);
    for (const row of Array.isArray(data) ? data : []) {
      if (row?.follower_id) followers.add(String(row.follower_id));
    }
  } catch {
    /* fall through to Firestore */
  }
  if (followers.size === 0 && typeof fs.collection === 'function') {
    try {
      let query: any = fs.collection(`users/${authorId}/followers`);
      if (typeof query.limit === 'function') query = query.limit(500);
      const snap = await query.get();
      for (const doc of Array.isArray(snap?.docs) ? snap.docs : []) {
        if (doc?.id) followers.add(String(doc.id));
      }
    } catch {
      /* followers are optional */
    }
  }
  followers.delete(authorId);
  if (followers.size === 0) return summary;

  const appUrl = emailAppUrl();
  for (const uid of followers) {
    try {
      const eventId = `new-article:${input.articleId}:${uid}`;
      const outcome = await sendPreferenceControlledEmail({
        recipientId: uid,
        type: 'new_post',
        eventId,
        queueContent: `${authorName} published “${title}”`,
        senderName: authorName,
        relatedId: input.articleId,
        template: 'new_article',
        key: `notify:${eventId}`,
        render: (recipient) =>
          newArticleEmail({
            name: recipient.name,
            authorName,
            articleTitle: title,
            excerpt,
            url: `${appUrl}/article/${input.articleId}`,
            appUrl,
          }),
      });
      if (outcome.ok) summary.sent += 1;
      else if (Boolean(outcome.skipped?.startsWith('queued'))) summary.queued += 1;
      else summary.skipped += 1;
    } catch (error) {
      summary.skipped += 1;
      console.warn('New article email failed for', input.articleId, uid, error);
    }
  }
  return summary;
}

/** Review request for one paid product order, if the buyer has not reviewed it yet. */
export async function sendReviewRequestForOrder(input: {
  orderId: string;
  buyerId: string;
  productId: string;
  productTitle: string;
}): Promise<SendEmailOutcome> {
  const appUrl = emailAppUrl();
  const eventId = `review-request:${input.orderId}:${input.productId}`;
  return sendPreferenceControlledEmail({
    recipientId: input.buyerId,
    type: 'purchase',
    eventId,
    queueContent: `How was ${input.productTitle}? Leave a review`,
    senderName: 'Kith',
    relatedId: input.productId,
    template: 'review_request',
    key: `review-request:${input.orderId}:${input.productId}`,
    render: (recipient) =>
      reviewRequestEmail({
        name: recipient.name,
        productTitle: input.productTitle,
        url: `${appUrl}/products/${input.productId}#reviews`,
        appUrl,
      }),
  });
}

// ---------------------------------------------------------------------------
// Disputes, account export/deletion and lifecycle
// ---------------------------------------------------------------------------

export interface DisputeUpdateInput {
  disputeId: string;
  orderId: string;
  status: DisputeStatus;
  amountCents?: number | null;
  currency?: string | null;
  reason?: string | null;
  evidenceDueBy?: string | null;
}

/** Notifies buyer, seller and ops about a payment dispute/chargeback. */
export async function notifyDisputeUpdate(input: DisputeUpdateInput): Promise<void> {
  if (!notixConfigured()) return;
  const db = supabaseAdmin();
  let order: Record<string, any> | null = null;
  try {
    const { data } = await db
      .from('orders')
      .select('id, buyer_id, seller_id, target_id, kind, total_cents, currency, metadata')
      .eq('id', input.orderId)
      .maybeSingle();
    order = (data as Record<string, any>) ?? null;
  } catch {
    order = null;
  }

  let sellerId = order?.seller_id ? String(order.seller_id) : null;
  if (!sellerId) {
    try {
      const { data: item } = await db
        .from('order_items')
        .select('creator_id')
        .eq('order_id', input.orderId)
        .limit(1)
        .maybeSingle();
      sellerId = item?.creator_id ? String(item.creator_id) : null;
    } catch {
      sellerId = null;
    }
  }

  const amountCents =
    input.amountCents ??
    (order?.total_cents != null ? Number(order.total_cents) : 0) ??
    0;
  const currency = input.currency || (order?.currency ? String(order.currency) : 'NGN');
  const appUrl = emailAppUrl();
  const buyerId = order?.buyer_id ? String(order.buyer_id) : null;

  if (buyerId) {
    try {
      const buyer = await resolveRecipient(buyerId);
      if (buyer) {
        await sendEmail({
          key: `dispute:${input.disputeId}:${input.status}:buyer`,
          to: buyer.email,
          template: 'dispute_update',
          rendered: disputeEmail({
            name: buyer.name,
            role: 'buyer',
            status: input.status,
            disputeId: input.disputeId,
            orderId: input.orderId,
            amountCents,
            currency,
            reason: input.reason,
            evidenceDueBy: input.evidenceDueBy,
            appUrl,
            linkPath: '/library',
          }),
        });
      }
    } catch (error) {
      console.warn('Buyer dispute email skipped:', error);
    }
  }

  if (sellerId) {
    try {
      const seller = await resolveRecipient(sellerId);
      if (seller) {
        await sendEmail({
          key: `dispute:${input.disputeId}:${input.status}:seller`,
          to: seller.email,
          template: 'dispute_update',
          rendered: disputeEmail({
            name: seller.name,
            role: 'seller',
            status: input.status,
            disputeId: input.disputeId,
            orderId: input.orderId,
            amountCents,
            currency,
            reason: input.reason,
            evidenceDueBy: input.evidenceDueBy,
            appUrl,
            linkPath: '/studio/orders',
          }),
        });
      }
    } catch (error) {
      console.warn('Seller dispute email skipped:', error);
    }
  }

  await sendOpsAlert({
    key: `ops:dispute:${input.disputeId}:${input.status}`,
    kind: 'dispute',
    title: `Payment dispute ${input.status}`,
    detail: input.reason || null,
    fields: [
      { label: 'Dispute', value: input.disputeId },
      { label: 'Order', value: input.orderId },
      { label: 'Amount', value: formatMoneyForEmail(amountCents, currency) },
      { label: 'Buyer', value: buyerId || 'unknown' },
      { label: 'Seller', value: sellerId || 'platform' },
      ...(input.evidenceDueBy ? [{ label: 'Evidence due', value: input.evidenceDueBy }] : []),
    ],
    linkPath: '/admin',
  }).catch(() => undefined);
}

export async function notifyDataExportRequest(input: {
  requestId: string;
  uid: string;
  email: string;
  name?: string | null;
  note?: string | null;
}): Promise<SendEmailOutcome> {
  return sendOpsAlert({
    key: `ops:data-export:${input.requestId}`,
    kind: 'data_export_request',
    title: 'Data export requested',
    detail: input.note?.trim() ? input.note.trim().slice(0, 500) : null,
    fields: [
      { label: 'Request', value: input.requestId },
      { label: 'Member', value: input.name ? `${input.name} <${input.email}>` : input.email },
      { label: 'Member ID', value: input.uid },
    ],
    linkPath: '/admin',
  });
}

export async function sendDataExportReadyEmail(
  uid: string,
  options: { downloadUrl?: string | null; requestedAt?: string | null; expiresAt?: string | null; key?: string } = {},
): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const recipient = await resolveRecipient(uid);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };
  const appUrl = emailAppUrl();
  return sendEmail({
    key: options.key || `data-export:${uid}:${options.expiresAt || randomUUID()}`,
    to: recipient.email,
    template: 'data_export_ready',
    rendered: dataExportReadyEmail({
      name: recipient.name,
      downloadUrl: options.downloadUrl,
      requestedAt: options.requestedAt,
      expiresAt: options.expiresAt,
      appUrl,
    }),
  });
}

export async function sendAccountDeletionCompletedEmail(input: {
  uid?: string | null;
  email?: string | null;
  name?: string | null;
  key?: string;
}): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  let email = normalizeEmail(input.email);
  let name = input.name?.trim() || null;
  if ((!email || !name) && input.uid) {
    const recipient = await resolveRecipient(input.uid).catch(() => null);
    if (recipient) {
      email = email || recipient.email;
      name = name || recipient.name;
    }
  }
  if (!email) return { ok: false, skipped: 'no_recipient' };
  const appUrl = emailAppUrl();
  return sendEmail({
    key: input.key || `account-deleted:${input.uid || sha256(email)}:${new Date().toISOString().slice(0, 10)}`,
    to: email,
    template: 'account_deletion_completed',
    rendered: accountDeletionCompletedEmail({ name, appUrl }),
  });
}

export interface LifecycleSendInput {
  uid: string;
  campaign: LifecycleCampaign;
  /** Stable dedupe key; defaults to a per-campaign/uid wildcard. */
  key: string;
  subject?: string | null;
  heading?: string | null;
  body?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  tipNumber?: number | null;
}

/**
 * Opt-in lifecycle/marketing email. Requires the platform email toggle, respects pause and quiet
 * hours, and always includes a signed unsubscribe link.
 */
export async function sendLifecycleEmail(input: LifecycleSendInput): Promise<SendEmailOutcome> {
  if (!notixConfigured()) return { ok: false, skipped: 'not_configured' };
  const now = new Date();
  const settings = await loadUserSettings(input.uid);
  const notifications = (settings?.notifications ?? {}) as NotificationSettingsShape;
  const platformEmail =
    notifications.matrix?.platform?.email ?? (DEFAULT_EMAIL_MATRIX.platform === true);
  if (platformEmail !== true) return { ok: false, skipped: 'preference' };

  const pauseUntil = notifications.pauseUntil ? Date.parse(notifications.pauseUntil) : NaN;
  if (Number.isFinite(pauseUntil) && pauseUntil > now.getTime()) {
    return { ok: false, skipped: 'paused' };
  }
  if (isWithinQuietHours(notifications.quietHours, now)) {
    return { ok: false, skipped: 'quiet_hours' };
  }

  const recipient = await resolveRecipient(input.uid);
  if (!recipient) return { ok: false, skipped: 'no_recipient' };

  const appUrl = emailAppUrl();
  const settingsUrl = `${appUrl}/settings?tab=notifications`;
  const unsubscribeUrl = unsubscribeUrlFor(input.uid) || settingsUrl;
  return sendEmail({
    key: input.key,
    to: recipient.email,
    template: 'lifecycle',
    rendered: lifecycleEmail({
      name: recipient.name,
      campaign: input.campaign,
      subject: input.subject,
      heading: input.heading,
      body: input.body,
      ctaLabel: input.ctaLabel,
      ctaUrl: input.ctaUrl,
      tipNumber: input.tipNumber,
      appUrl,
      unsubscribeUrl,
      settingsUrl,
    }),
  });
}

// ---------------------------------------------------------------------------
// Sign-in context risk detection (suspicious activity)
// ---------------------------------------------------------------------------

export interface SignInContext {
  timezone?: string | null;
  locale?: string | null;
  platform?: string | null;
}

function cleanContextValue(value: unknown, max = 80): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed || null;
}

/**
 * Records a successful sign-in's coarse context and flags a new time zone compared with the
 * member's previous sign-ins. Returns `{ suspicious: false }` on the first recorded context.
 */
export async function registerSignInContext(
  uid: string,
  context: SignInContext,
  now: Date = new Date(),
): Promise<{ suspicious: boolean; detail?: string }> {
  const timezone = cleanContextValue(context.timezone, 80);
  const locale = cleanContextValue(context.locale, 40);
  const platform = cleanContextValue(context.platform, 80);
  const fs = safeFirestore();
  if (!uid || !timezone || !fs) return { suspicious: false };

  let stored: Record<string, any> = {};
  let exists = false;
  try {
    const snap = await fs.doc(`security_sign_in_contexts/${uid}`).get();
    exists = Boolean(snap?.exists);
    if (snap?.exists) stored = (snap.data() ?? {}) as Record<string, any>;
  } catch {
    return { suspicious: false };
  }

  const known: string[] = Array.isArray(stored.timezones)
    ? stored.timezones.map((item: unknown) => String(item))
    : [];
  const suspicious = exists && known.length > 0 && !known.includes(timezone);
  const detail = suspicious
    ? `Unusual sign-in time zone: ${timezone}${locale ? ` (${locale})` : ''}${
        platform ? ` on ${platform}` : ''
      } at ${now.toISOString()}.`
    : undefined;

  const nextTimezones = known.includes(timezone) ? known : [...known, timezone].slice(-20);
  try {
    await fs.doc(`security_sign_in_contexts/${uid}`).set(
      {
        timezones: nextTimezones,
        lastTimezone: timezone,
        lastLocale: locale,
        lastPlatform: platform,
        lastSeenAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
      { merge: true },
    );
  } catch {
    /* best-effort */
  }
  return suspicious ? { suspicious: true, detail } : { suspicious: false };
}

export { UUID_RE };
