import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const set = vi.fn().mockResolvedValue(undefined);
  const get = vi.fn().mockResolvedValue({ exists: false, data: () => null });
  const doc = vi.fn((_path: string) => ({ set, get }));
  return {
    doc,
    set,
    get,
    firestore: { doc },
    firebaseApp: vi.fn(),
    supabaseAdmin: vi.fn(),
  };
});

vi.mock('../api/_lib/firebaseApp.js', () => ({
  firestoreAdmin: () => mocks.firestore,
  firebaseApp: mocks.firebaseApp,
  callerFromAuthHeader: vi.fn(),
}));
vi.mock('../api/_lib/supabaseAdmin.js', () => ({ supabaseAdmin: mocks.supabaseAdmin }));

import {
  notixConfigured,
  sendNotixEmail,
  verifyNotixWebhookSignature,
} from '../api/_lib/notix.js';
import {
  escapeHtml,
  orderReceiptEmail,
  securityAlertEmail,
  welcomeEmail,
} from '../api/_lib/emailTemplates.js';
import {
  evaluateNotificationPreferences,
  isWithinQuietHours,
  settingsCategoryForType,
  suppressionDocId,
} from '../api/_lib/emails.js';
import { handleNotixWebhook } from '../api/_lib/emailWebhook.js';

const ENV_KEYS = [
  'NOTIX_API_KEY',
  'NOTIX_FROM_EMAIL',
  'NOTIX_WEBHOOK_SECRET',
  'NOTIX_REPLY_TO',
  'NOTIX_DRY_RUN',
  'NOTIX_API_URL',
  'APP_URL',
] as const;

const originalEnv: Record<string, string | undefined> = {};

function sign(body: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): {
  signature: string;
  timestamp: string;
} {
  const digest = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { signature: `v1=${digest}`, timestamp: String(timestamp) };
}

beforeEach(() => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.NOTIX_API_KEY = 'test_notix_key';
  process.env.NOTIX_FROM_EMAIL = 'Kith <hello@kith.test>';
  process.env.NOTIX_WEBHOOK_SECRET = 'whsec_test';
  delete process.env.NOTIX_REPLY_TO;
  delete process.env.NOTIX_DRY_RUN;
  delete process.env.NOTIX_API_URL;
  process.env.APP_URL = 'https://kith.test';
  mocks.set.mockClear();
  mocks.get.mockClear();
  mocks.doc.mockClear();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  vi.unstubAllGlobals();
});

describe('notix configuration', () => {
  it('requires both the API key and a sender address', () => {
    expect(notixConfigured()).toBe(true);
    delete process.env.NOTIX_FROM_EMAIL;
    expect(notixConfigured()).toBe(false);
    process.env.NOTIX_FROM_EMAIL = 'Kith <hello@kith.test>';
    delete process.env.NOTIX_API_KEY;
    expect(notixConfigured()).toBe(false);
  });

  it('skips sends without calling fetch when not configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.NOTIX_API_KEY;
    const result = await sendNotixEmail({
      to: 'member@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(result).toMatchObject({ ok: false, skipped: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sendNotixEmail', () => {
  it('sends html + text with auth, idempotency and dry-run headers', async () => {
    process.env.NOTIX_DRY_RUN = 'true';
    process.env.NOTIX_REPLY_TO = 'support@kith.test';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ emailId: 'em_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendNotixEmail({
      to: 'member@example.com',
      subject: 'Order receipt',
      html: '<p>Thanks</p>',
      text: 'Thanks',
      replyTo: 'reply@kith.test',
      headers: { 'X-Kith-Template': 'order_receipt' },
      idempotencyKey: 'order:abc:buyer-receipt',
    });

    expect(result).toEqual({ ok: true, status: 200, emailId: 'em_123', idempotentReplay: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://app.usenotix.dev/api/v1/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer test_notix_key',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'order:abc:buyer-receipt',
      'Notix-Dry-Run': 'true',
    });
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      from: 'Kith <hello@kith.test>',
      to: 'member@example.com',
      subject: 'Order receipt',
      html: '<p>Thanks</p>',
      text: 'Thanks',
      replyTo: 'reply@kith.test',
      headers: { 'X-Kith-Template': 'order_receipt' },
    });
  });

  it('retries 5xx responses and succeeds on a later attempt', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":"unavailable"}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ emailId: 'em_retry' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendNotixEmail({
      to: 'member@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
      idempotencyKey: 'test:retry',
    });
    expect(result.ok).toBe(true);
    expect(result.emailId).toBe('em_retry');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry 409 NOT_UNIQUE (same key, different body)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'NOT_UNIQUE', message: 'Key reused' } }), {
        status: 409,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendNotixEmail({
      to: 'member@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
      idempotencyKey: 'test:conflict',
    });
    expect(result).toMatchObject({ ok: false, status: 409, code: 'NOT_UNIQUE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry client errors such as 422', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Invalid sender' }), { status: 422 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendNotixEmail({
      to: 'member@example.com',
      subject: 'Hi',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(result).toMatchObject({ ok: false, status: 422, error: 'Invalid sender' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('verifyNotixWebhookSignature', () => {
  const body = Buffer.from(JSON.stringify({ type: 'email.delivered', data: { emailId: 'em_1' } }));

  it('accepts a valid v1 signature over timestamp.rawBody', () => {
    const { signature, timestamp } = sign(body.toString('utf8'), 'whsec_test');
    expect(verifyNotixWebhookSignature(body, signature, timestamp, 'whsec_test')).toBe(true);
  });

  it('accepts a millisecond timestamp', () => {
    const ms = Date.now();
    const digest = crypto
      .createHmac('sha256', 'whsec_test')
      .update(`${ms}.`)
      .update(body)
      .digest('hex');
    expect(verifyNotixWebhookSignature(body, `v1=${digest}`, String(ms), 'whsec_test')).toBe(true);
  });

  it('rejects a tampered body', () => {
    const { signature, timestamp } = sign(body.toString('utf8'), 'whsec_test');
    const tampered = Buffer.from(body.toString('utf8').replace('em_1', 'em_2'));
    expect(verifyNotixWebhookSignature(tampered, signature, timestamp, 'whsec_test')).toBe(false);
  });

  it('rejects a wrong secret', () => {
    const { signature, timestamp } = sign(body.toString('utf8'), 'other_secret');
    expect(verifyNotixWebhookSignature(body, signature, timestamp, 'whsec_test')).toBe(false);
  });

  it('rejects stale timestamps', () => {
    const old = Math.floor(Date.now() / 1000) - 301;
    const { signature, timestamp } = sign(body.toString('utf8'), 'whsec_test', old);
    expect(verifyNotixWebhookSignature(body, signature, timestamp, 'whsec_test')).toBe(false);
  });

  it('accepts one valid signature during secret rotation', () => {
    const fresh = sign(body.toString('utf8'), 'whsec_new');
    const stale = sign(body.toString('utf8'), 'whsec_old');
    expect(
      verifyNotixWebhookSignature(
        body,
        `v1=${'0'.repeat(64)}, ${fresh.signature}, ${stale.signature}`,
        fresh.timestamp,
        'whsec_new',
      ),
    ).toBe(true);
  });

  it('rejects missing headers or secret', () => {
    const { signature, timestamp } = sign(body.toString('utf8'), 'whsec_test');
    expect(verifyNotixWebhookSignature(body, undefined, timestamp, 'whsec_test')).toBe(false);
    expect(verifyNotixWebhookSignature(body, signature, undefined, 'whsec_test')).toBe(false);
    expect(verifyNotixWebhookSignature(body, signature, timestamp, '')).toBe(false);
  });
});

describe('email templates', () => {
  it('escapes HTML in user-controlled fields and keeps a text part', () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;',
    );

    const email = welcomeEmail({
      name: 'Maya<script>alert(1)</script>',
      appUrl: 'https://kith.test',
    });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('Maya&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.text).toContain('Hi Maya<script>alert(1)</script>,');
    expect(email.text).toContain('https://kith.test/feed');
  });

  it('brands the layout with the Kith logo and design-system colours', () => {
    const email = welcomeEmail({ name: 'Maya', appUrl: 'https://kith.test' });
    expect(email.html).toContain('src="https://kith.test/logo.jpg"');
    expect(email.html).toContain('alt="Kith"');
    expect(email.html).toContain('width="28" height="30"');
    expect(email.html).toContain('background:#0e0b13');
    expect(email.html).toContain('background:#f7f2e8');
    expect(email.html).toContain("Space Grotesk");
    expect(email.html).toContain('Plus Jakarta Sans');
  });

  it('renders order receipts with totals, items and html + text', () => {
    const email = orderReceiptEmail({
      name: 'Maya',
      orderId: 'order-1',
      kindLabel: 'Marketplace order',
      items: [{ name: 'Preset pack <deluxe>', amountCents: 250000, quantity: 2 }],
      totalCents: 500000,
      currency: 'NGN',
      paidAt: '2026-12-29T10:00:00.000Z',
      appUrl: 'https://kith.test',
      linkPath: '/library',
    });
    expect(email.subject).toContain('Marketplace order');
    expect(email.html).toContain('Preset pack &lt;deluxe&gt;');
    expect(email.html).toContain('5,000');
    expect(email.text).toContain('Preset pack <deluxe> × 2');
    expect(email.text).toContain('https://kith.test/library');
  });

  it('renders security alerts with the action link', () => {
    const email = securityAlertEmail({
      name: 'Maya',
      title: 'Password changed',
      detail: 'Your password was changed.',
      occurredAt: '2026-12-29T10:00:00.000Z',
      appUrl: 'https://kith.test',
      actionUrl: 'https://kith.test/settings',
      actionLabel: 'Review account security',
    });
    expect(email.subject).toBe('Security alert: Password changed');
    expect(email.html).toContain('https://kith.test/settings');
    expect(email.text).toContain("If this wasn't you");
  });
});

describe('notification preference evaluation', () => {
  it('mirrors the client category mapping', () => {
    expect(settingsCategoryForType('like')).toBe('social');
    expect(settingsCategoryForType('message')).toBe('messages');
    expect(settingsCategoryForType('channel_mention')).toBe('communities');
    expect(settingsCategoryForType('event_invite')).toBe('events');
    expect(settingsCategoryForType('wallet')).toBe('rewards');
    expect(settingsCategoryForType('system')).toBe('platform');
  });

  it('uses defaults when the member has no settings', () => {
    expect(evaluateNotificationPreferences(null, 'like')).toEqual({
      allowed: false,
      reason: 'preference',
    });
    expect(evaluateNotificationPreferences(null, 'purchase')).toEqual({ allowed: true });
    expect(evaluateNotificationPreferences(null, 'message')).toEqual({ allowed: true });
    expect(evaluateNotificationPreferences(null, 'message_request')).toEqual({ allowed: true });
  });

  it('respects the email matrix toggle', () => {
    const settings = { matrix: { social: { email: true } } };
    expect(evaluateNotificationPreferences(settings, 'like')).toEqual({ allowed: true });
    expect(
      evaluateNotificationPreferences({ matrix: { social: { email: false } } }, 'like'),
    ).toEqual({ allowed: false, reason: 'preference' });
  });

  it('blocks while pauseUntil is in the future', () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    const settings = {
      matrix: { social: { email: true } },
      pauseUntil: '2026-12-29T13:00:00.000Z',
    };
    expect(evaluateNotificationPreferences(settings, 'like', now)).toEqual({
      allowed: false,
      reason: 'paused',
    });
    expect(
      evaluateNotificationPreferences(
        { ...settings, pauseUntil: '2026-12-29T11:00:00.000Z' },
        'like',
        now,
      ),
    ).toEqual({ allowed: true });
  });

  it('handles quiet hours that cross midnight', () => {
    const quiet = { enabled: true, start: '22:00', end: '07:00' };
    expect(isWithinQuietHours(quiet, new Date('2026-12-29T23:30:00.000Z'))).toBe(true);
    expect(isWithinQuietHours(quiet, new Date('2026-12-29T02:00:00.000Z'))).toBe(true);
    expect(isWithinQuietHours(quiet, new Date('2026-12-29T12:00:00.000Z'))).toBe(false);
    expect(
      evaluateNotificationPreferences(
        { matrix: { social: { email: true } }, quietHours: quiet },
        'like',
        new Date('2026-12-29T23:30:00.000Z'),
      ),
    ).toEqual({ allowed: false, reason: 'quiet_hours' });
  });

  it('suppresses realtime email when a digest is selected', () => {
    const settings = { matrix: { social: { email: true } }, digest: 'daily' };
    expect(evaluateNotificationPreferences(settings, 'like')).toEqual({
      allowed: false,
      reason: 'digest',
    });
    expect(
      evaluateNotificationPreferences({ ...settings, digest: 'realtime' }, 'like'),
    ).toEqual({ allowed: true });
  });
});

describe('handleNotixWebhook', () => {
  it('rejects requests without a valid signature and writes nothing', async () => {
    const body = Buffer.from('{"type":"email.bounced"}');
    const result = await handleNotixWebhook(body, 'v1=deadbeef', String(Date.now() / 1000));
    expect(result.status).toBe(401);
    expect(mocks.doc).not.toHaveBeenCalled();
  });

  it('records delivery events and suppresses bounced recipients', async () => {
    const payload = {
      type: 'email.bounced',
      data: {
        emailId: 'em_bounce_1',
        to: [{ email: 'Bounced@Example.com' }],
        reason: 'mailbox_unavailable',
      },
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const { signature, timestamp } = sign(raw.toString('utf8'), 'whsec_test');

    const result = await handleNotixWebhook(raw, signature, timestamp);
    expect(result.status).toBe(200);

    const paths = mocks.doc.mock.calls.map(([path]) => path);
    expect(paths).toContain(`email_suppressions/${suppressionDocId('bounced@example.com')}`);
    expect(paths.some((path) => path.startsWith('email_delivery/'))).toBe(true);
    expect(paths.some((path) => path.startsWith('email_events/'))).toBe(true);

    const suppressionCall = mocks.set.mock.calls.find(([row]) => row?.email === 'bounced@example.com');
    expect(suppressionCall?.[0]).toMatchObject({
      email: 'bounced@example.com',
      reason: 'mailbox_unavailable',
      eventType: 'email.bounced',
      emailId: 'em_bounce_1',
    });
  });

  it('does not suppress on non-bounce events', async () => {
    const payload = {
      type: 'email.delivered',
      data: { emailId: 'em_delivered_1', to: 'member@example.com' },
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const { signature, timestamp } = sign(raw.toString('utf8'), 'whsec_test');
    const result = await handleNotixWebhook(raw, signature, timestamp);
    expect(result.status).toBe(200);
    const paths = mocks.doc.mock.calls.map(([path]) => path);
    expect(paths.some((path) => path.startsWith('email_suppressions/'))).toBe(false);
    expect(paths.some((path) => path.startsWith('email_delivery/'))).toBe(true);
  });

  it('returns 503 when the webhook secret is not configured', async () => {
    delete process.env.NOTIX_WEBHOOK_SECRET;
    const raw = Buffer.from('{}');
    const result = await handleNotixWebhook(raw, 'v1=abc', String(Date.now() / 1000));
    expect(result.status).toBe(503);
  });
});
