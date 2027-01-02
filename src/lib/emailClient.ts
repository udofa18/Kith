/**
 * Browser helpers for Kith's email endpoints. All calls are best-effort: email must never block or
 * fail the user action that triggered it. The server decides whether an email is actually sent
 * (Notix configuration, notification preferences, quiet hours, suppression).
 */
import { auth } from '../firebase';
import type { NotificationType } from './notifications';

export type SecurityAlertEvent =
  | 'password_changed'
  | 'email_added'
  | 'sign_in_new_device'
  | 'suspicious_activity'
  | 'account_deletion_requested'
  | 'account_restricted'
  | 'account_reinstated';

function browserSignInContext(): { timezone: string | null; locale: string | null; platform: string | null } {
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    return {
      timezone,
      locale: typeof navigator !== 'undefined' ? navigator.language || null : null,
      platform:
        typeof navigator !== 'undefined'
          ? `${navigator.platform || 'web'} · ${navigator.userAgent.includes('Mobile') ? 'mobile' : 'desktop'}`
          : null,
    };
  } catch {
    return { timezone: null, locale: null, platform: null };
  }
}

interface EmailApiResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
}

async function authHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) return {};
  try {
    const token = await user.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

async function postJson<T = any>(
  path: string,
  body: Record<string, unknown>,
  options: { auth?: boolean } = {},
): Promise<EmailApiResult<T>> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.auth !== false) Object.assign(headers, await authHeaders());
    const response = await fetch(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const data = (await response.json().catch(() => null)) as T | null;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function newEventId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Sends the one-time welcome email after signup or first social login. */
export async function requestWelcomeEmail(): Promise<void> {
  if (!auth.currentUser) return;
  await postJson('/api/email/welcome', {});
}

/** Sends a security alert for a password/email/payout change. Fire-and-forget. */
export async function sendSecurityAlert(event: SecurityAlertEvent, detail?: string): Promise<void> {
  if (!auth.currentUser) return;
  const payload: Record<string, unknown> = { event, ...(detail ? { detail } : {}) };
  if (event === 'sign_in_new_device') payload.signInContext = browserSignInContext();
  await postJson('/api/email/security', payload);
}

/**
 * Reports coarse sign-in context (time zone, locale, platform) so the server can flag suspicious
 * activity from a new time zone. Never sends an email by itself. Fire-and-forget.
 */
export async function reportSignInContext(): Promise<void> {
  if (!auth.currentUser) return;
  await postJson('/api/email/security', {
    contextOnly: true,
    signInContext: browserSignInContext(),
  });
}

export interface SupportRequestInput {
  subject: string;
  message: string;
}

/** Sends a support request; the server stores it and sends an acknowledgement + forward. */
export async function notifySupportRequest(input: SupportRequestInput): Promise<EmailApiResult<{ ok?: boolean; referenceId?: string; error?: string }>> {
  return postJson('/api/email/support', {
    subject: input.subject,
    message: input.message,
  });
}

export interface EventUpdateNoticeInput {
  eventId: string;
  kind: 'updated' | 'rescheduled' | 'cancelled';
  changes?: string[];
  updateId?: string;
}

/** Notifies event attendees (and the host) about an updated, rescheduled or cancelled event. */
export function notifyEventUpdate(input: EventUpdateNoticeInput): Promise<EmailApiResult> {
  if (!auth.currentUser || !input.eventId) return Promise.resolve({ ok: false, status: 0, data: null });
  return postJson('/api/email/event', {
    eventId: input.eventId,
    kind: input.kind,
    changes: input.changes?.slice(0, 6) || [],
    ...(input.updateId ? { updateId: input.updateId } : {}),
  });
}

export interface CommunityAcceptedNoticeInput {
  communityId: string;
  /** Join request document id (the applicant's uid in current clients). */
  requestId: string;
  /** Applicant uid; defaults to requestId when omitted. */
  applicantId?: string;
}

/**
 * Asks the server to send the acceptance / approved-awaiting-payment email after an admin
 * approves a join request. The server verifies moderator access and the approved request.
 */
export function notifyCommunityAccepted(
  input: CommunityAcceptedNoticeInput,
): Promise<EmailApiResult<{ ok?: boolean; sent?: boolean; skipped?: string | null; error?: string }>> {
  if (!auth.currentUser || !input.communityId || !input.requestId) {
    return Promise.resolve({ ok: false, status: 0, data: null });
  }
  return postJson('/api/email/community', {
    communityId: input.communityId,
    requestId: input.requestId,
    ...(input.applicantId ? { applicantId: input.applicantId } : {}),
  });
}

export function notifyProductPriceDrop(input: { productId: string; oldPriceCents: number; revision?: string }): void {
  if (!auth.currentUser || !input.productId) return;
  void postJson('/api/email/product', {
    kind: 'price_drop',
    productId: input.productId,
    oldPriceCents: input.oldPriceCents,
    ...(input.revision ? { revision: input.revision } : {}),
  });
}

export function notifyProductBackInStock(input: { productId: string; revision?: string }): void {
  if (!auth.currentUser || !input.productId) return;
  void postJson('/api/email/product', {
    kind: 'back_in_stock',
    productId: input.productId,
    ...(input.revision ? { revision: input.revision } : {}),
  });
}

export function notifyArticlePublished(input: { articleId: string }): void {
  if (!auth.currentUser || !input.articleId) return;
  void postJson('/api/email/article', { articleId: input.articleId });
}

export interface ReportAlertInput {
  reportId?: string;
  targetType: string;
  targetId: string;
  reason: string;
  details?: string;
  communityId?: string | null;
  channelId?: string | null;
}

export function sendReportAlert(input: ReportAlertInput): void {
  if (!auth.currentUser || !input.targetId) return;
  void postJson('/api/email/report', {
    ...(input.reportId ? { reportId: input.reportId } : {}),
    targetType: input.targetType,
    targetId: input.targetId,
    reason: input.reason,
    ...(input.details ? { details: input.details.slice(0, 1000) } : {}),
    ...(input.communityId ? { communityId: input.communityId } : {}),
    ...(input.channelId ? { channelId: input.channelId } : {}),
  });
}

/** Member-initiated account export request. */
export async function requestDataExport(note?: string): Promise<EmailApiResult<{ ok?: boolean; requestId?: string; error?: string }>> {
  return postJson('/api/email/account', {
    action: 'request_data_export',
    ...(note ? { note } : {}),
  });
}

/** Admin-only: tell a member their data export is ready. */
export async function sendDataExportReady(input: {
  uid?: string;
  requestId?: string;
  downloadUrl?: string;
  expiresAt?: string;
}): Promise<EmailApiResult<{ ok?: boolean; sent?: boolean; error?: string }>> {
  return postJson('/api/email/account', { action: 'data_export_ready', ...input });
}

/** Admin-only: notify a member that their account deletion finished. */
export async function sendAccountDeletionCompleted(input: {
  uid?: string;
  email?: string;
  name?: string;
}): Promise<EmailApiResult<{ ok?: boolean; sent?: boolean; error?: string }>> {
  return postJson('/api/email/account', { action: 'deletion_completed', ...input });
}

/** Admin-only: sends an account/moderation security alert to another member. Fire-and-forget. */
export async function sendSecurityAlertToUser(
  recipientId: string,
  event: SecurityAlertEvent,
  detail?: string,
): Promise<void> {
  if (!auth.currentUser || !recipientId) return;
  await postJson('/api/email/security', {
    recipientId,
    event,
    ...(detail ? { detail } : {}),
  });
}

export interface NotifyEmailActivityInput {
  eventId?: string;
  recipientId: string;
  type: NotificationType;
  content: string;
  senderName?: string;
  relatedId?: string;
  communityId?: string;
}

/**
 * Asks the server to evaluate the recipient's notification preferences and email them about an
 * in-app notification. The caller does not await this; failures are swallowed.
 */
export function notifyEmailActivity(input: NotifyEmailActivityInput): void {
  if (!auth.currentUser || !input.recipientId) return;
  const payload = {
    eventId: input.eventId || newEventId(),
    recipientId: input.recipientId,
    type: input.type,
    content: input.content,
    senderName: input.senderName || undefined,
    relatedId: input.relatedId || undefined,
    communityId: input.communityId || undefined,
  };
  void postJson('/api/email/notify', payload);
}

/** Public password-reset request. The server always responds generically. */
export function requestPasswordReset(email: string): Promise<EmailApiResult<{ ok?: boolean; error?: string }>> {
  return postJson('/api/auth/password-reset', { email }, { auth: false });
}
