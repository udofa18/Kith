/**
 * HTTP handlers for the email endpoints registered in `apiApp.ts`.
 *
 * `/api/email/welcome`, `/api/email/security` and `/api/email/notify` are authenticated with the
 * caller's Firebase ID token. `/api/auth/password-reset` is public and always returns the same
 * generic response so it cannot be used to discover registered addresses.
 */
import { randomUUID } from 'node:crypto';
import { callerFromAuthHeader, firebaseApp, firestoreAdmin } from './firebaseApp.js';
import { supabaseAdmin } from './supabaseAdmin.js';
import {
  applyActivityEmailUnsubscribe,
  notifyDataExportRequest,
  notifyEventUpdate,
  notifyNewArticlePublished,
  notifyProductBackInStock,
  notifyProductPriceDrop,
  notifyReportSubmitted,
  registerSignInContext,
  resolveRecipient,
  securityAlertDefinition,
  sendAccountDeletionCompletedEmail,
  sendCommunityAcceptedEmail,
  sendDataExportReadyEmail,
  sendLifecycleEmail,
  sendNotificationEmail,
  sendPasswordResetEmailTo,
  sendSecurityAlertToUser,
  sendSupportRequestEmails,
  sendWelcomeEmail,
  verifyUnsubscribeToken,
  type EventUpdateKind,
} from './emails.js';
import { notixConfigured } from './notix.js';

export interface RouteResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string): RouteResult => ({ status, body: { error } });

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const RESET_COOLDOWN_MS = 60_000;

const ALLOWED_NOTIFICATION_TYPES = new Set([
  'like',
  'comment',
  'mention',
  'message',
  'message_request',
  'xp_gift',
  'challenge',
  'channel_mention',
  'purchase',
  'payout',
  'event_invite',
  'event_reminder',
  'system',
  'wallet',
  'repost',
  'quote',
  'new_post',
  'community',
  'community_post',
]);

export async function handleEmailWelcome(authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');
  if (!notixConfigured()) return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };

  try {
    const result = await sendWelcomeEmail(caller.uid);
    return {
      status: 200,
      body: { ok: true, sent: result.ok, skipped: result.skipped ?? null, emailId: result.emailId ?? null },
    };
  } catch (error) {
    console.error('Welcome email failed:', error);
    return { status: 200, body: { ok: true, sent: false } };
  }
}

async function callerIsAdmin(uid: string): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin().from('users').select('role').eq('id', uid).maybeSingle();
    return data?.role === 'admin';
  } catch {
    return false;
  }
}

export async function handleEmailSecurity(
  body: any,
  authorization?: string,
): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const event = typeof body?.event === 'string' ? body.event.trim() : '';
  const contextOnly = body?.contextOnly === true;
  if (!contextOnly && !securityAlertDefinition(event)) return fail(400, 'Unknown security event');
  const detail = typeof body?.detail === 'string' ? body.detail : undefined;

  // Moderation alerts can target another member, but only platform admins may do so.
  const requestedRecipient =
    typeof body?.recipientId === 'string' && body.recipientId.trim() ? body.recipientId.trim() : null;
  const targetUid =
    requestedRecipient && requestedRecipient !== caller.uid ? requestedRecipient : caller.uid;
  if (targetUid !== caller.uid && !(await callerIsAdmin(caller.uid))) {
    return fail(403, 'Admin access required');
  }

  // Sign-in risk detection can run even when Notix is not configured, so the context is stored.
  let suspicious = false;
  if (targetUid === caller.uid && body?.signInContext && typeof body.signInContext === 'object') {
    try {
      const risk = await registerSignInContext(caller.uid, {
        timezone: typeof body.signInContext.timezone === 'string' ? body.signInContext.timezone : null,
        locale: typeof body.signInContext.locale === 'string' ? body.signInContext.locale : null,
        platform: typeof body.signInContext.platform === 'string' ? body.signInContext.platform : null,
      });
      suspicious = risk.suspicious;
      if (contextOnly) {
        return { status: 200, body: { ok: true, suspicious } };
      }
      if (risk.suspicious) {
        await sendSecurityAlertToUser(caller.uid, 'suspicious_activity', risk.detail);
      }
    } catch (riskError) {
      console.warn('Sign-in context check skipped:', riskError);
      if (contextOnly) return { status: 200, body: { ok: true, suspicious: false } };
    }
  } else if (contextOnly) {
    return { status: 200, body: { ok: true, suspicious: false } };
  }

  if (!notixConfigured()) return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };

  try {
    const keyId = typeof body?.keyId === 'string' ? body.keyId.slice(0, 120) : undefined;
    const result = await sendSecurityAlertToUser(targetUid, event, detail, keyId);
    return {
      status: 200,
      body: { ok: true, sent: result.ok, skipped: result.skipped ?? null, suspicious },
    };
  } catch (error) {
    console.error('Security alert email failed:', error);
    return { status: 200, body: { ok: true, sent: false } };
  }
}

/** Public one-click unsubscribe for activity digests/notifications. Token is HMAC-signed. */
export async function handleEmailUnsubscribe(tokenInput?: unknown): Promise<RouteResult> {
  const token = typeof tokenInput === 'string' ? tokenInput.trim() : '';
  const uid = verifyUnsubscribeToken(token);
  if (!uid) return fail(400, 'This unsubscribe link is invalid or has expired');
  try {
    await applyActivityEmailUnsubscribe(uid);
    return { status: 200, body: { ok: true, unsubscribed: true } };
  } catch (error) {
    console.error('Unsubscribe failed:', error);
    return fail(500, 'Could not update notification settings');
  }
}

const notifyThrottle = new Map<string, number[]>();
const NOTIFY_WINDOW_MS = 60_000;
const NOTIFY_MAX_PER_WINDOW = 30;

function notifyThrottled(key: string, now = Date.now()): boolean {
  const recent = (notifyThrottle.get(key) ?? []).filter((at) => now - at < NOTIFY_WINDOW_MS);
  if (recent.length >= NOTIFY_MAX_PER_WINDOW) {
    notifyThrottle.set(key, recent);
    return true;
  }
  recent.push(now);
  notifyThrottle.set(key, recent);
  // Keep the map from growing unbounded in a warm function instance.
  if (notifyThrottle.size > 2000) {
    for (const [entryKey, times] of notifyThrottle) {
      if (!times.some((at) => now - at < NOTIFY_WINDOW_MS)) notifyThrottle.delete(entryKey);
    }
  }
  return false;
}

export async function handleEmailNotify(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const recipientId =
    typeof body?.recipientId === 'string' && body.recipientId.trim()
      ? body.recipientId.trim()
      : caller.uid;
  const type = typeof body?.type === 'string' ? body.type.trim() : '';
  if (!ALLOWED_NOTIFICATION_TYPES.has(type)) return fail(400, 'Unsupported notification type');
  const content = typeof body?.content === 'string' ? body.content.trim().slice(0, 500) : '';
  if (!content) return fail(400, 'Notification content is required');

  if (notifyThrottled(`${caller.uid}:${recipientId}`)) {
    return { status: 200, body: { ok: true, sent: false, skipped: 'throttled' } };
  }
  if (!notixConfigured()) return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };

  try {
    const result = await sendNotificationEmail({
      recipientId,
      type,
      content,
      senderName: typeof body?.senderName === 'string' ? body.senderName.slice(0, 120) : null,
      relatedId: typeof body?.relatedId === 'string' ? body.relatedId.slice(0, 200) : null,
      communityId: typeof body?.communityId === 'string' ? body.communityId.slice(0, 200) : null,
      eventId: typeof body?.eventId === 'string' ? body.eventId.slice(0, 120) : null,
    });
    return {
      status: 200,
      body: { ok: true, sent: result.ok, skipped: result.skipped ?? null },
    };
  } catch (error) {
    console.error('Notification email failed:', error);
    return { status: 200, body: { ok: true, sent: false } };
  }
}

const resetThrottle = new Map<string, number>();

export async function handlePasswordReset(body: any, requestOrigin?: string): Promise<RouteResult> {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) return fail(400, 'Enter a valid email address');
  if (!notixConfigured()) {
    return fail(503, 'Email is not configured yet. Ask the site operator to set up Notix.');
  }

  const now = Date.now();
  const last = resetThrottle.get(email) ?? 0;
  if (now - last < RESET_COOLDOWN_MS) {
    // Pretend it worked; the first email is already on its way.
    return { status: 200, body: { ok: true } };
  }
  resetThrottle.set(email, now);
  if (resetThrottle.size > 5000) {
    for (const [key, at] of resetThrottle) {
      if (now - at > RESET_COOLDOWN_MS) resetThrottle.delete(key);
    }
  }

  const base = (process.env.APP_URL || requestOrigin || 'http://localhost:3000').replace(/\/+$/, '');

  try {
    const auth = firebaseApp().auth();
    const user = await auth.getUserByEmail(email);
    const name = user.displayName || null;

    let link: string;
    try {
      link = await auth.generatePasswordResetLink(email, {
        url: `${base}/reset-password`,
        handleCodeInApp: false,
      });
    } catch (linkError: any) {
      const code = String(linkError?.code || '');
      const message = String(linkError?.message || '');
      if (code.includes('unauthorized-continue-uri') || /continue uri/i.test(message)) {
        // APP_URL is not whitelisted in Firebase Auth yet; fall back to the hosted reset page.
        link = await auth.generatePasswordResetLink(email);
      } else {
        throw linkError;
      }
    }

    const result = await sendPasswordResetEmailTo(email, link, name);
    if (!result.ok && !result.skipped) {
      console.error('Password reset email send failed:', result.error);
    }
  } catch (error: any) {
    const code = String(error?.code || '');
    if (code.includes('user-not-found') || code.includes('email-not-found')) {
      return { status: 200, body: { ok: true } };
    }
    console.error('Password reset request failed:', error);
  }

  // Always return the same response so the endpoint cannot enumerate accounts.
  return { status: 200, body: { ok: true } };
}

// ---------------------------------------------------------------------------
// Phase 3 handlers: support, event/product/article notices, campaigns, account, reports
// ---------------------------------------------------------------------------

function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeFirestore() {
  try {
    return firestoreAdmin();
  } catch {
    return null;
  }
}

/** Support form: stores the request, acknowledges the member and forwards it to support. */
export async function handleEmailSupport(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const subject = cleanString(body?.subject, 160);
  const message = cleanString(body?.message, 4000);
  if (subject.length < 3) return fail(400, 'Add a short subject');
  if (message.length < 10) return fail(400, 'Tell us a little more about what happened');

  const recipient = await resolveRecipient(caller.uid);
  if (!recipient) return fail(400, 'Add an email address to your account before contacting support');
  if (!notixConfigured()) return fail(503, 'Email support is not configured yet.');

  const referenceId = randomUUID();
  const fs = safeFirestore();
  if (fs) {
    try {
      await fs.doc(`support_messages/${referenceId}`).set(
        {
          uid: caller.uid,
          email: recipient.email,
          name: recipient.name,
          subject,
          message,
          status: 'open',
          createdAt: new Date().toISOString(),
        },
        { merge: true },
      );
    } catch (error) {
      console.warn('Could not store support message:', error);
    }
  }

  try {
    const result = await sendSupportRequestEmails({
      uid: caller.uid,
      referenceId,
      email: recipient.email,
      name: recipient.name,
      subject,
      message,
    });
    return {
      status: 200,
      body: {
        ok: true,
        referenceId,
        acknowledged: result.acknowledgement.ok,
        forwarded: result.forward.ok,
        skipped: result.acknowledgement.skipped ?? result.forward.skipped ?? null,
      },
    };
  } catch (error) {
    console.error('Support email failed:', error);
    return { status: 200, body: { ok: true, referenceId, acknowledged: false, forwarded: false } };
  }
}

const EVENT_UPDATE_KINDS = new Set<EventUpdateKind>(['updated', 'rescheduled', 'cancelled']);

/** Host/admin-triggered event updated/rescheduled/cancelled notices to registrants. */
export async function handleEmailEvent(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const eventId = cleanString(body?.eventId, 160);
  if (!eventId) return fail(400, 'Event is required');
  const kindRaw = cleanString(body?.kind, 30) as EventUpdateKind;
  const kind: EventUpdateKind = EVENT_UPDATE_KINDS.has(kindRaw) ? kindRaw : 'updated';
  const changes = Array.isArray(body?.changes)
    ? body.changes
        .map((item: unknown) => cleanString(item, 80))
        .filter(Boolean)
        .slice(0, 6)
    : [];
  const updateId = cleanString(body?.updateId, 120) || undefined;

  const fs = safeFirestore();
  if (!fs) return fail(500, 'Event lookup is unavailable');
  let event: Record<string, any> | null = null;
  try {
    const snap = await fs.doc(`events/${eventId}`).get();
    if (snap?.exists) event = (snap.data() ?? {}) as Record<string, any>;
  } catch {
    event = null;
  }
  if (!event) return fail(404, 'Event not found');
  const isHost = typeof event.hostId === 'string' && event.hostId === caller.uid;
  if (!isHost && !(await callerIsAdmin(caller.uid))) {
    return fail(403, 'Only the host or an admin can notify attendees');
  }
  if (!notixConfigured()) {
    return { status: 200, body: { ok: true, sent: 0, skipped: 'not_configured' } };
  }

  try {
    const result = await notifyEventUpdate({
      eventId,
      kind,
      changes,
      updateId,
      actorUid: caller.uid,
      event,
    });
    return { status: 200, body: { ok: true, ...result } };
  } catch (error) {
    console.error('Event update email failed:', error);
    return { status: 200, body: { ok: true, sent: 0, errors: 1 } };
  }
}

interface CommunityFeeInfo {
  amount: number;
  currency: 'ngn' | 'xp';
  interval: 'once' | 'month';
}

/** Mirrors `feeOf` in src/lib/communityPricing.ts for server-side email copy. */
function communityFeeForEmail(community: Record<string, any>): CommunityFeeInfo | null {
  const raw = community?.fee;
  if (raw && Number(raw.amount) > 0) {
    const currency: CommunityFeeInfo['currency'] =
      raw.currency === 'ngn' || raw.currency === 'usd' ? 'ngn' : 'xp';
    return {
      amount: Number(raw.amount),
      currency,
      interval: currency === 'ngn' && raw.interval === 'month' ? 'month' : 'once',
    };
  }
  if (community?.isPaid && Number(community?.price) > 0) {
    return { amount: Number(community.price), currency: 'xp', interval: 'once' };
  }
  return null;
}

function formatCommunityFeeForEmail(fee: CommunityFeeInfo | null): string | null {
  if (!fee) return null;
  const amount =
    fee.currency === 'ngn'
      ? `₦${fee.amount.toLocaleString('en-NG')}`
      : `${fee.amount.toLocaleString()} XP`;
  return fee.interval === 'month' ? `${amount}/month` : amount;
}

/** Stable per join-request cycle (a re-request writes a new `createdAt`). */
function requestCycleKey(value: unknown): string {
  if (!value) return 'joined';
  const candidate = value as any;
  if (typeof candidate?.toMillis === 'function') {
    const ms = Number(candidate.toMillis());
    if (Number.isFinite(ms)) return String(Math.floor(ms));
  }
  if (typeof candidate?._seconds === 'number') return String(candidate._seconds);
  if (typeof candidate?.seconds === 'number') return String(candidate.seconds);
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? String(parsed) : String(value).slice(0, 80);
  }
  return 'joined';
}

/**
 * Community moderator/admin-triggered acceptance email for an approved join request. The server
 * verifies the request is approved, that the caller moderates the community, and chooses the copy:
 * "you're in" for an active membership, or "approved — pay to finish joining" for a real-money
 * fee whose membership is granted only after the payment webhook.
 */
export async function handleEmailCommunity(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const communityId = cleanString(body?.communityId, 160);
  const requestIdInput = cleanString(body?.requestId, 160);
  const applicantInput = cleanString(body?.applicantId ?? body?.userId, 160);
  const requestId = requestIdInput || applicantInput;
  if (!communityId || !requestId) return fail(400, 'Community and join request are required');

  const fs = safeFirestore();
  if (!fs) return fail(500, 'Community lookup is unavailable');

  let community: Record<string, any> | null = null;
  let request: Record<string, any> | null = null;
  let memberExists = false;
  try {
    const [communitySnap, requestSnap] = await Promise.all([
      fs.doc(`communities/${communityId}`).get(),
      fs.doc(`communities/${communityId}/joinRequests/${requestId}`).get(),
    ]);
    if (communitySnap?.exists) community = (communitySnap.data() ?? {}) as Record<string, any>;
    if (requestSnap?.exists) request = (requestSnap.data() ?? {}) as Record<string, any>;
    if (!community) return fail(404, 'Community not found');

    const isCreator = typeof community.creatorId === 'string' && community.creatorId === caller.uid;
    if (!isCreator && !(await callerIsAdmin(caller.uid))) {
      let allowed = false;
      try {
        const actorSnap = await fs.doc(`communities/${communityId}/members/${caller.uid}`).get();
        const actor = actorSnap?.exists ? (actorSnap.data() ?? {}) : null;
        const role = typeof actor?.role === 'string' ? actor.role : '';
        const permissions = Array.isArray(actor?.permissions) ? actor.permissions : [];
        allowed =
          ['owner', 'admin', 'moderator'].includes(role) ||
          permissions.includes('moderate_chat') ||
          permissions.includes('manage_members');
      } catch {
        allowed = false;
      }
      if (!allowed) return fail(403, 'Only community moderators can send this notice');
    }

    if (!request) return fail(404, 'Join request not found');
    const requestUserId = cleanString(request.userId, 160);
    const applicantId = applicantInput || requestUserId || requestId;
    if (requestUserId && requestUserId !== applicantId) {
      return fail(400, 'Join request does not match the applicant');
    }
    if (request.status !== 'approved') return fail(409, 'Join request is not approved');

    const memberSnap = await fs.doc(`communities/${communityId}/members/${applicantId}`).get();
    memberExists = Boolean(memberSnap?.exists);
    const fee = communityFeeForEmail(community);
    const paymentRequired =
      !memberExists && fee?.currency === 'ngn' && applicantId !== community.creatorId;
    if (!memberExists && !paymentRequired) {
      return fail(409, 'Membership is not active yet');
    }

    const mode = paymentRequired ? 'approved_pending_payment' : 'accepted';
    const communityName =
      (typeof community.name === 'string' && community.name.trim()) || 'your community';
    if (!notixConfigured()) {
      return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured', mode } };
    }

    const outcome = await sendCommunityAcceptedEmail({
      communityId,
      communityName,
      applicantId,
      mode,
      cycleKey: `${requestCycleKey(request.createdAt)}:${requestId}`,
      feeLabel: paymentRequired ? formatCommunityFeeForEmail(fee) : null,
    });
    return {
      status: 200,
      body: {
        ok: true,
        sent: outcome.ok,
        skipped: outcome.skipped ?? null,
        emailId: outcome.emailId ?? null,
        mode,
      },
    };
  } catch (error) {
    console.error('Community acceptance email failed:', error);
    return { status: 200, body: { ok: true, sent: false } };
  }
}

/** Seller-triggered price-drop / back-in-stock notices to previous buyers. */
export async function handleEmailProduct(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const kind = cleanString(body?.kind, 30);
  const productId = cleanString(body?.productId, 160);
  if (!productId) return fail(400, 'Product is required');
  if (kind !== 'price_drop' && kind !== 'back_in_stock') return fail(400, 'Unsupported product notice');

  let product: Record<string, any> | null = null;
  try {
    const { data } = await supabaseAdmin()
      .from('products')
      .select('id, title, creator_uid, status, price_cents, currency, updated_at')
      .eq('id', productId)
      .maybeSingle();
    product = (data as Record<string, any>) ?? null;
  } catch (error) {
    console.error('Product lookup for email failed:', error);
    return fail(500, 'Could not load the product');
  }
  if (!product) return fail(404, 'Product not found');
  const isOwner = typeof product.creator_uid === 'string' && product.creator_uid === caller.uid;
  if (!isOwner && !(await callerIsAdmin(caller.uid))) {
    return fail(403, 'Only the creator can send this notice');
  }
  if (!notixConfigured()) {
    return { status: 200, body: { ok: true, sent: 0, skipped: 'not_configured' } };
  }

  const revision = cleanString(body?.revision ?? body?.cycleKey, 80) || undefined;
  try {
    if (kind === 'price_drop') {
      const oldPriceCents = Number(body?.oldPriceCents);
      const newPriceCents = Number(product.price_cents);
      if (
        !Number.isFinite(oldPriceCents) ||
        !Number.isFinite(newPriceCents) ||
        oldPriceCents <= newPriceCents ||
        newPriceCents < 0
      ) {
        return fail(400, 'Price drop requires a previous price higher than the current price');
      }
      if (product.status !== 'published') {
        return { status: 200, body: { ok: true, sent: 0, skipped: 'not_published' } };
      }
      const result = await notifyProductPriceDrop({
        productId,
        oldPriceCents,
        newPriceCents,
        keySuffix: revision,
      });
      return { status: 200, body: { ok: true, ...result } };
    }

    if (product.status !== 'published') {
      return { status: 200, body: { ok: true, sent: 0, skipped: 'not_published' } };
    }
    const result = await notifyProductBackInStock({ productId, cycleKey: revision });
    return { status: 200, body: { ok: true, ...result } };
  } catch (error) {
    console.error('Product notice email failed:', error);
    return { status: 200, body: { ok: true, sent: 0, errors: 1 } };
  }
}

/** Author-triggered first-publish notice to followers. */
export async function handleEmailArticle(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const articleId = cleanString(body?.articleId, 160);
  if (!articleId) return fail(400, 'Article is required');
  const fs = safeFirestore();
  if (!fs) return fail(500, 'Article lookup is unavailable');
  let article: Record<string, any> | null = null;
  try {
    const snap = await fs.doc(`articles/${articleId}`).get();
    if (snap?.exists) article = (snap.data() ?? {}) as Record<string, any>;
  } catch {
    article = null;
  }
  if (!article) return fail(404, 'Article not found');
  const authorId =
    typeof article.authorUid === 'string'
      ? article.authorUid
      : typeof article.authorId === 'string'
        ? article.authorId
        : '';
  if (authorId !== caller.uid) return fail(403, 'Only the author can notify followers');
  if (article.status !== 'published') return fail(409, 'Publish the story before notifying followers');
  if (!notixConfigured()) {
    return { status: 200, body: { ok: true, sent: 0, skipped: 'not_configured' } };
  }

  try {
    const result = await notifyNewArticlePublished({ articleId, authorId });
    return { status: 200, body: { ok: true, ...result } };
  } catch (error) {
    console.error('New article email failed:', error);
    return { status: 200, body: { ok: true, sent: 0, errors: 1 } };
  }
}

const LIFECYCLE_CAMPAIGNS = new Set(['onboarding', 'product_update', 'newsletter', 're_engagement']);

/** Admin-only lifecycle / marketing campaign send. */
export async function handleEmailCampaign(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');
  if (!(await callerIsAdmin(caller.uid))) return fail(403, 'Admin access required');

  const campaign = cleanString(body?.campaign, 40);
  if (!LIFECYCLE_CAMPAIGNS.has(campaign)) return fail(400, 'Unsupported campaign');
  if (!notixConfigured()) {
    return { status: 200, body: { ok: true, scanned: 0, sent: 0, skipped: 'not_configured' } };
  }

  const batchId = cleanString(body?.batchId, 80) || randomUUID();
  const subject = cleanString(body?.subject, 160) || null;
  const heading = cleanString(body?.heading, 160) || null;
  const messageBody = cleanString(body?.body, 4000) || null;
  const ctaLabel = cleanString(body?.ctaLabel, 60) || null;
  const ctaUrl = cleanString(body?.ctaUrl, 500) || null;
  const tipNumber = Number.isFinite(Number(body?.tipNumber)) ? Number(body.tipNumber) : null;

  let targetIds: string[] = [];
  if (Array.isArray(body?.recipientIds)) {
    targetIds = [
      ...new Set(
        body.recipientIds
          .map((value: unknown) => cleanString(value, 120))
          .filter(Boolean),
      ),
    ].slice(0, 1000) as string[];
  } else {
    try {
      const { data } = await supabaseAdmin().from('users').select('id').limit(500);
      targetIds = (Array.isArray(data) ? data : [])
        .map((row: any) => (row?.id ? String(row.id) : ''))
        .filter(Boolean);
    } catch (error) {
      console.error('Campaign audience lookup failed:', error);
      return fail(500, 'Could not load campaign audience');
    }
  }

  let sent = 0;
  let skipped = 0;
  let errors = 0;
  for (const uid of targetIds) {
    try {
      const outcome = await sendLifecycleEmail({
        uid,
        campaign: campaign as 'onboarding' | 'product_update' | 'newsletter' | 're_engagement',
        key: `lifecycle:${campaign}:${uid}:${batchId}`,
        subject,
        heading,
        body: messageBody,
        ctaLabel,
        ctaUrl,
        tipNumber,
      });
      if (outcome.ok) sent += 1;
      else skipped += 1;
    } catch (error) {
      errors += 1;
      console.warn('Lifecycle campaign email failed for', uid, error);
    }
  }

  return {
    status: 200,
    body: { ok: true, campaign, batchId, scanned: targetIds.length, sent, skipped, errors },
  };
}

const ACCOUNT_ACTIONS = new Set(['request_data_export', 'data_export_ready', 'deletion_completed']);

/** Member data-export requests plus admin-ready/completed notices. */
export async function handleEmailAccount(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const action = cleanString(body?.action, 40);
  if (!ACCOUNT_ACTIONS.has(action)) return fail(400, 'Unknown account email action');
  const fs = safeFirestore();

  if (action === 'request_data_export') {
    const recipient = await resolveRecipient(caller.uid);
    if (!recipient) return fail(400, 'Add an email address to your account first');
    const requestId = randomUUID();
    const note = cleanString(body?.note, 500) || null;
    if (fs) {
      try {
        await fs.doc(`data_export_requests/${requestId}`).set(
          {
            id: requestId,
            uid: caller.uid,
            email: recipient.email,
            name: recipient.name,
            note,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
          { merge: true },
        );
      } catch (error) {
        console.warn('Could not store data export request:', error);
      }
    }
    const outcome = await notifyDataExportRequest({
      requestId,
      uid: caller.uid,
      email: recipient.email,
      name: recipient.name,
      note,
    }).catch(() => ({ ok: false as const }));
    return { status: 200, body: { ok: true, requestId, alerted: outcome.ok } };
  }

  if (!(await callerIsAdmin(caller.uid))) return fail(403, 'Admin access required');

  if (action === 'data_export_ready') {
    let uid = cleanString(body?.uid, 120);
    const requestId = cleanString(body?.requestId, 120);
    if (!uid && requestId && fs) {
      try {
        const snap = await fs.doc(`data_export_requests/${requestId}`).get();
        if (snap?.exists) uid = String(snap.data()?.uid || '');
      } catch {
        /* handled below */
      }
    }
    if (!uid) return fail(400, 'Member is required');
    const downloadUrl = cleanString(body?.downloadUrl, 2000) || null;
    const expiresAt = cleanString(body?.expiresAt, 60) || null;
    if (requestId && fs) {
      try {
        await fs.doc(`data_export_requests/${requestId}`).set(
          {
            status: 'ready',
            downloadUrl,
            expiresAt,
            readyAt: new Date().toISOString(),
            readyBy: caller.uid,
          },
          { merge: true },
        );
      } catch {
        /* best-effort */
      }
    }
    if (!notixConfigured()) return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };
    const outcome = await sendDataExportReadyEmail(uid, { downloadUrl, expiresAt });
    return {
      status: 200,
      body: { ok: true, sent: outcome.ok, skipped: outcome.skipped ?? null },
    };
  }

  if (!notixConfigured()) return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };
  const outcome = await sendAccountDeletionCompletedEmail({
    uid: cleanString(body?.uid, 120) || null,
    email: cleanString(body?.email, 320) || null,
    name: cleanString(body?.name, 120) || null,
  });
  return {
    status: 200,
    body: { ok: true, sent: outcome.ok, skipped: outcome.skipped ?? null },
  };
}

/** New report / moderation queue ops alert. */
export async function handleEmailReport(body: any, authorization?: string): Promise<RouteResult> {
  const caller = await callerFromAuthHeader(authorization);
  if (!caller) return fail(401, 'Sign in required');

  const targetId = cleanString(body?.targetId, 200);
  const targetType = cleanString(body?.targetType, 40) || 'content';
  const reason = cleanString(body?.reason, 80);
  if (!targetId || !reason) return fail(400, 'Report target and reason are required');
  if (!notixConfigured()) {
    return { status: 200, body: { ok: true, sent: false, skipped: 'not_configured' } };
  }

  try {
    const outcome = await notifyReportSubmitted({
      reportId: cleanString(body?.reportId, 160) || null,
      reporterUid: caller.uid,
      targetType,
      targetId,
      reason,
      details: cleanString(body?.details, 1000) || null,
      communityId: cleanString(body?.communityId, 160) || null,
      channelId: cleanString(body?.channelId, 160) || null,
    });
    return {
      status: 200,
      body: { ok: true, sent: outcome.ok, skipped: outcome.skipped ?? null },
    };
  } catch (error) {
    console.error('Report alert failed:', error);
    return { status: 200, body: { ok: true, sent: false } };
  }
}
