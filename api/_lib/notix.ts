/**
 * Low-level Notix email client.
 *
 * Docs: https://usenotix.dev/docs
 * - Base URL: https://app.usenotix.dev/api/v1
 * - Auth: Authorization: Bearer $NOTIX_API_KEY (server-only)
 * - Idempotency-Key: one key per logical send (replays the original emailId for 24h)
 * - Notix-Dry-Run: true validates/previews without delivering
 * - Webhooks sign `v1=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>`
 *
 * Uses global fetch + Node crypto so no extra dependency is needed.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_API_BASE = 'https://app.usenotix.dev/api/v1';
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 10_000;
/** Notix rejects webhook timestamps older than five minutes. */
const WEBHOOK_TOLERANCE_SECONDS = 300;

export type NotixSkippedReason = 'not_configured';

export interface NotixSendResult {
  ok: boolean;
  status: number;
  emailId?: string;
  idempotentReplay?: boolean;
  code?: string;
  error?: string;
  skipped?: NotixSkippedReason;
}

export interface NotixEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  from?: string;
  replyTo?: string;
  cc?: string | string[];
  bcc?: string | string[];
  headers?: Record<string, string>;
  scheduledAt?: string;
  idempotencyKey?: string;
  dryRun?: boolean;
}

function apiBase(): string {
  return (process.env.NOTIX_API_URL || DEFAULT_API_BASE).replace(/\/+$/, '');
}

function apiKey(): string {
  return (process.env.NOTIX_API_KEY || '').trim();
}

function defaultFrom(): string {
  return (process.env.NOTIX_FROM_EMAIL || '').trim();
}

function dryRunEnabled(input?: boolean): boolean {
  if (typeof input === 'boolean') return input;
  return /^(1|true|yes)$/i.test(process.env.NOTIX_DRY_RUN || '');
}

/** True when both the API key and a sender address are configured. */
export function notixConfigured(): boolean {
  return Boolean(apiKey() && defaultFrom());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function extractError(payload: unknown, fallback: string): { code?: string; message: string } {
  if (!payload || typeof payload !== 'object') return { message: fallback };
  const body = payload as Record<string, unknown>;
  const nested = body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : null;
  const code =
    (typeof body.code === 'string' && body.code) ||
    (nested && typeof nested.code === 'string' ? nested.code : undefined) ||
    undefined;
  const message =
    (nested && typeof nested.message === 'string' && nested.message) ||
    (typeof body.error === 'string' && body.error) ||
    (typeof body.message === 'string' && body.message) ||
    fallback;
  return { code, message };
}

/**
 * Sends one email through Notix. Retries only network errors/timeouts, 429 and 5xx.
 * Never throws; callers inspect `ok` / `skipped`.
 */
export async function sendNotixEmail(input: NotixEmailInput): Promise<NotixSendResult> {
  const key = apiKey();
  const from = (input.from || defaultFrom()).trim();
  if (!key || !from) {
    return { ok: false, status: 0, skipped: 'not_configured', error: 'Notix is not configured' };
  }

  const body: Record<string, unknown> = {
    from,
    to: input.to,
    subject: input.subject,
    html: input.html,
    text: input.text,
  };
  if (input.replyTo) body.replyTo = input.replyTo;
  if (input.cc) body.cc = input.cc;
  if (input.bcc) body.bcc = input.bcc;
  if (input.headers) body.headers = input.headers;
  if (input.scheduledAt) body.scheduledAt = input.scheduledAt;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;
  if (dryRunEnabled(input.dryRun)) headers['Notix-Dry-Run'] = 'true';

  let lastError = 'Notix request failed';
  let lastStatus = 0;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${apiBase()}/emails`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const raw = await response.text();
      let parsed: unknown = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }

      if (response.ok) {
        const payload = (parsed ?? {}) as Record<string, unknown>;
        const emailId =
          (typeof payload.emailId === 'string' && payload.emailId) ||
          (typeof payload.id === 'string' && payload.id) ||
          undefined;
        return {
          ok: true,
          status: response.status,
          emailId,
          idempotentReplay: response.headers.get('idempotent-replayed') === 'true',
        };
      }

      const parsedError = extractError(parsed, raw.slice(0, 300) || response.statusText);
      lastStatus = response.status;
      lastError = parsedError.message;

      // Same key with a different body: retrying can never succeed.
      if (response.status === 409 && parsedError.code === 'NOT_UNIQUE') {
        return { ok: false, status: response.status, code: parsedError.code, error: lastError };
      }
      if (!retryableStatus(response.status) || attempt === MAX_ATTEMPTS - 1) {
        return { ok: false, status: response.status, code: parsedError.code, error: lastError };
      }
    } catch (error) {
      lastStatus = 0;
      lastError = error instanceof Error ? error.message : 'Notix request failed';
      if (attempt === MAX_ATTEMPTS - 1) break;
    } finally {
      clearTimeout(timer);
    }
    await sleep(250 * 2 ** attempt);
  }

  return { ok: false, status: lastStatus, error: lastError };
}

/**
 * Verifies `X-Notix-Signature` / `X-Notix-Timestamp` against the exact raw request body.
 * Accepts `v1=` signatures (comma/space separated during secret rotation) and rejects stale
 * timestamps. Supports second- or millisecond-precision timestamps.
 */
export function verifyNotixWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | string[] | undefined,
  timestampHeader: string | string[] | undefined,
  secret: string | undefined = process.env.NOTIX_WEBHOOK_SECRET,
): boolean {
  if (!secret) return false;
  const signatureRaw = Array.isArray(signatureHeader) ? signatureHeader.join(',') : signatureHeader;
  const timestampRaw = Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader;
  if (!signatureRaw || !timestampRaw) return false;

  const timestamp = timestampRaw.trim();
  if (!/^\d+$/.test(timestamp)) return false;
  const numeric = Number(timestamp);
  const seconds = numeric > 1e12 ? Math.floor(numeric / 1000) : numeric;
  if (!Number.isFinite(seconds) || Math.abs(Math.floor(Date.now() / 1000) - seconds) > WEBHOOK_TOLERANCE_SECONDS) {
    return false;
  }

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  const candidates = signatureRaw
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3));

  return candidates.some((candidate) => {
    if (!/^[0-9a-f]+$/i.test(candidate)) return false;
    const provided = Buffer.from(candidate.toLowerCase(), 'utf8');
    return provided.length === expectedBuffer.length && timingSafeEqual(provided, expectedBuffer);
  });
}

/**
 * Checks Notix's suppression list for one or more addresses. Best-effort: returns an empty set on
 * any failure because local suppression state is checked before this call.
 */
export async function checkNotixSuppression(emails: string[]): Promise<Set<string>> {
  const key = apiKey();
  const cleaned = emails.map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (!key || cleaned.length === 0) return new Set();

  try {
    const response = await fetch(
      `${apiBase()}/suppressions/check?emails=${encodeURIComponent(cleaned.join(','))}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      },
    );
    if (!response.ok) return new Set();
    const payload = (await response.json().catch(() => null)) as any;
    const list: unknown[] = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.suppressed)
        ? payload.suppressed
        : Array.isArray(payload?.data)
          ? payload.data
          : [];
    const result = new Set<string>();
    for (const item of list) {
      const address =
        typeof item === 'string'
          ? item
          : item && typeof item === 'object' && typeof (item as any).email === 'string'
            ? (item as any).email
            : null;
      if (address) result.add(address.toLowerCase());
    }
    return result;
  } catch {
    return new Set();
  }
}
