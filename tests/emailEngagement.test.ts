import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const docs = new Map<string, Record<string, any>>();
  const tables: Record<string, any[]> = {
    users: [],
    orders: [],
    products: [],
    love_pages: [],
    love_contributions: [],
    order_items: [],
    purchases: [],
    product_reviews: [],
    order_refunds: [],
    creator_payouts: [],
    creator_accounts: [],
    user_followers: [],
  };
  const caller = { uid: null as string | null };
  const authState = {
    user: null as Record<string, any> | null,
    decoded: null as Record<string, any> | null,
    updated: [] as Array<{ uid: string; patch: Record<string, any> }>,
  };
  const fetchMock = vi.fn();

  function makeDocRef(path: string) {
    return {
      async get() {
        const data = docs.get(path);
        return { exists: data !== undefined, data: () => (data ? { ...data } : null) };
      },
      async set(value: Record<string, any>, opts?: { merge?: boolean }) {
        const previous = opts?.merge && docs.get(path) ? docs.get(path)! : {};
        docs.set(path, { ...previous, ...value });
      },
      async delete() {
        docs.delete(path);
      },
    };
  }

  function makeCollection(path: string) {
    const read = () => {
      const prefix = `${path}/`;
      const list: any[] = [];
      for (const [key, value] of docs) {
        if (key.startsWith(prefix) && !key.slice(prefix.length).includes('/')) {
          list.push({ id: key.slice(prefix.length), data: () => ({ ...value }) });
        }
      }
      return list;
    };
    const query: any = {
      limit: () => query,
      get: async () => ({ docs: read() }),
    };
    return query;
  }

  const firestore = {
    doc: (path: string) => makeDocRef(path),
    collection: (path: string) => makeCollection(path),
  };

  function makeQuery(table: string) {
    const filters: Array<(row: any) => boolean> = [];
    let mode: 'select' | 'update' = 'select';
    let payload: Record<string, any> | null = null;

    const run = () => {
      const matched = (tables[table] ?? []).filter((row) => filters.every((fn) => fn(row)));
      if (mode === 'update') {
        for (const row of matched) Object.assign(row, payload);
        return { data: null, error: null };
      }
      return { data: matched.map((row) => ({ ...row })), error: null };
    };

    const query: any = {
      select: () => query,
      update: (value: Record<string, any>) => {
        mode = 'update';
        payload = value;
        return query;
      },
      insert: () => query,
      eq: (column: string, value: any) => {
        filters.push((row) => row[column] === value);
        return query;
      },
      in: (column: string, values: any[]) => {
        filters.push((row) => values.includes(row[column]));
        return query;
      },
      not: (column: string, operator: string, value: any) => {
        if (operator === 'is' && value === null) filters.push((row) => row[column] != null);
        return query;
      },
      gt: (column: string, value: any) => {
        filters.push((row) => row[column] != null && row[column] > value);
        return query;
      },
      gte: (column: string, value: any) => {
        filters.push((row) => row[column] != null && row[column] >= value);
        return query;
      },
      lt: (column: string, value: any) => {
        filters.push((row) => row[column] != null && row[column] < value);
        return query;
      },
      lte: (column: string, value: any) => {
        filters.push((row) => row[column] != null && row[column] <= value);
        return query;
      },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => {
        const result = run();
        return { data: result.data && result.data[0] ? result.data[0] : null, error: null };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return query;
  }

  return { docs, tables, caller, authState, fetchMock, firestore, makeQuery };
});

vi.mock('../api/_lib/firebaseApp.js', () => ({
  firestoreAdmin: () => mocks.firestore,
  firebaseApp: () => ({
    auth: () => ({
      getUser: async () => mocks.authState.user,
      verifyIdToken: async () => {
        if (!mocks.authState.decoded) throw new Error('unauthenticated');
        return mocks.authState.decoded;
      },
      updateUser: async (uid: string, patch: Record<string, any>) => {
        mocks.authState.updated.push({ uid, patch });
        if (mocks.authState.user) Object.assign(mocks.authState.user, patch);
        return mocks.authState.user;
      },
    }),
  }),
  callerFromAuthHeader: async (authorization?: string) => {
    if (!authorization?.startsWith('Bearer ') || !mocks.caller.uid) return null;
    return { uid: mocks.caller.uid, emailVerified: true };
  },
}));
vi.mock('../api/_lib/supabaseAdmin.js', () => ({
  supabaseAdmin: () => ({ from: (table: string) => mocks.makeQuery(table) }),
}));

import {
  createUnsubscribeToken,
  notificationLabelForType,
  notifyDisputeUpdate,
  notifyLoveContributionPaid,
  notifyMembershipReminder,
  notifyOrderPaid,
  notifyPaymentFailed,
  notifyPayoutUpdate,
  notifyRefundUpdate,
  notifySubscriptionUpdate,
  opsRecipients,
  quietHoursEndsAt,
  registerSignInContext,
  sendCommunityAcceptedEmail,
  sendLifecycleEmail,
  sendNotificationEmail,
  supportRecipient,
  verifyUnsubscribeToken,
} from '../api/_lib/emails.js';
import {
  digestPeriodKey,
  processBoostExpiryEmails,
  processEmailDigests,
  processEmailJobs,
  processEventReminderEmails,
  processLifecycleEmails,
  processOpsDailySummary,
  processReviewRequestEmails,
} from '../api/_lib/emailJobs.js';
import {
  handleEmailAccount,
  handleEmailArticle,
  handleEmailCampaign,
  handleEmailCommunity,
  handleEmailEvent,
  handleEmailProduct,
  handleEmailReport,
  handleEmailSecurity,
  handleEmailSupport,
  handleEmailUnsubscribe,
} from '../api/_lib/emailRoutes.js';
import { handleNotixWebhook } from '../api/_lib/emailWebhook.js';
import {
  confirmEmailVerificationToken,
  requestOrConfirmEmailVerification,
} from '../api/_lib/emailVerification.js';
import {
  accountDeletionCompletedEmail,
  activityNotificationCopy,
  backInStockEmail,
  boostExpiryEmail,
  boostReceiptEmail,
  communityAcceptedEmail,
  dataExportReadyEmail,
  digestEmail,
  disputeEmail,
  downloadReadyEmail,
  emailVerificationEmail,
  eventReminderEmail,
  eventUpdateEmail,
  lifecycleEmail,
  loveMilestoneEmail,
  membershipReminderEmail,
  newArticleEmail,
  notificationEmail,
  opsAlertEmail,
  opsDailySummaryEmail,
  paymentFailedEmail,
  priceDropEmail,
  reviewRequestEmail,
  subscriptionUpdateEmail,
  supportAcknowledgementEmail,
  supportForwardEmail,
} from '../api/_lib/emailTemplates.js';

const ENV_KEYS = [
  'NOTIX_API_KEY',
  'NOTIX_FROM_EMAIL',
  'NOTIX_WEBHOOK_SECRET',
  'NOTIX_REPLY_TO',
  'EMAIL_UNSUBSCRIBE_SECRET',
  'OPS_EMAIL',
  'EMAIL_OPS_RECIPIENTS',
  'SUPPORT_EMAIL',
  'APP_URL',
] as const;

const originalEnv: Record<string, string | undefined> = {};

function seedUser(id: string, overrides: Record<string, any> = {}) {
  const row = {
    id,
    email: `${id}@example.com`,
    display_name: id.split('-')[0] || id,
    username: id,
    role: 'user',
    settings: {},
    ...overrides,
  };
  mocks.tables.users.push(row);
  return row;
}

function sentBodies(): Array<{ key: string | null; headers: Record<string, string>; body: any }> {
  return mocks.fetchMock.mock.calls.map(([, init]) => ({
    key: init.headers['Idempotency-Key'] ?? null,
    headers: init.headers,
    body: JSON.parse(init.body),
  }));
}

function resetStore() {
  mocks.docs.clear();
  for (const list of Object.values(mocks.tables)) list.length = 0;
  mocks.caller.uid = null;
  mocks.authState.user = null;
  mocks.authState.decoded = null;
  mocks.authState.updated = [];
}

function signWebhook(body: string, secret = 'whsec_test', timestamp = Math.floor(Date.now() / 1000)) {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { signature: `v1=${digest}`, timestamp: String(timestamp) };
}

beforeEach(() => {
  for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
  process.env.NOTIX_API_KEY = 'test_notix_key';
  process.env.NOTIX_FROM_EMAIL = 'Kith <hello@kith.test>';
  process.env.NOTIX_WEBHOOK_SECRET = 'whsec_test';
  process.env.APP_URL = 'https://kith.test';
  delete process.env.EMAIL_UNSUBSCRIBE_SECRET;
  delete process.env.OPS_EMAIL;
  delete process.env.EMAIL_OPS_RECIPIENTS;
  delete process.env.SUPPORT_EMAIL;
  delete process.env.NOTIX_REPLY_TO;
  resetStore();
  let counter = 0;
  mocks.fetchMock.mockReset();
  mocks.fetchMock.mockImplementation(async () => {
    counter += 1;
    return new Response(JSON.stringify({ emailId: `em_${counter}` }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', mocks.fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe('Phase 2 engagement email templates', () => {
  it('renders dedicated activity copy per category and digest with one-click unsubscribe', () => {
    expect(activityNotificationCopy('like', 'Maya', 'liked your post').subject).toBe(
      'Maya liked your post',
    );
    expect(activityNotificationCopy('message', 'Maya', 'sent a message').cta).toBe(
      'Reply in Kith',
    );
    expect(activityNotificationCopy('channel_mention', 'Maya', 'mentioned you').cta).toBe(
      'Open community',
    );
    expect(activityNotificationCopy('event_invite', 'Maya', 'invited you').cta).toBe(
      'View event',
    );
    expect(activityNotificationCopy('challenge', 'Kith', 'update').label).toBe('Challenge update');
    expect(activityNotificationCopy('xp_gift', 'Maya', 'sent a gift').subject).toBe(
      'Maya sent you a gift',
    );

    const single = notificationEmail({
      name: 'Ada',
      type: 'comment',
      senderName: 'Maya',
      content: 'commented <b>nice</b>',
      appUrl: 'https://kith.test',
      linkPath: '/post/1',
    });
    expect(single.subject).toBe('Maya commented');
    expect(single.html).not.toContain('<b>nice</b>');
    expect(single.text).toContain('View conversation: https://kith.test/post/1');

    const digest = digestEmail({
      name: 'Ada',
      cadence: 'daily',
      items: [
        {
          typeLabel: notificationLabelForType('like'),
          senderName: 'Maya',
          content: 'liked your <post>',
          url: 'https://kith.test/post/1',
        },
        {
          typeLabel: notificationLabelForType('message'),
          senderName: 'Tunde',
          content: 'sent you a message',
          url: 'https://kith.test/feed?view=messages',
        },
      ],
      appUrl: 'https://kith.test',
      unsubscribeUrl: 'https://kith.test/api/email/unsubscribe?token=abc.def',
      settingsUrl: 'https://kith.test/settings?tab=notifications',
    });
    expect(digest.subject).toBe('Your daily Kith digest — 2 updates');
    expect(digest.html).toContain('liked your &lt;post&gt;');
    expect(digest.html).toContain('api/email/unsubscribe?token=abc.def');
    expect(digest.text).toContain('Unsubscribe from activity emails: https://kith.test/api/email/unsubscribe?token=abc.def');
  });

  it('renders event, payment failure, boost, milestone and billing templates', () => {
    const reminder = eventReminderEmail({
      name: 'Ada',
      eventTitle: 'Launch party',
      startsAt: '2026-12-30T12:30:00.000Z',
      leadLabel: 'in 1 hour',
      locationName: 'Lagos',
      url: 'https://kith.test/events/evt-1',
      appUrl: 'https://kith.test',
    });
    expect(reminder.subject).toBe('Starting in 1 hour: Launch party');
    expect(reminder.text).toContain('Where: Lagos');

    const failed = paymentFailedEmail({
      name: 'Ada',
      itemLabel: 'Marketplace order',
      amountCents: 250000,
      currency: 'NGN',
      orderId: 'order-1',
      reason: 'Insufficient funds',
      retryUrl: 'https://kith.test/library',
      appUrl: 'https://kith.test',
    });
    expect(failed.subject).toBe('Payment failed — Marketplace order');
    expect(failed.html).toContain('Insufficient funds');
    expect(failed.text).toContain('Try payment again: https://kith.test/library');

    const boostReceipt = boostReceiptEmail({
      name: 'Ada',
      kind: 'event',
      targetName: 'Launch party',
      tierLabel: 'Spotlight · 3 days',
      endsAt: '2027-01-02T12:00:00.000Z',
      url: 'https://kith.test/events/evt-1',
      appUrl: 'https://kith.test',
    });
    expect(boostReceipt.subject).toBe('Your event boost is live');
    expect(boostReceipt.html).toContain('Launch party');

    const boostEnding = boostExpiryEmail({
      name: 'Ada',
      kind: 'product',
      targetName: 'Preset pack',
      endsAt: '2026-12-31T12:00:00.000Z',
      renewUrl: 'https://kith.test/products/prod-1',
      appUrl: 'https://kith.test',
    });
    expect(boostEnding.subject).toBe('Your product promotion ends soon');
    expect(boostEnding.text).toContain('Extend promotion: https://kith.test/products/prod-1');

    const milestone = loveMilestoneEmail({
      name: 'Ada',
      pageTitle: 'Birthday',
      milestoneLabel: '25% of the target',
      totalRaisedCents: 25000,
      currency: 'NGN',
      targetCents: 100000,
      url: 'https://kith.test/love/page-1',
      appUrl: 'https://kith.test',
    });
    expect(milestone.subject).toBe('Milestone reached: Birthday');
    expect(milestone.html).toContain('25% of the target');

    const retry = subscriptionUpdateEmail({
      name: 'Ada',
      status: 'payment_failed',
      planName: 'Kith Premium',
      periodEnd: '2026-12-01T00:00:00.000Z',
      accessUntil: '2026-12-08T00:00:00.000Z',
      retryNotice: true,
      appUrl: 'https://kith.test',
      linkPath: '/billing',
    });
    expect(retry.subject).toBe('Action still needed: renew Kith Premium');
    expect(retry.html).toContain('Access until');

    const renewing = membershipReminderEmail({
      name: 'Ada',
      communityName: 'Design Circle',
      stage: 'retry',
      amountCents: 500000,
      currency: 'NGN',
      periodEnd: '2026-12-01T00:00:00.000Z',
      accessUntil: '2026-12-08T00:00:00.000Z',
      nonRenewing: false,
      url: 'https://kith.test/community/comm-1',
      appUrl: 'https://kith.test',
    });
    expect(renewing.subject).toBe('Still unable to renew your Design Circle membership');
    expect(renewing.text).toContain('Update payment: https://kith.test/community/comm-1');

    const download = downloadReadyEmail({
      name: 'Ada',
      items: ['Preset pack'],
      libraryUrl: 'https://kith.test/library',
      appUrl: 'https://kith.test',
    });
    expect(download.subject).toBe('Your download is ready');
    expect(download.html).toContain('Preset pack');
  });
});

describe('activity email preference queueing', () => {
  it('computes quiet-hours end across midnight and unsubscribe tokens are tamper-proof', () => {
    const quiet = { enabled: true, start: '22:00', end: '07:00' };
    expect(quietHoursEndsAt(quiet, new Date('2026-12-29T23:30:00.000Z'))?.toISOString()).toBe(
      '2026-12-30T07:00:00.000Z',
    );
    expect(quietHoursEndsAt(quiet, new Date('2026-12-29T12:00:00.000Z'))).toBeNull();

    const token = createUnsubscribeToken('user-1');
    expect(token).toBeTruthy();
    expect(verifyUnsubscribeToken(token!)).toBe('user-1');
    expect(verifyUnsubscribeToken(`${token!}x`)).toBeNull();
    expect(verifyUnsubscribeToken('')).toBeNull();
    expect(createUnsubscribeToken('')).toBeNull();
  });

  it('queues activity during quiet hours and delivers it after quiet hours end', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T23:30:00.000Z'));
    seedUser('user-1', {
      settings: {
        notifications: {
          matrix: { social: { email: true, inApp: true } },
          quietHours: { enabled: true, start: '22:00', end: '07:00' },
          digest: 'realtime',
        },
      },
    });

    const outcome = await sendNotificationEmail({
      recipientId: 'user-1',
      type: 'like',
      content: 'liked your post',
      senderName: 'Maya',
      eventId: 'evt-quiet-1',
    });
    expect(outcome).toEqual({ ok: false, skipped: 'queued_quiet_hours' });
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    const queueKeys = [...mocks.docs.keys()].filter((key) => key.startsWith('email_digest_queue/'));
    expect(queueKeys).toHaveLength(1);
    expect(mocks.docs.get(queueKeys[0])).toMatchObject({
      recipientId: 'user-1',
      type: 'like',
      reason: 'quiet_hours',
      eventId: 'evt-quiet-1',
      deliverAfter: '2026-12-30T07:00:00.000Z',
    });

    vi.setSystemTime(new Date('2026-12-30T07:05:00.000Z'));
    const result = await processEmailDigests(new Date('2026-12-30T07:05:00.000Z'));
    expect(result).toMatchObject({
      ok: true,
      digestsSent: 0,
      delivered: 1,
      dropped: 0,
      deferred: 0,
    });
    expect([...mocks.docs.keys()].some((key) => key.startsWith('email_digest_queue/'))).toBe(false);

    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('notify:evt-quiet-1');
    expect(sends[0].body.to).toBe('user-1@example.com');
    expect(sends[0].body.subject).toBe('Maya liked your post');
    expect(sends[0].body.text).toContain('liked your post');
  });

  it('batches queued activity into one daily digest per period and honors unsubscribe', async () => {
    vi.useFakeTimers();
    const at = new Date('2026-12-30T12:05:00.000Z');
    vi.setSystemTime(new Date('2026-12-30T12:00:00.000Z'));
    seedUser('user-1', {
      settings: {
        notifications: {
          matrix: { social: { email: true, inApp: true } },
          digest: 'daily',
        },
      },
    });

    const first = await sendNotificationEmail({
      recipientId: 'user-1',
      type: 'like',
      content: 'liked your post',
      senderName: 'Maya',
      eventId: 'evt-d1',
    });
    expect(first).toEqual({ ok: false, skipped: 'queued_digest' });
    const second = await sendNotificationEmail({
      recipientId: 'user-1',
      type: 'comment',
      content: 'commented on your post',
      senderName: 'Tunde',
      eventId: 'evt-d2',
    });
    expect(second).toEqual({ ok: false, skipped: 'queued_digest' });

    const result = await processEmailDigests(at);
    expect(result).toMatchObject({ ok: true, digestsSent: 1, delivered: 0, dropped: 0 });

    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('digest:user-1:daily:2026-12-30');
    expect(sends[0].body.subject).toBe('Your daily Kith digest — 2 updates');
    expect(sends[0].body.html).toContain('api/email/unsubscribe?token=');
    expect(mocks.docs.get('email_digest_state/user-1')?.lastPeriodKey).toBe('daily:2026-12-30');

    // Another event in the same period stays queued until the next daily period.
    await sendNotificationEmail({
      recipientId: 'user-1',
      type: 'like',
      content: 'liked another post',
      senderName: 'Maya',
      eventId: 'evt-d3',
    });
    const samePeriod = await processEmailDigests(at);
    expect(samePeriod.digestsSent).toBe(0);
    expect(samePeriod.deferred).toBe(1);
    expect(sentBodies()).toHaveLength(1);

    const tokenMatch = /api\/email\/unsubscribe\?token=([^"&<]+)/.exec(sends[0].body.html);
    expect(tokenMatch?.[1]).toBeTruthy();
    const unsubscribe = await handleEmailUnsubscribe(tokenMatch![1]);
    expect(unsubscribe.status).toBe(200);

    const user = mocks.tables.users.find((row) => row.id === 'user-1')!;
    expect(user.settings.notifications.digest).toBe('off');
    for (const category of [
      'social',
      'messages',
      'communities',
      'events',
      'marketplace',
      'challenges',
      'rewards',
      'platform',
    ]) {
      expect(user.settings.notifications.matrix[category].email).toBe(false);
    }
    expect(user.settings.notifications.matrix.social.inApp).toBe(true);

    // The queued event is dropped on the next run because activity email is now off.
    const afterUnsubscribe = await processEmailDigests(at);
    expect(afterUnsubscribe).toMatchObject({ digestsSent: 0, dropped: 1, deferred: 0 });
    expect([...mocks.docs.keys()].some((key) => key.startsWith('email_digest_queue/'))).toBe(false);
    expect(sentBodies()).toHaveLength(1);
  });

  it('defers queued items while paused, drops disabled categories, and computes weekly periods', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    seedUser('paused-user', {
      settings: {
        notifications: {
          matrix: { social: { email: true } },
          pauseUntil: '2026-12-30T15:00:00.000Z',
        },
      },
    });
    seedUser('muted-user', {
      settings: { notifications: { matrix: { social: { email: false } } } },
    });
    mocks.docs.set('email_digest_queue/q-paused', {
      recipientId: 'paused-user',
      type: 'like',
      content: 'liked your post',
      senderName: 'Maya',
      eventId: 'evt-paused',
      reason: 'quiet_hours',
    });
    mocks.docs.set('email_digest_queue/q-muted', {
      recipientId: 'muted-user',
      type: 'like',
      content: 'liked your post',
      senderName: 'Maya',
      eventId: 'evt-muted',
      reason: 'digest',
    });

    const result = await processEmailDigests(now);
    expect(result).toMatchObject({ deferred: 1, dropped: 1, delivered: 0 });
    expect(mocks.docs.has('email_digest_queue/q-paused')).toBe(true);
    expect(mocks.docs.has('email_digest_queue/q-muted')).toBe(false);
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    expect(digestPeriodKey('daily', now)).toBe('daily:2026-12-30');
    expect(digestPeriodKey('weekly', new Date('2027-01-03T12:00:00.000Z'))).toBe(
      'weekly:2026-12-28',
    );
  });

  it('rejects an invalid unsubscribe token without changing settings', async () => {
    seedUser('user-1');
    const result = await handleEmailUnsubscribe('not-a-token');
    expect(result.status).toBe(400);
    const user = mocks.tables.users.find((row) => row.id === 'user-1')!;
    expect(user.settings).toEqual({});
  });
});

describe('scheduled engagement jobs', () => {
  it('sends one deduped event reminder at each member’s chosen lead time', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    seedUser('host-1', { settings: { events: { reminders: 'none' } } });
    seedUser('attendee-1', {
      settings: {
        events: { reminders: '1h' },
        notifications: { matrix: { events: { email: true } } },
      },
    });
    seedUser('attendee-2', {
      settings: {
        events: { reminders: '10m' },
        notifications: { matrix: { events: { email: true } } },
      },
    });
    mocks.docs.set('events/evt-1', {
      title: 'Launch party',
      hostId: 'host-1',
      status: 'upcoming',
      startDate: '2026-12-30T12:30:00.000Z',
      locationName: 'Lagos',
      isOffline: false,
    });
    mocks.docs.set('events/evt-1/registrations/reg-attendee-1', { userId: 'attendee-1' });
    mocks.docs.set('events/evt-1/registrations/reg-attendee-2', { userId: 'attendee-2' });
    mocks.docs.set('events/evt-far', {
      title: 'Later event',
      hostId: 'attendee-1',
      status: 'upcoming',
      startDate: '2026-12-31T18:00:00.000Z',
    });

    const result = await processEventReminderEmails(now);
    expect(result).toMatchObject({ ok: true, sent: 1, errors: 0 });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('notify:event-reminder:evt-1:attendee-1:1h');
    expect(sends[0].body.to).toBe('attendee-1@example.com');
    expect(sends[0].body.subject).toBe('Starting in 1 hour: Launch party');
    expect(sends[0].body.text).toContain('Where: Lagos');

    const repeat = await processEventReminderEmails(now);
    expect(repeat.sent).toBe(0);
    expect(sentBodies()).toHaveLength(1);
  });

  it('warns event boost and product promotion owners once in the final 24 hours', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    seedUser('creator-1');
    mocks.docs.set('events/evt-1', {
      title: 'Launch party',
      promotion: {
        status: 'active',
        orderId: 'boost-1',
        endsAt: '2026-12-30T16:00:00.000Z',
      },
    });
    mocks.docs.set('boosts/boost-1', {
      eventId: 'evt-1',
      uid: 'creator-1',
      expiresAt: '2026-12-30T16:00:00.000Z',
    });
    // A superseded boost must not send a duplicate reminder.
    mocks.docs.set('boosts/boost-old', {
      eventId: 'evt-1',
      uid: 'creator-1',
      expiresAt: '2026-12-30T16:00:00.000Z',
    });
    mocks.tables.products.push({
      id: 'prod-1',
      title: 'Preset pack',
      creator_uid: 'creator-1',
      promoted_until: '2026-12-30T15:00:00.000Z',
      promoted_order_id: 'order-p1',
    });

    const result = await processBoostExpiryEmails(now);
    expect(result).toMatchObject({ ok: true, sent: 2, scanned: 2, errors: 0 });
    const sends = sentBodies();
    expect(sends.map((send) => send.key).sort()).toEqual([
      'boost-expiry:boost-1:24h',
      'boost-expiry:order-p1:24h',
    ]);
    const eventSend = sends.find((send) => send.key === 'boost-expiry:boost-1:24h')!;
    expect(eventSend.body.subject).toBe('Your event boost ends soon');
    expect(eventSend.body.to).toBe('creator-1@example.com');
    const productSend = sends.find((send) => send.key === 'boost-expiry:order-p1:24h')!;
    expect(productSend.body.subject).toBe('Your product promotion ends soon');

    const repeat = await processBoostExpiryEmails(now);
    expect(repeat.sent).toBe(0);
    expect(sentBodies()).toHaveLength(2);
  });
});

describe('payment, billing and milestone emails', () => {
  it('sends payment failure notices once per attempt and skips paid orders', async () => {
    seedUser('buyer-1');
    const orderId = '11111111-1111-4111-8111-111111111111';
    const paidOrderId = '11111111-1111-4111-8111-111111111112';
    mocks.tables.orders.push(
      {
        id: orderId,
        kind: 'product',
        buyer_id: 'buyer-1',
        target_id: 'prod-1',
        total_cents: 500000,
        currency: 'NGN',
        metadata: {},
        status: 'pending',
      },
      {
        id: paidOrderId,
        kind: 'product',
        buyer_id: 'buyer-1',
        target_id: 'prod-1',
        total_cents: 500000,
        currency: 'NGN',
        metadata: {},
        status: 'paid',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'love_contribution',
        buyer_id: 'guest-buyer',
        target_id: null,
        total_cents: 6000,
        currency: 'NGN',
        metadata: {
          pageId: 'page-1',
          contributorEmail: 'friend@example.com',
          contributorName: 'Friend',
        },
        status: 'pending',
      },
    );

    await notifyPaymentFailed({ orderId, attemptKey: 'att-1', reason: 'Insufficient funds' });
    expect(sentBodies()).toHaveLength(1);
    const first = sentBodies()[0];
    expect(first.key).toBe(`payment-failed:${orderId}:att-1`);
    expect(first.body.to).toBe('buyer-1@example.com');
    expect(first.body.subject).toBe('Payment failed — Marketplace order');
    expect(first.body.html).toContain('Insufficient funds');
    expect(first.body.text).toContain('Try payment again: https://kith.test/library');

    // Same attempt is idempotent; paid orders never receive a failure notice.
    await notifyPaymentFailed({ orderId, attemptKey: 'att-1' });
    await notifyPaymentFailed({ orderId: paidOrderId, attemptKey: 'att-2' });
    expect(sentBodies()).toHaveLength(1);

    // Send Love contributors fall back to the metadata email when there is no account.
    await notifyPaymentFailed({
      orderId: '44444444-4444-4444-8444-444444444444',
      attemptKey: 'att-3',
    });
    const loveSend = sentBodies()[1];
    expect(loveSend.key).toBe('payment-failed:44444444-4444-4444-8444-444444444444:att-3');
    expect(loveSend.body.to).toBe('friend@example.com');
    expect(loveSend.body.subject).toBe('Payment failed — Send Love contribution');
    expect(loveSend.body.text).toContain('https://kith.test/love/page-1');
  });

  it('sends membership renewal notices and grace-period retry reminders', async () => {
    seedUser('member-1');
    await notifyMembershipReminder({
      reminderId: 'rem-1',
      memberId: 'member-1',
      communityId: 'comm-1',
      communityName: 'Design Circle',
      stage: 'retry',
      amountCents: 500000,
      currency: 'NGN',
      periodEnd: '2026-12-01T00:00:00.000Z',
      accessUntil: '2026-12-08T00:00:00.000Z',
      nonRenewing: false,
    });
    expect(sentBodies()).toHaveLength(1);
    const reminder = sentBodies()[0];
    expect(reminder.key).toBe('membership-reminder:rem-1');
    expect(reminder.body.subject).toBe('Still unable to renew your Design Circle membership');
    expect(reminder.body.text).toContain('Update payment: https://kith.test/community/comm-1');

    await notifyMembershipReminder({
      reminderId: 'rem-1',
      memberId: 'member-1',
      communityId: 'comm-1',
      communityName: 'Design Circle',
      stage: 'retry',
      amountCents: 500000,
      currency: 'NGN',
      periodEnd: '2026-12-01T00:00:00.000Z',
      accessUntil: '2026-12-08T00:00:00.000Z',
      nonRenewing: false,
    });
    expect(sentBodies()).toHaveLength(1);

    await notifySubscriptionUpdate({
      uid: 'member-1',
      key: 'premium-retry:sub-1:2026-12-01',
      planName: 'Kith Premium',
      status: 'payment_failed',
      periodEnd: '2026-12-01T00:00:00.000Z',
      accessUntil: '2026-12-08T00:00:00.000Z',
      amountCents: 500000,
      currency: 'NGN',
      retryNotice: true,
      retryStage: 'grace',
    });
    const retry = sentBodies()[1];
    expect(retry.key).toBe('premium-retry:sub-1:2026-12-01');
    expect(retry.body.subject).toBe('Action still needed: renew Kith Premium');
    expect(retry.body.html).toContain('Access until');
  });

  it('sends boost receipts, product download-ready notices and Send Love milestones', async () => {
    seedUser('buyer-1');
    seedUser('creator-1');

    const boostOrderId = '22222222-2222-4222-8222-222222222222';
    mocks.docs.set('events/evt-9', {
      title: 'Design Live',
      promotion: { status: 'active', endsAt: '2027-01-02T12:00:00.000Z' },
    });
    mocks.tables.orders.push({
      id: boostOrderId,
      kind: 'event_boost',
      buyer_id: 'buyer-1',
      target_id: 'evt-9',
      total_cents: 2900,
      currency: 'USD',
      metadata: { tierId: 'spotlight_3d' },
      seller_id: null,
      seller_cents: 0,
      fee_cents: 0,
      funds_held: false,
      paid_at: '2026-12-30T12:00:00.000Z',
    });
    await notifyOrderPaid(boostOrderId);
    expect(sentBodies()).toHaveLength(1);
    expect(sentBodies()[0].key).toBe(`order:${boostOrderId}:buyer-receipt`);
    expect(sentBodies()[0].body.subject).toBe('Your event boost is live');
    expect(sentBodies()[0].body.html).toContain('Design Live');
    expect(sentBodies()[0].body.html).toContain('Spotlight · 3 days');

    const productOrderId = '33333333-3333-4333-8333-333333333333';
    mocks.tables.order_items.push({
      order_id: productOrderId,
      product_id: 'prod-1',
      unit_price_cents: 250000,
    });
    mocks.tables.products.push({
      id: 'prod-1',
      title: 'Preset pack',
      creator_uid: 'creator-1',
      promoted_until: null,
    });
    mocks.tables.orders.push({
      id: productOrderId,
      kind: 'product',
      buyer_id: 'buyer-1',
      target_id: 'prod-1',
      total_cents: 250000,
      currency: 'NGN',
      metadata: {},
      seller_id: null,
      seller_cents: null,
      fee_cents: null,
      funds_held: false,
      paid_at: '2026-12-30T12:10:00.000Z',
    });
    await notifyOrderPaid(productOrderId);
    const afterProduct = sentBodies().slice(1);
    expect(afterProduct).toHaveLength(2);
    expect(afterProduct[0].key).toBe(`order:${productOrderId}:buyer-receipt`);
    expect(afterProduct[0].body.subject).toContain('Marketplace order');
    expect(afterProduct[1].key).toBe(`order:${productOrderId}:download-ready`);
    expect(afterProduct[1].body.subject).toBe('Your download is ready');
    expect(afterProduct[1].body.html).toContain('Preset pack');

    // Send Love: a contribution crossing 25% of the page target notifies the host once.
    const baseline = sentBodies().length;
    seedUser('host-1');
    mocks.tables.love_pages.push({
      id: 'page-1',
      owner_id: 'host-1',
      title: 'Birthday',
      target_cents: 100000,
      currency: 'NGN',
    });
    mocks.tables.love_contributions.push(
      { order_id: 'old-order', page_id: 'page-1', net_cents: 20000 },
      { order_id: 'new-order', page_id: 'page-1', net_cents: 6000 },
    );
    const contribution = {
      id: 'new-order',
      buyer_id: 'guest-buyer',
      total_cents: 6000,
      currency: 'NGN',
      metadata: {
        pageId: 'page-1',
        contributorEmail: 'friend@example.com',
        contributorName: 'Friend',
        contributionAmountMinor: 6000,
        message: 'Happy birthday',
        anonymous: false,
      },
    };
    await notifyLoveContributionPaid(contribution);
    const loveSends = sentBodies().slice(baseline);
    expect(loveSends.map((send) => send.key)).toEqual([
      'order:new-order:love-receipt',
      'order:new-order:love-host-alert',
      'love-milestone:page-1:target-25',
    ]);
    expect(loveSends[2].body.to).toBe('host-1@example.com');
    expect(loveSends[2].body.subject).toBe('Milestone reached: Birthday');
    expect(loveSends[2].body.html).toContain('25% of the target');

    await notifyLoveContributionPaid(contribution);
    expect(sentBodies().slice(baseline)).toHaveLength(3);
  });
});

describe('security alert routing', () => {
  it('allows self alerts, blocks targeting other members for non-admins, and allows admins', async () => {
    mocks.caller.uid = 'caller-1';
    seedUser('caller-1', { role: 'user' });
    seedUser('target-1', { role: 'user' });

    const denied = await handleEmailSecurity(
      { event: 'account_restricted', recipientId: 'target-1' },
      'Bearer token',
    );
    expect(denied.status).toBe(403);
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    const self = await handleEmailSecurity(
      { event: 'account_deletion_requested' },
      'Bearer token',
    );
    expect(self).toMatchObject({ status: 200, body: { ok: true, sent: true } });
    expect(sentBodies()).toHaveLength(1);
    expect(sentBodies()[0].key).toMatch(/^security:account_deletion_requested:caller-1:/);
    expect(sentBodies()[0].body.to).toBe('caller-1@example.com');
    expect(sentBodies()[0].body.subject).toBe('Security alert: Account deletion requested');

    const invalid = await handleEmailSecurity({ event: 'not_an_event' }, 'Bearer token');
    expect(invalid.status).toBe(400);

    mocks.tables.users.find((row) => row.id === 'caller-1')!.role = 'admin';
    const allowed = await handleEmailSecurity(
      { event: 'account_restricted', recipientId: 'target-1', keyId: 'mod-1' },
      'Bearer token',
    );
    expect(allowed).toMatchObject({ status: 200, body: { ok: true, sent: true } });
    const sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends[1].key).toBe('security:account_restricted:target-1:mod-1');
    expect(sends[1].body.to).toBe('target-1@example.com');
    expect(sends[1].body.subject).toBe('Security alert: Account restricted');
  });

  it('records sign-in context and flags a new time zone with suspicious-activity alerts', async () => {
    mocks.caller.uid = 'caller-1';
    seedUser('caller-1', { role: 'user' });

    const first = await handleEmailSecurity(
      {
        contextOnly: true,
        signInContext: { timezone: 'Africa/Lagos', locale: 'en-NG', platform: 'web · desktop' },
      },
      'Bearer token',
    );
    expect(first).toEqual({ status: 200, body: { ok: true, suspicious: false } });
    expect(mocks.fetchMock).not.toHaveBeenCalled();
    expect(mocks.docs.get('security_sign_in_contexts/caller-1')).toMatchObject({
      timezones: ['Africa/Lagos'],
      lastTimezone: 'Africa/Lagos',
      lastLocale: 'en-NG',
    });

    const second = await handleEmailSecurity(
      {
        contextOnly: true,
        signInContext: { timezone: 'Europe/London', locale: 'en-GB', platform: 'web · mobile' },
      },
      'Bearer token',
    );
    expect(second).toEqual({ status: 200, body: { ok: true, suspicious: true } });
    expect(mocks.fetchMock).not.toHaveBeenCalled();
    expect(mocks.docs.get('security_sign_in_contexts/caller-1')?.timezones).toEqual([
      'Africa/Lagos',
      'Europe/London',
    ]);

    const alertCall = await handleEmailSecurity(
      {
        event: 'sign_in_new_device',
        signInContext: { timezone: 'Asia/Tokyo', locale: 'ja-JP', platform: 'web · desktop' },
      },
      'Bearer token',
    );
    expect(alertCall).toMatchObject({
      status: 200,
      body: { ok: true, sent: true, suspicious: true },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends.map((send) => send.body.subject).sort()).toEqual(
      ['Security alert: New sign-in', 'Security alert: Suspicious sign-in activity'].sort(),
    );
    expect(sends.every((send) => send.body.to === 'caller-1@example.com')).toBe(true);
    expect(sends.some((send) => send.body.text.includes('Asia/Tokyo'))).toBe(true);
    expect(mocks.docs.get('security_sign_in_contexts/caller-1')?.timezones).toEqual([
      'Africa/Lagos',
      'Europe/London',
      'Asia/Tokyo',
    ]);
  });
});

describe('Phase 3 email templates', () => {
  it('renders verification, lifecycle, data-export and deletion notices', () => {
    const verification = emailVerificationEmail({
      name: 'Ada <Lovelace>',
      code: '123456',
      verifyUrl: 'https://kith.test/verify-email?token=abc.def',
      expiresInMinutes: 1440,
    });
    expect(verification.subject).toBe('Verify your email for Kith');
    expect(verification.html).toContain('123456');
    expect(verification.html).not.toContain('<Lovelace>');
    expect(verification.text).toContain('Verify email: https://kith.test/verify-email?token=abc.def');

    const lifecycle = lifecycleEmail({
      name: 'Ada',
      campaign: 'product_update',
      subject: 'A <fresh> update',
      heading: 'What changed',
      body: 'Line one <b>bold</b>\nLine two',
      ctaLabel: 'See more',
      ctaUrl: 'https://kith.test/updates',
      appUrl: 'https://kith.test',
      unsubscribeUrl: 'https://kith.test/api/email/unsubscribe?token=abc.def',
      settingsUrl: 'https://kith.test/settings?tab=notifications',
    });
    expect(lifecycle.subject).toBe('A <fresh> update');
    expect(lifecycle.html).toContain('A &lt;fresh&gt; update');
    expect(lifecycle.html).not.toContain('<b>bold</b>');
    expect(lifecycle.html).toContain('api/email/unsubscribe?token=abc.def');
    expect(lifecycle.text).toContain('Line two');
    expect(lifecycle.text).toContain(
      'Unsubscribe: https://kith.test/api/email/unsubscribe?token=abc.def',
    );

    const exportReady = dataExportReadyEmail({
      name: 'Ada',
      downloadUrl: 'https://files.kith.test/export.zip',
      requestedAt: '2026-12-28T10:00:00.000Z',
      expiresAt: '2027-01-04T10:00:00.000Z',
      appUrl: 'https://kith.test',
    });
    expect(exportReady.subject).toBe('Your Kith data export is ready');
    expect(exportReady.text).toContain('Download your export: https://files.kith.test/export.zip');
    expect(exportReady.text).toContain('Download expires:');

    const deleted = accountDeletionCompletedEmail({ name: 'Ada', appUrl: 'https://kith.test' });
    expect(deleted.subject).toBe('Your Kith account has been deleted');
    expect(deleted.html).toContain('Your profile, posts and memberships are no longer available');
    expect(deleted.text).toContain('Some transaction and legal records may be retained');
  });

  it('renders support, ops, dispute and event-update notices', () => {
    const ack = supportAcknowledgementEmail({
      name: 'Ada',
      subject: 'Help <needed>',
      message: 'My upload failed with <error>',
      referenceId: 'ref-1',
      appUrl: 'https://kith.test',
    });
    expect(ack.subject).toBe('We received your message — Help <needed>');
    expect(ack.html).toContain('Help &lt;needed&gt;');
    expect(ack.html).toContain('ref-1');
    expect(ack.text).toContain('Reference: ref-1');

    const forward = supportForwardEmail({
      name: 'Ada',
      email: 'ada@example.com',
      uid: 'ada-1',
      subject: 'Help <needed>',
      message: 'My upload failed',
      referenceId: 'ref-1',
      appUrl: 'https://kith.test',
    });
    expect(forward.subject).toBe('[Support] Help <needed>');
    expect(forward.html).toContain('Ada &lt;ada@example.com&gt;');
    expect(forward.text).toContain('Member ID: ada-1');

    const alert = opsAlertEmail({
      kind: 'payout_failed',
      title: 'Creator payout failed',
      detail: 'Bank rejected <payout>',
      fields: [{ label: 'Payout', value: 'pay-1' }],
      occurredAt: '2026-12-29T10:00:00.000Z',
      linkUrl: 'https://kith.test/admin',
      appUrl: 'https://kith.test',
    });
    expect(alert.subject).toBe('[Kith Ops] Creator payout failed');
    expect(alert.html).toContain('Bank rejected &lt;payout&gt;');
    expect(alert.text).toContain('Payout: pay-1');

    const summary = opsDailySummaryEmail({
      dateLabel: '2026-12-28',
      revenue: [{ currency: 'NGN', grossCents: 500000, orders: 2, refundsCents: 10000 }],
      payouts: [
        { currency: 'NGN', paidCents: 200000, failedCents: 50000, count: 1, failedCount: 1 },
      ],
      appUrl: 'https://kith.test',
    });
    expect(summary.subject).toBe('Kith daily summary — 2026-12-28');
    expect(summary.html).toContain('5,000');
    expect(summary.text).toContain('1 failed');
    expect(summary.text).toContain('refunds');

    const buyerDispute = disputeEmail({
      name: 'Ada',
      role: 'buyer',
      status: 'opened',
      disputeId: 'dp-1',
      orderId: 'order-1',
      amountCents: 250000,
      currency: 'NGN',
      reason: 'fraudulent',
      evidenceDueBy: '2027-01-05T00:00:00.000Z',
      appUrl: 'https://kith.test',
      linkPath: '/library',
    });
    expect(buyerDispute.subject).toBe('A payment dispute was opened');
    expect(buyerDispute.text).toContain('Reason: fraudulent');
    expect(buyerDispute.text).toContain('https://kith.test/library');

    const sellerDispute = disputeEmail({
      name: 'Ada',
      role: 'seller',
      status: 'lost',
      disputeId: 'dp-1',
      orderId: 'order-1',
      amountCents: 250000,
      currency: 'NGN',
      appUrl: 'https://kith.test',
      linkPath: '/studio/orders',
    });
    expect(sellerDispute.subject).toBe('The chargeback on your sale was lost');
    expect(sellerDispute.text).toContain('https://kith.test/studio/orders');

    const rescheduled = eventUpdateEmail({
      name: 'Ada',
      eventTitle: 'Launch <party>',
      kind: 'rescheduled',
      changes: ['date/time', 'location'],
      startsAt: '2027-01-02T12:00:00.000Z',
      locationName: 'Lagos',
      url: 'https://kith.test/events/evt-1',
      appUrl: 'https://kith.test',
    });
    expect(rescheduled.subject).toBe('Launch <party> was rescheduled');
    expect(rescheduled.html).toContain('Launch &lt;party&gt;');
    expect(rescheduled.text).toContain('What changed: date/time, location');
    expect(rescheduled.text).toContain('View event: https://kith.test/events/evt-1');

    const cancelled = eventUpdateEmail({
      name: 'Ada',
      eventTitle: 'Launch party',
      kind: 'cancelled',
      url: 'https://kith.test/events/evt-1',
      appUrl: 'https://kith.test',
    });
    expect(cancelled.subject).toBe('Launch party was cancelled');
    expect(cancelled.text).not.toContain('View event:');
    expect(cancelled.text).toContain('has been cancelled');
  });

  it('renders price-drop, back-in-stock, review-request and new-article notices', () => {
    const drop = priceDropEmail({
      name: 'Ada',
      productTitle: 'Preset <pack>',
      oldPriceCents: 50000,
      newPriceCents: 20000,
      currency: 'NGN',
      url: 'https://kith.test/products/prod-1',
      appUrl: 'https://kith.test',
    });
    expect(drop.subject).toMatch(/^Price drop: Preset <pack> is now /);
    expect(drop.html).toContain('Preset &lt;pack&gt;');
    expect(drop.text).toContain('https://kith.test/products/prod-1');

    const back = backInStockEmail({
      name: 'Ada',
      productTitle: 'Preset pack',
      priceCents: 20000,
      currency: 'NGN',
      url: 'https://kith.test/products/prod-1',
      appUrl: 'https://kith.test',
    });
    expect(back.subject).toBe('Back in stock: Preset pack');
    expect(back.html).toContain('available to buy again');

    const review = reviewRequestEmail({
      name: 'Ada',
      productTitle: 'Preset pack',
      url: 'https://kith.test/products/prod-1#reviews',
      appUrl: 'https://kith.test',
    });
    expect(review.subject).toBe('How was Preset pack?');
    expect(review.text).toContain('https://kith.test/products/prod-1#reviews');

    const article = newArticleEmail({
      name: 'Ada',
      authorName: 'Maya',
      articleTitle: 'Design <systems>',
      excerpt: 'Notes on scale',
      url: 'https://kith.test/article/art-1',
      appUrl: 'https://kith.test',
    });
    expect(article.subject).toBe('Maya published a new story');
    expect(article.html).toContain('Design &lt;systems&gt;');
    expect(article.text).toContain('https://kith.test/article/art-1');
  });
});

function setupVerifyAccount(uid: string, overrides: Record<string, any> = {}) {
  mocks.authState.decoded = {
    uid,
    firebase: {
      identities: { password: [`${uid}@example.com`] },
      sign_in_provider: 'password',
    },
  };
  mocks.authState.user = {
    uid,
    email: `${uid}@example.com`,
    emailVerified: false,
    displayName: 'Ada Lovelace',
    providerData: [{ providerId: 'password', email: `${uid}@example.com` }],
    ...overrides,
  };
}

describe('email verification', () => {
  it('sends a hashed Notix code and signed link, enforces cooldown and confirms the code', async () => {
    setupVerifyAccount('verify-1');
    const requested = await requestOrConfirmEmailVerification({}, 'Bearer token');
    expect(requested.status).toBe(200);
    expect(requested.body).toMatchObject({ ok: true, sent: true, skipped: null });
    expect(typeof requested.body.expiresAt).toBe('string');

    const firstSend = sentBodies();
    expect(firstSend).toHaveLength(1);
    expect(firstSend[0].key).toMatch(/^email-verification:verify-1:/);
    expect(firstSend[0].body.to).toBe('verify-1@example.com');
    expect(firstSend[0].body.subject).toBe('Verify your email for Kith');
    const code = /Verification code: (\d{6})/.exec(firstSend[0].body.text)?.[1];
    const token = /verify-email\?token=([^\s]+)/.exec(firstSend[0].body.text)?.[1];
    expect(code).toMatch(/^\d{6}$/);
    expect(token).toBeTruthy();

    const stored = mocks.docs.get('email_verifications/verify-1')!;
    expect(stored).toMatchObject({
      uid: 'verify-1',
      email: 'verify-1@example.com',
      attempts: 0,
    });
    expect(stored.codeHash).toHaveLength(64);
    expect(stored.tokenHash).toHaveLength(64);
    expect(stored.codeHash).not.toContain(code);
    expect(stored.tokenHash).not.toContain(token);

    const cooldown = await requestOrConfirmEmailVerification({}, 'Bearer token');
    expect(cooldown).toMatchObject({ status: 200, body: { ok: true, sent: false, skipped: 'cooldown' } });
    expect(sentBodies()).toHaveLength(1);

    const wrongCode = code === '000000' ? '111111' : '000000';
    const wrong = await requestOrConfirmEmailVerification({ code: wrongCode }, 'Bearer token');
    expect(wrong.status).toBe(400);
    expect(mocks.docs.get('email_verifications/verify-1')?.attempts).toBe(1);

    const confirmed = await requestOrConfirmEmailVerification({ code }, 'Bearer token');
    expect(confirmed).toMatchObject({ status: 200, body: { verified: true } });
    expect(mocks.authState.updated).toContainEqual({
      uid: 'verify-1',
      patch: { emailVerified: true },
    });
    expect(mocks.docs.has('email_verifications/verify-1')).toBe(false);
    expect(sentBodies()).toHaveLength(1);
  });

  it('confirms signed links publicly, rejects tampering, expiry and too many attempts', async () => {
    setupVerifyAccount('verify-2');
    await requestOrConfirmEmailVerification({}, 'Bearer token');
    const token = /verify-email\?token=([^\s]+)/.exec(sentBodies()[0].body.text)?.[1]!;
    expect(token).toBeTruthy();

    const tampered = await confirmEmailVerificationToken(`${token.slice(0, -1)}x`);
    expect(tampered.status).toBe(400);

    // Expired challenge is rejected even with an otherwise valid token.
    mocks.docs.set('email_verifications/verify-2', {
      ...mocks.docs.get('email_verifications/verify-2'),
      expiresAt: '2020-01-01T00:00:00.000Z',
    });
    const expired = await confirmEmailVerificationToken(token);
    expect(expired.status).toBe(400);
    expect(String(expired.body.error)).toContain('expired');

    // Fresh link confirms publicly, marks the Firebase user verified and clears the challenge.
    setupVerifyAccount('verify-3');
    mocks.authState.user!.email = 'verify-3@example.com';
    await requestOrConfirmEmailVerification({}, 'Bearer token');
    const token3 = /verify-email\?token=([^\s]+)/.exec(sentBodies()[1].body.text)?.[1]!;
    const ok = await confirmEmailVerificationToken(token3);
    expect(ok).toMatchObject({ status: 200, body: { verified: true } });
    expect(mocks.authState.updated).toContainEqual({
      uid: 'verify-3',
      patch: { emailVerified: true },
    });
    expect(mocks.docs.has('email_verifications/verify-3')).toBe(false);

    // Attempt limit blocks further code guesses.
    setupVerifyAccount('verify-4');
    await requestOrConfirmEmailVerification({}, 'Bearer token');
    const code4 = /Verification code: (\d{6})/.exec(sentBodies()[2].body.text)?.[1]!;
    mocks.docs.set('email_verifications/verify-4', {
      ...mocks.docs.get('email_verifications/verify-4'),
      attempts: 5,
    });
    const blocked = await requestOrConfirmEmailVerification({ code: code4 }, 'Bearer token');
    expect(blocked.status).toBe(429);
  });

  it('trusts Google accounts automatically and skips verified and emailless accounts', async () => {
    mocks.authState.decoded = {
      uid: 'google-1',
      firebase: {
        identities: { 'google.com': ['google-1@example.com'], email: ['google-1@example.com'] },
        sign_in_provider: 'google.com',
      },
    };
    mocks.authState.user = {
      uid: 'google-1',
      email: 'google-1@example.com',
      emailVerified: false,
      providerData: [{ providerId: 'google.com', email: 'google-1@example.com' }],
    };
    mocks.docs.set('email_verifications/google-1', { uid: 'google-1' });
    const google = await requestOrConfirmEmailVerification({}, 'Bearer token');
    expect(google).toMatchObject({
      status: 200,
      body: { verified: true, updated: true, trusted: true },
    });
    expect(mocks.authState.updated).toEqual([
      { uid: 'google-1', patch: { emailVerified: true } },
    ]);
    expect(mocks.docs.has('email_verifications/google-1')).toBe(false);
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    setupVerifyAccount('verified-1', { emailVerified: true });
    const already = await requestOrConfirmEmailVerification({}, 'Bearer token');
    expect(already).toMatchObject({ status: 200, body: { verified: true, alreadyVerified: true } });
    expect(mocks.fetchMock).not.toHaveBeenCalled();

    setupVerifyAccount('no-email-1', { email: null, providerData: [] });
    const missing = await requestOrConfirmEmailVerification({}, 'Bearer token');
    expect(missing.status).toBe(400);
    expect(String(missing.body.error)).toContain('email address');

    const unauthenticated = await requestOrConfirmEmailVerification({});
    expect(unauthenticated.status).toBe(401);
    expect(mocks.fetchMock).not.toHaveBeenCalled();
  });
});

describe('Phase 3 support and notice routes', () => {
  it('stores support requests and sends both an acknowledgement and a forwarded copy', async () => {
    process.env.SUPPORT_EMAIL = 'help@kith.test';
    seedUser('support-1', { email: 'member@example.com', display_name: 'Ada Lovelace' });
    mocks.caller.uid = 'support-1';

    const result = await handleEmailSupport(
      { subject: 'Upload keeps failing', message: 'My upload keeps failing with an error.' },
      'Bearer token',
    );
    expect(result.status).toBe(200);
    const body = result.body as Record<string, any>;
    expect(body).toMatchObject({ ok: true, acknowledged: true, forwarded: true });
    const referenceId = String(body.referenceId);
    expect(referenceId).toBeTruthy();
    expect(mocks.docs.get(`support_messages/${referenceId}`)).toMatchObject({
      uid: 'support-1',
      email: 'member@example.com',
      subject: 'Upload keeps failing',
      message: 'My upload keeps failing with an error.',
      status: 'open',
    });

    const sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends[0].key).toBe(`support:ack:${referenceId}`);
    expect(sends[0].body.to).toBe('member@example.com');
    expect(sends[0].body.subject).toBe('We received your message — Upload keeps failing');
    expect(sends[1].key).toBe(`support:forward:${referenceId}`);
    expect(sends[1].body.to).toBe('help@kith.test');
    expect(sends[1].body.subject).toBe('[Support] Upload keeps failing');
    expect(sends[1].body.replyTo).toBe('member@example.com');

    const invalid = await handleEmailSupport({ subject: 'x', message: 'short' }, 'Bearer token');
    expect(invalid.status).toBe(400);
    expect((await handleEmailSupport({ subject: 'Help me', message: 'Long enough message here.' })).status).toBe(401);
  });

  it('resolves support and ops recipients with documented fallbacks', () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    process.env.EMAIL_OPS_RECIPIENTS = 'second@kith.test, OPS@kith.test';
    expect(opsRecipients()).toEqual(['ops@kith.test', 'second@kith.test']);
    expect(supportRecipient()).toBe('ops@kith.test');
    process.env.SUPPORT_EMAIL = 'help@kith.test';
    expect(supportRecipient()).toBe('help@kith.test');
    delete process.env.SUPPORT_EMAIL;
    delete process.env.OPS_EMAIL;
    process.env.NOTIX_REPLY_TO = 'reply@kith.test';
    expect(supportRecipient()).toBe('reply@kith.test');
  });

  it('notifies event registrants and the host with host/admin authorization', async () => {
    const eventPrefs = { notifications: { matrix: { events: { email: true } } } };
    seedUser('host-1', { settings: eventPrefs });
    seedUser('attendee-1', { settings: eventPrefs });
    seedUser('attendee-2', { settings: eventPrefs });
    seedUser('admin-1', { role: 'admin', settings: eventPrefs });
    mocks.docs.set('events/evt-1', {
      title: 'Launch party',
      hostId: 'host-1',
      startDate: '2027-01-02T12:00:00.000Z',
      locationName: 'Lagos',
      isOffline: false,
    });
    mocks.docs.set('events/evt-1/registrations/reg-a', { userId: 'attendee-1' });
    mocks.docs.set('events/evt-1/registrations/reg-b', { userId: 'attendee-2' });
    mocks.docs.set('events/evt-1/registrations/reg-host', { userId: 'host-1' });

    mocks.caller.uid = 'host-1';
    const rescheduled = await handleEmailEvent(
      {
        eventId: 'evt-1',
        kind: 'rescheduled',
        changes: ['date/time', 'location'],
        updateId: 'u-1',
      },
      'Bearer token',
    );
    expect(rescheduled).toMatchObject({
      status: 200,
      body: { ok: true, recipients: 2, sent: 2 },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends.map((send) => send.key)).toEqual([
      'notify:event-update:evt-1:attendee-1:u-1',
      'notify:event-update:evt-1:attendee-2:u-1',
    ]);
    expect(sends[0].body.subject).toBe('Launch party was rescheduled');
    expect(sends[0].body.text).toContain('What changed: date/time, location');
    expect(sends.every((send) => send.body.to !== 'host-1@example.com')).toBe(true);

    mocks.caller.uid = 'attendee-1';
    const denied = await handleEmailEvent({ eventId: 'evt-1', kind: 'updated' }, 'Bearer token');
    expect(denied.status).toBe(403);
    expect(sentBodies()).toHaveLength(2);

    mocks.caller.uid = 'admin-1';
    const cancelled = await handleEmailEvent(
      { eventId: 'evt-1', kind: 'cancelled', updateId: 'u-2' },
      'Bearer token',
    );
    expect(cancelled).toMatchObject({
      status: 200,
      body: { ok: true, recipients: 3, sent: 3 },
    });
    const cancelSends = sentBodies().slice(2);
    expect(cancelSends).toHaveLength(3);
    expect(cancelSends.map((send) => send.body.to).sort()).toEqual([
      'attendee-1@example.com',
      'attendee-2@example.com',
      'host-1@example.com',
    ]);
    expect(cancelSends.every((send) => send.body.subject === 'Launch party was cancelled')).toBe(
      true,
    );

    const missing = await handleEmailEvent({ eventId: 'missing', kind: 'updated' }, 'Bearer token');
    expect(missing.status).toBe(404);
  });

  it('alerts previous buyers on price drops and back-in-stock publishing', async () => {
    seedUser('creator-1');
    seedUser('buyer-1');
    seedUser('buyer-2');
    seedUser('other-1');
    mocks.tables.products.push({
      id: 'prod-1',
      title: 'Preset pack',
      creator_uid: 'creator-1',
      status: 'published',
      price_cents: 20000,
      currency: 'NGN',
      updated_at: '2026-12-29T00:00:00.000Z',
    });
    mocks.tables.purchases.push(
      { product_id: 'prod-1', buyer_id: 'buyer-1', status: 'completed' },
      { product_id: 'prod-1', buyer_id: 'buyer-2', status: 'completed' },
      { product_id: 'prod-1', buyer_id: 'other-1', status: 'refunded' },
    );

    mocks.caller.uid = 'creator-1';
    const drop = await handleEmailProduct(
      { kind: 'price_drop', productId: 'prod-1', oldPriceCents: 50000, revision: 'rev-1' },
      'Bearer token',
    );
    expect(drop).toMatchObject({
      status: 200,
      body: { ok: true, sent: 2, queued: 0, skipped: 0 },
    });
    let sends = sentBodies();
    expect(sends.map((send) => send.key)).toEqual([
      'product-price-drop:prod-1:buyer-1:rev-1',
      'product-price-drop:prod-1:buyer-2:rev-1',
    ]);
    expect(sends[0].body.to).toBe('buyer-1@example.com');
    expect(sends[0].body.subject).toMatch(/^Price drop: Preset pack is now /);
    expect(sends[0].body.text).toContain('https://kith.test/products/prod-1');

    const invalidPrice = await handleEmailProduct(
      { kind: 'price_drop', productId: 'prod-1', oldPriceCents: 10000 },
      'Bearer token',
    );
    expect(invalidPrice.status).toBe(400);

    mocks.caller.uid = 'other-1';
    const forbidden = await handleEmailProduct(
      { kind: 'price_drop', productId: 'prod-1', oldPriceCents: 50000 },
      'Bearer token',
    );
    expect(forbidden.status).toBe(403);

    // Fallback audience lookup uses paid order items when the purchases table has no rows.
    mocks.tables.purchases.length = 0;
    mocks.tables.products.push({
      id: 'prod-2',
      title: 'Font bundle',
      creator_uid: 'creator-1',
      status: 'published',
      price_cents: 15000,
      currency: 'NGN',
      updated_at: '2026-12-29T01:00:00.000Z',
    });
    mocks.tables.order_items.push(
      { order_id: 'order-paid', product_id: 'prod-2' },
      { order_id: 'order-pending', product_id: 'prod-2' },
    );
    mocks.tables.orders.push(
      { id: 'order-paid', buyer_id: 'buyer-2', status: 'paid' },
      { id: 'order-pending', buyer_id: 'other-1', status: 'pending' },
    );
    mocks.caller.uid = 'creator-1';
    const restocked = await handleEmailProduct(
      { kind: 'back_in_stock', productId: 'prod-2', revision: 'cycle-2' },
      'Bearer token',
    );
    expect(restocked).toMatchObject({
      status: 200,
      body: { ok: true, sent: 1, queued: 0, skipped: 0 },
    });
    sends = sentBodies();
    expect(sends).toHaveLength(3);
    expect(sends[2].key).toBe('back-in-stock:prod-2:buyer-2:cycle-2');
    expect(sends[2].body.to).toBe('buyer-2@example.com');
    expect(sends[2].body.subject).toBe('Back in stock: Font bundle');

    mocks.tables.products.find((product) => product.id === 'prod-2')!.status = 'paused';
    const notPublished = await handleEmailProduct(
      { kind: 'back_in_stock', productId: 'prod-2', revision: 'cycle-3' },
      'Bearer token',
    );
    expect(notPublished).toMatchObject({
      status: 200,
      body: { ok: true, sent: 0, skipped: 'not_published' },
    });
    expect(sentBodies()).toHaveLength(3);
  });

  it('notifies followers when an article is first published', async () => {
    const socialPrefs = { notifications: { matrix: { social: { email: true } } } };
    seedUser('author-1', { display_name: 'Ada Author' });
    seedUser('follower-1', { settings: socialPrefs });
    seedUser('follower-3', { settings: socialPrefs });
    mocks.docs.set('articles/art-1', {
      title: 'Design <systems>',
      subtitle: 'Notes on scale',
      authorUid: 'author-1',
      authorName: 'Ada',
      status: 'published',
    });
    mocks.tables.user_followers.push(
      { user_id: 'author-1', follower_id: 'follower-1' },
      { user_id: 'author-1', follower_id: 'author-1' },
    );

    mocks.caller.uid = 'author-1';
    const result = await handleEmailArticle({ articleId: 'art-1' }, 'Bearer token');
    expect(result).toMatchObject({
      status: 200,
      body: { ok: true, sent: 1, queued: 0, skipped: 0 },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('notify:new-article:art-1:follower-1');
    expect(sends[0].body.to).toBe('follower-1@example.com');
    expect(sends[0].body.subject).toBe('Ada published a new story');
    expect(sends[0].body.html).toContain('Design &lt;systems&gt;');

    mocks.caller.uid = 'follower-1';
    const forbidden = await handleEmailArticle({ articleId: 'art-1' }, 'Bearer token');
    expect(forbidden.status).toBe(403);

    mocks.docs.set('articles/art-draft', {
      title: 'Draft',
      authorUid: 'author-1',
      status: 'draft',
    });
    mocks.caller.uid = 'author-1';
    const draft = await handleEmailArticle({ articleId: 'art-draft' }, 'Bearer token');
    expect(draft.status).toBe(409);

    // Firestore follower subcollection is used when the Supabase table has no rows.
    mocks.tables.user_followers.length = 0;
    mocks.docs.set('users/author-1/followers/follower-3', { createdAt: '2026-12-01T00:00:00Z' });
    mocks.docs.set('articles/art-2', {
      title: 'Second story',
      authorUid: 'author-1',
      authorName: 'Ada',
      status: 'published',
    });
    const fallback = await handleEmailArticle({ articleId: 'art-2' }, 'Bearer token');
    expect(fallback).toMatchObject({ status: 200, body: { ok: true, sent: 1 } });
    expect(sentBodies()).toHaveLength(2);
    expect(sentBodies()[1].key).toBe('notify:new-article:art-2:follower-3');
    expect(sentBodies()[1].body.to).toBe('follower-3@example.com');
  });

  it('sends lifecycle campaigns to opted-in members only, respecting pause and quiet hours', async () => {
    seedUser('admin-1', { role: 'admin' });
    seedUser('target-1');
    seedUser('target-2', {
      settings: { notifications: { matrix: { platform: { email: false } } } },
    });
    seedUser('paused-1', {
      settings: {
        notifications: {
          matrix: { platform: { email: true } },
          pauseUntil: '2099-01-01T00:00:00.000Z',
        },
      },
    });

    mocks.caller.uid = 'admin-1';
    const result = await handleEmailCampaign(
      {
        campaign: 'newsletter',
        recipientIds: ['target-1', 'target-2', 'paused-1'],
        batchId: 'batch-1',
        subject: 'December news',
        heading: 'Fresh from Kith',
        body: 'Line one\nLine two',
        ctaLabel: 'Read more',
        ctaUrl: 'https://kith.test/news',
      },
      'Bearer token',
    );
    expect(result).toMatchObject({
      status: 200,
      body: {
        ok: true,
        campaign: 'newsletter',
        batchId: 'batch-1',
        scanned: 3,
        sent: 1,
        skipped: 2,
        errors: 0,
      },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('lifecycle:newsletter:target-1:batch-1');
    expect(sends[0].body.to).toBe('target-1@example.com');
    expect(sends[0].body.subject).toBe('December news');
    expect(sends[0].body.html).toContain('api/email/unsubscribe?token=');
    expect(sends[0].body.text).toContain(
      'Unsubscribe: https://kith.test/api/email/unsubscribe?token=',
    );
    expect(sends[0].body.text).toContain('Line two');

    mocks.caller.uid = 'target-1';
    const forbidden = await handleEmailCampaign(
      { campaign: 'newsletter', recipientIds: ['target-1'] },
      'Bearer token',
    );
    expect(forbidden.status).toBe(403);

    mocks.caller.uid = 'admin-1';
    const invalid = await handleEmailCampaign({ campaign: 'spam' }, 'Bearer token');
    expect(invalid.status).toBe(400);

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T23:30:00.000Z'));
    seedUser('quiet-1', {
      settings: {
        notifications: {
          matrix: { platform: { email: true } },
          quietHours: { enabled: true, start: '22:00', end: '07:00' },
        },
      },
    });
    const quiet = await sendLifecycleEmail({
      uid: 'quiet-1',
      campaign: 'newsletter',
      key: 'lifecycle:newsletter:quiet-1:test',
    });
    expect(quiet).toEqual({ ok: false, skipped: 'quiet_hours' });
    expect(sentBodies()).toHaveLength(1);
  });

  it('handles data-export requests, admin ready notices and deletion-completed notices', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    seedUser('member-1', { email: 'member@example.com', display_name: 'Ada Lovelace' });
    seedUser('admin-1', { role: 'admin' });

    mocks.caller.uid = 'member-1';
    const requested = await handleEmailAccount(
      { action: 'request_data_export', note: 'Please include my posts' },
      'Bearer token',
    );
    expect(requested.status).toBe(200);
    const requestId = String((requested.body as Record<string, any>).requestId);
    expect(requested.body).toMatchObject({ ok: true, requestId, alerted: true });
    expect(mocks.docs.get(`data_export_requests/${requestId}`)).toMatchObject({
      id: requestId,
      uid: 'member-1',
      email: 'member@example.com',
      note: 'Please include my posts',
      status: 'pending',
    });
    let sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe(`ops:data-export:${requestId}`);
    expect(sends[0].body.to).toBe('ops@kith.test');
    expect(sends[0].body.subject).toBe('[Kith Ops] Data export requested');
    expect(sends[0].body.text).toContain('Please include my posts');

    mocks.docs.set('data_export_requests/req-2', {
      id: 'req-2',
      uid: 'member-1',
      email: 'member@example.com',
      status: 'pending',
    });
    mocks.caller.uid = 'admin-1';
    const ready = await handleEmailAccount(
      {
        action: 'data_export_ready',
        requestId: 'req-2',
        downloadUrl: 'https://files.kith.test/export.zip',
        expiresAt: '2027-01-05T00:00:00.000Z',
      },
      'Bearer token',
    );
    expect(ready).toMatchObject({ status: 200, body: { ok: true, sent: true } });
    expect(mocks.docs.get('data_export_requests/req-2')).toMatchObject({
      status: 'ready',
      downloadUrl: 'https://files.kith.test/export.zip',
      readyBy: 'admin-1',
    });
    sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends[1].key).toMatch(/^data-export:member-1:/);
    expect(sends[1].body.to).toBe('member@example.com');
    expect(sends[1].body.subject).toBe('Your Kith data export is ready');
    expect(sends[1].body.text).toContain('https://files.kith.test/export.zip');

    const deleted = await handleEmailAccount(
      { action: 'deletion_completed', email: 'gone@example.com', name: 'Ada' },
      'Bearer token',
    );
    expect(deleted).toMatchObject({ status: 200, body: { ok: true, sent: true } });
    sends = sentBodies();
    expect(sends).toHaveLength(3);
    expect(sends[2].key).toMatch(/^account-deleted:/);
    expect(sends[2].body.to).toBe('gone@example.com');
    expect(sends[2].body.subject).toBe('Your Kith account has been deleted');

    mocks.caller.uid = 'member-1';
    const denied = await handleEmailAccount(
      { action: 'data_export_ready', uid: 'member-1' },
      'Bearer token',
    );
    expect(denied.status).toBe(403);
    const unknown = await handleEmailAccount({ action: 'not_real' }, 'Bearer token');
    expect(unknown.status).toBe(400);
  });

  it('sends moderation report alerts to ops and skips them when no ops inbox is configured', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    mocks.caller.uid = 'reporter-1';
    const result = await handleEmailReport(
      {
        reportId: 'rep-1',
        targetType: 'message',
        targetId: 'msg-1',
        reason: 'spam',
        details: 'selling <script>',
        communityId: 'comm-1',
        channelId: 'general',
      },
      'Bearer token',
    );
    expect(result).toMatchObject({ status: 200, body: { ok: true, sent: true, skipped: null } });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('ops:report:rep-1');
    expect(sends[0].body.to).toBe('ops@kith.test');
    expect(sends[0].body.subject).toBe('[Kith Ops] New report in the moderation queue');
    expect(sends[0].body.html).toContain('selling &lt;script&gt;');
    expect(sends[0].body.text).toContain('Target: message: msg-1');
    expect(sends[0].body.text).toContain('Reason: spam');
    expect(sends[0].body.text).toContain('Community: comm-1');
    expect(sends[0].body.text).toContain('Reporter: reporter-1');

    const invalid = await handleEmailReport({ targetId: 'msg-1' }, 'Bearer token');
    expect(invalid.status).toBe(400);

    delete process.env.OPS_EMAIL;
    const skipped = await handleEmailReport(
      { reportId: 'rep-2', targetType: 'message', targetId: 'msg-2', reason: 'spam' },
      'Bearer token',
    );
    expect(skipped).toMatchObject({
      status: 200,
      body: { ok: true, sent: false, skipped: 'no_ops_recipient' },
    });
    expect(sentBodies()).toHaveLength(1);
  });
});

describe('Phase 3 scheduled jobs and ops alerts', () => {
  it('sends onboarding tips and monthly re-engagement through the lifecycle job', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-29T12:00:00.000Z');
    vi.setSystemTime(now);
    seedUser('new-user', {
      created_at: '2026-12-27T12:00:00.000Z',
      updated_at: '2026-12-28T12:00:00.000Z',
    });
    seedUser('week-user', {
      created_at: '2026-12-20T12:00:00.000Z',
      updated_at: '2026-12-28T12:00:00.000Z',
    });
    seedUser('inactive-user', {
      created_at: '2026-10-01T12:00:00.000Z',
      updated_at: '2026-11-01T12:00:00.000Z',
    });
    seedUser('paused-user', {
      created_at: '2026-12-27T12:00:00.000Z',
      updated_at: '2026-12-28T12:00:00.000Z',
      settings: {
        notifications: {
          matrix: { platform: { email: true } },
          pauseUntil: '2026-12-30T00:00:00.000Z',
        },
      },
    });
    seedUser('muted-user', {
      created_at: '2026-12-27T12:00:00.000Z',
      updated_at: '2026-12-28T12:00:00.000Z',
      settings: { notifications: { matrix: { platform: { email: false } } } },
    });

    const result = await processLifecycleEmails(now);
    expect(result).toMatchObject({
      ok: true,
      scanned: 5,
      sent: 3,
      skipped: 2,
      errors: 0,
    });
    const sends = sentBodies();
    expect(sends.map((send) => send.key).sort()).toEqual([
      'lifecycle:onboarding:1:new-user',
      'lifecycle:onboarding:2:week-user',
      'lifecycle:re_engagement:inactive-user:2026-12',
    ]);
    const tip1 = sends.find((send) => send.key === 'lifecycle:onboarding:1:new-user')!;
    expect(tip1.body.to).toBe('new-user@example.com');
    expect(tip1.body.subject).toBe('A quick tip for getting started on Kith');
    expect(tip1.body.html).toContain('api/email/unsubscribe?token=');
    const tip2 = sends.find((send) => send.key === 'lifecycle:onboarding:2:week-user')!;
    expect(tip2.body.subject).toBe('Your next step on Kith');
    const reEngage = sends.find((send) =>
      send.key.startsWith('lifecycle:re_engagement:inactive-user:'),
    )!;
    expect(reEngage.body.subject).toBe('We saved your seat on Kith');

    const repeat = await processLifecycleEmails(now);
    expect(repeat).toMatchObject({ scanned: 5, sent: 0, skipped: 5 });
    expect(sentBodies()).toHaveLength(3);
  });

  it('sends one review request per paid order, skips reviewed items and queues digest-mode buyers', async () => {
    const now = new Date('2026-12-29T12:00:00.000Z');
    seedUser('buyer-1');
    seedUser('buyer-2');
    seedUser('buyer-3', { settings: { notifications: { digest: 'daily' } } });
    mocks.tables.products.push(
      { id: 'prod-1', title: 'Preset pack', status: 'published' },
      { id: 'prod-2', title: 'Font bundle', status: 'published' },
    );
    mocks.tables.order_items.push(
      { order_id: 'order-1', product_id: 'prod-1' },
      { order_id: 'order-2', product_id: 'prod-1' },
      { order_id: 'order-3', product_id: 'prod-2' },
      { order_id: 'order-old', product_id: 'prod-1' },
    );
    mocks.tables.orders.push(
      {
        id: 'order-1',
        kind: 'product',
        buyer_id: 'buyer-1',
        target_id: 'prod-1',
        status: 'paid',
        paid_at: '2026-12-19T12:00:00.000Z',
      },
      {
        id: 'order-2',
        kind: 'product',
        buyer_id: 'buyer-2',
        target_id: 'prod-1',
        status: 'paid',
        paid_at: '2026-12-19T12:00:00.000Z',
      },
      {
        id: 'order-3',
        kind: 'product',
        buyer_id: 'buyer-3',
        target_id: 'prod-2',
        status: 'paid',
        paid_at: '2026-12-19T12:00:00.000Z',
      },
      {
        id: 'order-old',
        kind: 'product',
        buyer_id: 'buyer-1',
        target_id: 'prod-1',
        status: 'paid',
        paid_at: '2026-12-01T12:00:00.000Z',
      },
    );
    mocks.tables.product_reviews.push({
      id: 'rev-1',
      product_id: 'prod-1',
      user_id: 'buyer-2',
    });

    const result = await processReviewRequestEmails(now);
    expect(result).toMatchObject({
      ok: true,
      scanned: 3,
      sent: 1,
      queued: 1,
      skipped: 1,
      errors: 0,
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe('review-request:order-1:prod-1');
    expect(sends[0].body.to).toBe('buyer-1@example.com');
    expect(sends[0].body.subject).toBe('How was Preset pack?');
    expect(sends[0].body.text).toContain('https://kith.test/products/prod-1#reviews');
    const queued = [...mocks.docs.entries()].filter(([key]) =>
      key.startsWith('email_digest_queue/'),
    );
    expect(queued).toHaveLength(1);
    expect(queued[0][1]).toMatchObject({
      recipientId: 'buyer-3',
      type: 'purchase',
      reason: 'digest',
    });

    const repeat = await processReviewRequestEmails(now);
    expect(repeat.sent).toBe(0);
    expect(sentBodies()).toHaveLength(1);
  });

  it('emails the previous day revenue and payout summary to every ops recipient', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    process.env.EMAIL_OPS_RECIPIENTS = 'second@kith.test, ops@kith.test';
    const now = new Date('2026-12-29T12:00:00.000Z');
    mocks.tables.orders.push(
      {
        id: 'o1',
        total_cents: 500000,
        currency: 'NGN',
        status: 'paid',
        paid_at: '2026-12-28T10:00:00.000Z',
      },
      {
        id: 'o2',
        total_cents: 20000,
        currency: 'USD',
        status: 'paid',
        paid_at: '2026-12-28T23:59:59.000Z',
      },
      {
        id: 'o3',
        total_cents: 99999,
        currency: 'NGN',
        status: 'paid',
        paid_at: '2026-12-27T23:59:59.000Z',
      },
      {
        id: 'o4',
        total_cents: 99999,
        currency: 'NGN',
        status: 'failed',
        paid_at: '2026-12-28T10:00:00.000Z',
      },
    );
    mocks.tables.order_refunds.push({
      amount_cents: 10000,
      currency: 'NGN',
      status: 'succeeded',
      created_at: '2026-12-28T11:00:00.000Z',
    });
    mocks.tables.creator_payouts.push(
      {
        amount_cents: 200000,
        currency: 'NGN',
        status: 'paid',
        created_at: '2026-12-28T12:00:00.000Z',
      },
      {
        amount_cents: 50000,
        currency: 'NGN',
        status: 'failed',
        created_at: '2026-12-28T13:00:00.000Z',
      },
    );

    const result = await processOpsDailySummary(now);
    expect(result).toMatchObject({
      ok: true,
      sent: true,
      errors: 0,
      dateLabel: '2026-12-28',
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(2);
    expect(sends.map((send) => send.body.to).sort()).toEqual([
      'ops@kith.test',
      'second@kith.test',
    ]);
    expect(sends.every((send) => send.key.startsWith('ops-summary:2026-12-28:'))).toBe(true);
    expect(sends[0].body.subject).toBe('Kith daily summary — 2026-12-28');
    expect(sends[0].body.text).toContain('5,000');
    expect(sends[0].body.text).toContain('2,000');
    expect(sends[0].body.text).toContain('1 failed');
    expect(sends[0].body.text).toContain('refunds');

    delete process.env.OPS_EMAIL;
    delete process.env.EMAIL_OPS_RECIPIENTS;
    const skipped = await processOpsDailySummary(now);
    expect(skipped).toMatchObject({
      ok: true,
      sent: false,
      skipped: 'no_ops_recipient',
    });
    expect(sentBodies()).toHaveLength(2);
  });

  it('runs every Phase 2/3 job from processEmailJobs', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    const now = new Date('2026-12-29T12:00:00.000Z');
    const result = await processEmailJobs(now);
    expect(result.ok).toBe(true);
    expect(result.digests.ok).toBe(true);
    expect(result.reminders.ok).toBe(true);
    expect(result.boosts.ok).toBe(true);
    expect(result.lifecycle.ok).toBe(true);
    expect(result.reviews.ok).toBe(true);
    expect(result.opsSummary.ok).toBe(true);
  });

  it('notifies buyer, seller and ops about disputes and supports order-item seller fallback', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    seedUser('buyer-1');
    seedUser('seller-1');
    const orderId = '11111111-1111-4111-8111-111111111111';
    const fallbackOrderId = '22222222-2222-4222-8222-222222222222';
    mocks.tables.orders.push(
      {
        id: orderId,
        buyer_id: 'buyer-1',
        seller_id: 'seller-1',
        target_id: 'prod-1',
        kind: 'product',
        total_cents: 250000,
        currency: 'NGN',
        metadata: {},
      },
      {
        id: fallbackOrderId,
        buyer_id: 'buyer-1',
        seller_id: null,
        target_id: 'prod-1',
        kind: 'product',
        total_cents: 250000,
        currency: 'NGN',
        metadata: {},
      },
    );
    mocks.tables.order_items.push({ order_id: fallbackOrderId, creator_id: 'seller-1' });

    await notifyDisputeUpdate({
      disputeId: 'dp-1',
      orderId,
      status: 'opened',
      reason: 'fraudulent',
      evidenceDueBy: '2027-01-05T00:00:00.000Z',
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(3);
    const buyerSend = sends.find((send) => send.key === 'dispute:dp-1:opened:buyer')!;
    expect(buyerSend.body.to).toBe('buyer-1@example.com');
    expect(buyerSend.body.subject).toBe('A payment dispute was opened');
    expect(buyerSend.body.text).toContain('Reason: fraudulent');
    expect(buyerSend.body.text).toContain('https://kith.test/library');
    const sellerSend = sends.find((send) => send.key === 'dispute:dp-1:opened:seller')!;
    expect(sellerSend.body.to).toBe('seller-1@example.com');
    expect(sellerSend.body.subject).toBe('A chargeback was opened on your sale');
    expect(sellerSend.body.text).toContain('https://kith.test/studio/orders');
    const opsSend = sends.find((send) => send.key === 'ops:dispute:dp-1:opened')!;
    expect(opsSend.body.to).toBe('ops@kith.test');
    expect(opsSend.body.subject).toBe('[Kith Ops] Payment dispute opened');
    expect(opsSend.body.text).toContain(orderId);
    expect(opsSend.body.text).toContain('fraudulent');

    await notifyDisputeUpdate({
      disputeId: 'dp-2',
      orderId: fallbackOrderId,
      status: 'updated',
    });
    const followUp = sentBodies().slice(3);
    expect(followUp.map((send) => send.key).sort()).toEqual([
      'dispute:dp-2:updated:buyer',
      'dispute:dp-2:updated:seller',
      'ops:dispute:dp-2:updated',
    ]);
    expect(followUp.find((send) => send.key === 'dispute:dp-2:updated:seller')!.body.to).toBe(
      'seller-1@example.com',
    );
  });

  it('sends ops alerts for failed refunds and payouts without breaking member notices', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    seedUser('buyer-1');
    seedUser('seller-1');
    seedUser('creator-1');
    mocks.tables.order_refunds.push({
      id: 'ref-1',
      order_id: 'order-1',
      order_item_id: 'item-1',
      creator_id: 'seller-1',
      amount_cents: 10000,
      currency: 'NGN',
      reason: 'Buyer requested',
      failure_reason: 'Bank rejected the refund',
    });
    mocks.tables.orders.push({ id: 'order-1', buyer_id: 'buyer-1' });
    mocks.tables.order_items.push({ id: 'item-1', product_id: 'prod-1' });
    mocks.tables.products.push({ id: 'prod-1', title: 'Preset pack' });
    mocks.tables.creator_accounts.push({
      user_id: 'creator-1',
      account_name: 'Ada Bank',
      account_last4: '1234',
    });

    await notifyRefundUpdate({ refundId: 'ref-1', status: 'failed' });
    let sends = sentBodies();
    expect(sends).toHaveLength(3);
    expect(sends.map((send) => send.key).sort()).toEqual([
      'ops:refund-failed:ref-1',
      'refund:ref-1:failed:buyer',
      'refund:ref-1:failed:seller',
    ]);
    const refundOps = sends.find((send) => send.key === 'ops:refund-failed:ref-1')!;
    expect(refundOps.body.to).toBe('ops@kith.test');
    expect(refundOps.body.subject).toBe('[Kith Ops] Refund failed');
    expect(refundOps.body.text).toContain('Bank rejected the refund');
    expect(refundOps.body.text).toContain('Preset pack');

    await notifyPayoutUpdate({
      payoutId: 'pay-1',
      status: 'failed',
      creatorId: 'creator-1',
      amountCents: 50000,
      currency: 'NGN',
      failureReason: 'Account closed',
    });
    sends = sentBodies().slice(3);
    expect(sends).toHaveLength(2);
    expect(sends.map((send) => send.key).sort()).toEqual([
      'ops:payout-failed:pay-1',
      'payout:pay-1:failed',
    ]);
    const payoutMember = sends.find((send) => send.key === 'payout:pay-1:failed')!;
    expect(payoutMember.body.to).toBe('creator-1@example.com');
    expect(payoutMember.body.html).toContain('Account closed');
    const payoutOps = sends.find((send) => send.key === 'ops:payout-failed:pay-1')!;
    expect(payoutOps.body.to).toBe('ops@kith.test');
    expect(payoutOps.body.subject).toBe('[Kith Ops] Creator payout failed');
    expect(payoutOps.body.text).toContain('Account closed');
  });

  it('sends deliverability ops alerts from Notix webhooks when ops is configured', async () => {
    process.env.OPS_EMAIL = 'ops@kith.test';
    const payload = {
      type: 'email.bounced',
      data: {
        emailId: 'em_bounce_ops',
        to: [{ email: 'bounced@example.com' }],
        reason: 'mailbox_unavailable',
      },
    };
    const raw = Buffer.from(JSON.stringify(payload));
    const { signature, timestamp } = signWebhook(raw.toString('utf8'));
    const result = await handleNotixWebhook(raw, signature, timestamp);
    expect(result.status).toBe(200);
    let sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toMatch(/^ops:deliverability:/);
    expect(sends[0].body.to).toBe('ops@kith.test');
    expect(sends[0].body.subject).toContain('Email deliverability event');
    expect(sends[0].body.text).toContain('mailbox_unavailable');
    expect(sends[0].body.text).toContain('bounced@example.com');

    delete process.env.OPS_EMAIL;
    const failed = Buffer.from(
      JSON.stringify({
        type: 'email.failed',
        data: { emailId: 'em_failed_quiet', to: 'member@example.com', reason: 'hard_fail' },
      }),
    );
    const signed = signWebhook(failed.toString('utf8'));
    const quiet = await handleNotixWebhook(failed, signed.signature, signed.timestamp);
    expect(quiet.status).toBe(200);
    sends = sentBodies();
    expect(sends).toHaveLength(1);
  });
});

describe('community acceptance emails', () => {
  it('renders accepted and approved-pending-payment copy with the branded layout', () => {
    const accepted = communityAcceptedEmail({
      name: 'Ada Lovelace',
      communityName: 'Design <Circle>',
      mode: 'accepted',
      url: 'https://kith.test/community/comm-1',
      appUrl: 'https://kith.test',
    });
    expect(accepted.subject).toBe("You're approved to join Design <Circle>");
    expect(accepted.html).not.toContain('Design <Circle>');
    expect(accepted.html).toContain('Design &lt;Circle&gt;');
    expect(accepted.html).toContain('src="https://kith.test/logo.jpg"');
    expect(accepted.text).toContain('Open community: https://kith.test/community/comm-1');

    const pending = communityAcceptedEmail({
      name: 'Ada Lovelace',
      communityName: 'Design Circle',
      mode: 'approved_pending_payment',
      feeLabel: '₦2,500/month',
      url: 'https://kith.test/community/comm-1',
      appUrl: 'https://kith.test',
    });
    expect(pending.subject).toBe("You're approved to join Design Circle");
    expect(pending.html).toContain('₦2,500/month');
    expect(pending.text).toContain('Complete payment: https://kith.test/community/comm-1');
  });

  it('sends acceptance email to approved free members once, and rejects non-moderators', async () => {
    seedUser('applicant-1', { display_name: 'Ada Lovelace' });
    seedUser('owner-1', { display_name: 'Owner' });
    seedUser('outsider-1', { display_name: 'Outsider' });
    mocks.docs.set('communities/comm-1', {
      name: 'Design Circle',
      creatorId: 'owner-1',
    });
    mocks.docs.set('communities/comm-1/joinRequests/applicant-1', {
      userId: 'applicant-1',
      status: 'approved',
      createdAt: { toMillis: () => 1767000000000 },
    });
    mocks.docs.set('communities/comm-1/members/applicant-1', {
      userId: 'applicant-1',
      role: 'member',
      status: 'active',
    });

    mocks.caller.uid = 'outsider-1';
    const forbidden = await handleEmailCommunity(
      { communityId: 'comm-1', requestId: 'applicant-1' },
      'Bearer token',
    );
    expect(forbidden.status).toBe(403);
    expect(sentBodies()).toHaveLength(0);

    mocks.caller.uid = 'owner-1';
    const sent = await handleEmailCommunity(
      { communityId: 'comm-1', requestId: 'applicant-1', applicantId: 'applicant-1' },
      'Bearer token',
    );
    expect(sent).toMatchObject({
      status: 200,
      body: { ok: true, sent: true, skipped: null, mode: 'accepted' },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe(
      'community-accepted:comm-1:applicant-1:1767000000000:applicant-1:accepted',
    );
    expect(sends[0].body.to).toBe('applicant-1@example.com');
    expect(sends[0].body.subject).toBe("You're approved to join Design Circle");
    expect(sends[0].body.text).toContain(
      'Open community: https://kith.test/community/comm-1',
    );
    expect(sends[0].body.html).toContain('src="https://kith.test/logo.jpg"');

    const repeat = await handleEmailCommunity(
      { communityId: 'comm-1', requestId: 'applicant-1' },
      'Bearer token',
    );
    expect(repeat).toMatchObject({
      status: 200,
      body: { ok: true, sent: false, skipped: 'duplicate' },
    });
    expect(sentBodies()).toHaveLength(1);
  });

  it('sends approved-awaiting-payment copy for real-money communities and blocks pending requests', async () => {
    seedUser('applicant-2', { display_name: 'Tunde' });
    seedUser('admin-2', { display_name: 'Admin' });
    mocks.docs.set('communities/comm-2', {
      name: 'Founders',
      creatorId: 'owner-2',
      fee: { amount: 2500, currency: 'ngn', interval: 'month' },
    });
    mocks.docs.set('communities/comm-2/members/admin-2', {
      userId: 'admin-2',
      role: 'admin',
    });
    mocks.docs.set('communities/comm-2/joinRequests/applicant-2', {
      userId: 'applicant-2',
      status: 'approved',
      createdAt: { _seconds: 1767000100 },
    });

    mocks.caller.uid = 'admin-2';
    const result = await handleEmailCommunity(
      { communityId: 'comm-2', requestId: 'applicant-2' },
      'Bearer token',
    );
    expect(result).toMatchObject({
      status: 200,
      body: { ok: true, sent: true, mode: 'approved_pending_payment' },
    });
    const sends = sentBodies();
    expect(sends).toHaveLength(1);
    expect(sends[0].key).toBe(
      'community-accepted:comm-2:applicant-2:1767000100:applicant-2:approved_pending_payment',
    );
    expect(sends[0].body.subject).toBe("You're approved to join Founders");
    expect(sends[0].body.text).toContain('Joining fee: ₦2,500/month');
    expect(sends[0].body.text).toContain(
      'Complete payment: https://kith.test/community/comm-2',
    );

    mocks.docs.set('communities/comm-2/joinRequests/applicant-3', {
      userId: 'applicant-3',
      status: 'pending',
      createdAt: { _seconds: 1767000200 },
    });
    seedUser('applicant-3');
    const pending = await handleEmailCommunity(
      { communityId: 'comm-2', requestId: 'applicant-3' },
      'Bearer token',
    );
    expect(pending.status).toBe(409);
    expect(sentBodies()).toHaveLength(1);

    mocks.docs.set('communities/comm-3', {
      name: 'Free Circle',
      creatorId: 'owner-2',
    });
    mocks.docs.set('communities/comm-3/members/admin-2', {
      userId: 'admin-2',
      role: 'admin',
    });
    mocks.docs.set('communities/comm-3/joinRequests/applicant-4', {
      userId: 'applicant-4',
      status: 'approved',
      createdAt: { _seconds: 1767000300 },
    });
    seedUser('applicant-4');
    const inactive = await handleEmailCommunity(
      { communityId: 'comm-3', requestId: 'applicant-4' },
      'Bearer token',
    );
    expect(inactive.status).toBe(409);
  });

  it('sendCommunityAcceptedEmail respects missing recipients and Notix configuration', async () => {
    seedUser('applicant-5', { display_name: 'Maya' });
    const noMember = await sendCommunityAcceptedEmail({
      communityId: 'comm-1',
      communityName: 'Design Circle',
      applicantId: 'missing-user',
      mode: 'accepted',
      cycleKey: 'cycle-1',
    });
    expect(noMember).toEqual({ ok: false, skipped: 'no_recipient' });

    const sent = await sendCommunityAcceptedEmail({
      communityId: 'comm-1',
      communityName: 'Design Circle',
      applicantId: 'applicant-5',
      mode: 'accepted',
      cycleKey: 'cycle-1',
    });
    expect(sent.ok).toBe(true);
    expect(sentBodies()[0].key).toBe(
      'community-accepted:comm-1:applicant-5:cycle-1:accepted',
    );

    delete process.env.NOTIX_API_KEY;
    const off = await sendCommunityAcceptedEmail({
      communityId: 'comm-1',
      communityName: 'Design Circle',
      applicantId: 'applicant-5',
      mode: 'accepted',
      cycleKey: 'cycle-2',
    });
    expect(off).toEqual({ ok: false, skipped: 'not_configured' });
  });
});
