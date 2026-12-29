/**
 * Notix webhook handler.
 *
 * Verifies the raw-body signature (`X-Notix-Signature` + `X-Notix-Timestamp`) and records delivery
 * outcomes. Hard bounces, complaints and suppression events add the address to the local
 * `email_suppressions` collection so future sends skip it.
 */
import { createHash } from 'node:crypto';
import { firestoreAdmin } from './firebaseApp.js';
import { verifyNotixWebhookSignature } from './notix.js';
import { deliveryDocId, sendOpsAlert, suppressEmail } from './emails.js';

export interface WebhookResult {
  status: number;
  body: Record<string, unknown>;
}

function eventIdFromRaw(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function extractEventType(payload: any): string {
  const candidates = [
    payload?.type,
    payload?.event,
    payload?.name,
    payload?.eventType,
    payload?.webhook?.event,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim().toLowerCase();
  }
  return '';
}

function extractEmailId(payload: any): string | null {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  return (
    asString(data?.emailId) ||
    asString(data?.email_id) ||
    asString(data?.email?.id) ||
    asString(payload?.emailId) ||
    asString(payload?.email_id) ||
    asString(data?.id)
  );
}

function collectAddresses(value: unknown, into: Set<string>): void {
  if (!value) return;
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed.includes('@')) into.add(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAddresses(item, into);
    return;
  }
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    collectAddresses(object.email, into);
    collectAddresses(object.address, into);
    collectAddresses(object.to, into);
    collectAddresses(object.recipient, into);
  }
}

function extractRecipients(payload: any): string[] {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  const found = new Set<string>();
  collectAddresses(data?.to, found);
  collectAddresses(data?.recipient, found);
  collectAddresses(data?.recipients, found);
  collectAddresses(data?.email, found);
  collectAddresses(data?.recipientEmail, found);
  collectAddresses(data?.recipient_email, found);
  collectAddresses(data?.message?.to, found);
  collectAddresses(payload?.to, found);
  return [...found];
}

function extractReason(payload: any): string | null {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  return (
    asString(data?.reason) ||
    asString(data?.bounceType) ||
    asString(data?.bounce_type) ||
    asString(data?.error) ||
    asString(data?.status) ||
    asString(payload?.reason)
  );
}

/** Events that mean the address must not be emailed again. */
function isSuppressingEvent(type: string): boolean {
  return (
    type.includes('bounce') ||
    type.includes('complain') ||
    type.includes('suppress') ||
    type.includes('unsubscrib')
  );
}

export async function handleNotixWebhook(
  rawBody: Buffer,
  signature: string | string[] | undefined,
  timestamp: string | string[] | undefined,
): Promise<WebhookResult> {
  if (!process.env.NOTIX_WEBHOOK_SECRET) {
    return { status: 503, body: { error: 'NOTIX_WEBHOOK_SECRET is not configured' } };
  }
  if (!verifyNotixWebhookSignature(rawBody, signature, timestamp)) {
    return { status: 401, body: { error: 'Invalid signature' } };
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'Invalid JSON' } };
  }
  if (!payload || typeof payload !== 'object') {
    return { status: 400, body: { error: 'Invalid event' } };
  }

  const type = extractEventType(payload);
  const emailId = extractEmailId(payload);
  const recipients = extractRecipients(payload);
  const reason = extractReason(payload);
  const now = new Date().toISOString();
  const eventHash = eventIdFromRaw(rawBody);

  const fs = (() => {
    try {
      return firestoreAdmin();
    } catch {
      return null;
    }
  })();

  if (fs) {
    // Audit trail: store a summary, not the raw payload.
    try {
      await fs.doc(`email_events/${eventHash}`).set(
        {
          type,
          emailId,
          recipients,
          reason,
          receivedAt: now,
        },
        { merge: true },
      );
    } catch (error) {
      console.warn('Could not record email webhook event:', error);
    }

    if (emailId) {
      try {
        await fs.doc(`email_delivery/${deliveryDocId(emailId)}`).set(
          {
            emailId,
            status: type.replace(/^email\./, '') || 'event',
            lastEvent: type,
            lastReason: reason,
            updatedAt: now,
          },
          { merge: true },
        );
      } catch {
        /* best-effort */
      }
    }
  }

  if (isSuppressingEvent(type)) {
    const reasonLabel = reason || type;
    await Promise.all(
      recipients.map((address) =>
        suppressEmail(address, reasonLabel, {
          eventType: type,
          emailId,
        }),
      ),
    );
  }

  const needsOpsAlert =
    type.includes('bounce') ||
    type.includes('complain') ||
    type.includes('fail') ||
    type.includes('reject');
  if (needsOpsAlert) {
    try {
      await sendOpsAlert({
        key: `ops:deliverability:${eventHash}`,
        kind: 'deliverability',
        title: `Email deliverability event: ${type || 'unknown'}`,
        detail: reason || null,
        fields: [
          ...(recipients.length ? [{ label: 'Recipients', value: recipients.join(', ') }] : []),
          ...(emailId ? [{ label: 'Notix email ID', value: emailId }] : []),
          { label: 'Event', value: type || 'unknown' },
        ],
        occurredAt: now,
        linkPath: '/admin',
      });
    } catch (error) {
      console.warn('Deliverability ops alert skipped:', error);
    }
  }

  return { status: 200, body: { received: true } };
}
