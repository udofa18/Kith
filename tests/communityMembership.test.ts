import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  supabaseAdmin: vi.fn(),
  uidFromAuthHeader: vi.fn(),
  firestoreAdmin: vi.fn(),
  initializeTransaction: vi.fn(),
  createPlan: vi.fn(),
  disableSubscription: vi.fn(),
}));

vi.mock('../api/_lib/supabaseAdmin.js', () => ({ supabaseAdmin: mocks.supabaseAdmin }));
vi.mock('../api/_lib/firebaseApp.js', () => ({
  uidFromAuthHeader: mocks.uidFromAuthHeader,
  firestoreAdmin: mocks.firestoreAdmin,
  firebaseApp: vi.fn(),
}));
vi.mock('../api/_lib/paystack.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../api/_lib/paystack.js')>();
  return {
    ...actual,
    initializeTransaction: mocks.initializeTransaction,
    createPlan: mocks.createPlan,
    disableSubscription: mocks.disableSubscription,
  };
});
vi.mock('../src/firebase', () => ({ db: {} }));

const BUYER = 'buyer-1';
const OWNER = 'owner-1';

function snapshot(value: any) {
  return { exists: value != null, data: () => value };
}

/** Minimal Firestore fake: only the community, member, ban and join-request documents are read during checkout. */
function firestoreFake(state: { community: any; member: any; joinRequest?: any; ban?: any; memberDeleted?: boolean }) {
  return {
    doc: (path: string) => ({
      path,
      get: async () => {
        if (/^communities\/[^/]+$/.test(path)) return snapshot(state.community);
        if (/^communities\/[^/]+\/members\/[^/]+$/.test(path)) return snapshot(state.member);
        if (/^communities\/[^/]+\/bans\/[^/]+$/.test(path)) return snapshot(state.ban ?? null);
        if (/^communities\/[^/]+\/joinRequests\/[^/]+$/.test(path)) return snapshot(state.joinRequest ?? null);
        return snapshot(null);
      },
      set: async (fields: any) => {
        state.member = { ...(state.member ?? {}), ...fields };
      },
    }),
    runTransaction: async (cb: any) =>
      cb({
        get: async (ref: any) => ref.get(),
        delete: () => {
          state.memberDeleted = true;
        },
        update: () => undefined,
        set: () => undefined,
      }),
  };
}

/** PostgREST-shaped fake that records writes so tests can assert on the order and subscription rows. */
function fakeDb(state: any) {
  return {
    from(table: string) {
      const query: any = { table, filters: {}, nullFilters: {}, inFilters: {}, __update: null };
      query.select = () => query;
      query.eq = (column: string, value: unknown) => {
        query.filters[column] = value;
        return query;
      };
      query.is = (column: string, value: unknown) => {
        query.nullFilters[column] = value;
        return query;
      };
      query.in = (column: string, values: unknown[]) => {
        query.inFilters[column] = values;
        return query;
      };
      query.order = () => query;
      query.limit = () => query;

      const matches = (row: any) => {
        for (const [column, value] of Object.entries(query.filters)) {
          if (row[column] !== value) return false;
        }
        for (const [column, values] of Object.entries(query.inFilters as Record<string, unknown[]>)) {
          if (!values.includes(row[column])) return false;
        }
        for (const [column, value] of Object.entries(query.nullFilters)) {
          if (value === null ? row[column] != null : row[column] !== value) return false;
        }
        return true;
      };

      query.maybeSingle = async () => {
        if (table === 'users') {
          if (Array.isArray(state.usersList)) return { data: state.usersList.find(matches) ?? null, error: null };
          return { data: { email: 'buyer@example.com', display_name: 'Buyer' }, error: null };
        }
        if (table === 'community_subscription_plans') return { data: state.plan, error: state.planError ?? null };
        if (table === 'community_subscriptions') {
          if (Array.isArray(state.subscriptionRows)) {
            return { data: state.subscriptionRows.find(matches) ?? null, error: null };
          }
          return { data: state.subscription, error: null };
        }
        return { data: null, error: null };
      };
      query.single = async () => {
        if (table === 'orders') return { data: state.order, error: null };
        return { data: null, error: null };
      };
      query.insert = async (row: any) => {
        state.inserts.push({ table, row });
        if (table === 'orders') state.order = row;
        if (table === 'community_subscription_plans') state.plan = { provider_plan_code: row.provider_plan_code };
        return { error: null };
      };
      query.upsert = async (row: any) => {
        state.upserts.push({ table, row });
        if (table === 'community_subscriptions') state.subscription = row;
        return { error: null };
      };
      query.update = (row: any) => {
        query.__update = row;
        return query;
      };
      query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
        if (query.__update) {
          if (table === 'community_subscriptions' && Array.isArray(state.subscriptionRows)) {
            const targets = state.subscriptionRows.filter(matches);
            const code = query.__update.provider_subscription_id;
            const clash =
              code != null &&
              state.subscriptionRows.some(
                (row: any) =>
                  row.provider_subscription_id === code && !targets.some((target: any) => target.id === row.id),
              );
            if (clash) {
              return Promise.resolve({
                error: {
                  code: '23505',
                  details: `Key (provider_subscription_id)=(${code}) already exists.`,
                  message:
                    'duplicate key value violates unique constraint "community_subscriptions_provider_subscription_id_key"',
                },
              }).then(resolve, reject);
            }
            state.updates.push({ table, row: query.__update });
            for (const row of targets) Object.assign(row, query.__update);
            return Promise.resolve({ error: null }).then(resolve, reject);
          }
          state.updates.push({ table, row: query.__update });
          return Promise.resolve({ error: null }).then(resolve, reject);
        }
        if (table === 'users' && Array.isArray(state.usersList)) {
          return Promise.resolve({ data: state.usersList.filter(matches), error: null }).then(resolve, reject);
        }
        if (table === 'community_subscription_plans') {
          return Promise.resolve({ data: state.plan ? [state.plan] : [], error: null }).then(resolve, reject);
        }
        if (table === 'community_subscriptions' && Array.isArray(state.subscriptionRows)) {
          return Promise.resolve({ data: state.subscriptionRows.filter(matches), error: null }).then(resolve, reject);
        }
        return Promise.resolve({ error: null }).then(resolve, reject);
      };
      return query;
    },
  };
}

describe('community membership payments', () => {
  let state: any;

  beforeEach(() => {
    vi.stubEnv('PAYMENT_PROVIDER', 'paystack');
    vi.stubEnv('PAYSTACK_SECRET_KEY', 'sk_test_paystack');
    vi.stubEnv('PAYSTACK_CURRENCIES', 'NGN,USD');

    state = {
      inserts: [] as Array<{ table: string; row: any }>,
      updates: [] as Array<{ table: string; row: any }>,
      upserts: [] as Array<{ table: string; row: any }>,
      order: null,
      plan: null,
      planError: null,
      subscription: null,
      joinRequest: null,
      ban: null,
      community: {
        id: 'community-1',
        name: 'Design Guild',
        creatorId: OWNER,
        fee: { amount: 10, currency: 'ngn', interval: 'once' },
      },
      member: null,
    };

    mocks.supabaseAdmin.mockReturnValue(fakeDb(state));
    mocks.uidFromAuthHeader.mockResolvedValue(BUYER);
    mocks.firestoreAdmin.mockReturnValue(firestoreFake(state));
    mocks.initializeTransaction.mockImplementation(async (input: any) => ({
      authorization_url: 'https://checkout.paystack.com/membership',
      access_code: 'abc',
      reference: input.reference,
    }));
    mocks.createPlan.mockImplementation(async (input: any) => ({
      plan_code: 'PLN_monthly123',
      name: input.name,
      amount: input.amountMinor,
      interval: 'monthly',
      currency: input.currency,
    }));
    mocks.disableSubscription.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('parseCommunityFee', () => {
    it('parses naira, recurring and legacy XP fees', async () => {
      const { __testing } = await import('../api/_lib/payments.js');

      expect(__testing.parseCommunityFee({ fee: { amount: 5000, currency: 'ngn', interval: 'once' } })).toEqual({
        amount: 5000,
        currency: 'ngn',
        interval: 'once',
      });
      expect(__testing.parseCommunityFee({ fee: { amount: 7500, currency: 'ngn', interval: 'month' } })).toEqual({
        amount: 7500,
        currency: 'ngn',
        interval: 'month',
      });
      // Old USD fees no longer charge dollars; they keep the card path as naira.
      expect(__testing.parseCommunityFee({ fee: { amount: 5000, currency: 'usd', interval: 'month' } })).toEqual({
        amount: 5000,
        currency: 'ngn',
        interval: 'month',
      });
      // XP can never recur, even if a client writes the field.
      expect(__testing.parseCommunityFee({ fee: { amount: 50, currency: 'xp', interval: 'month' } })).toEqual({
        amount: 50,
        currency: 'xp',
        interval: 'once',
      });
      expect(__testing.parseCommunityFee({ isPaid: true, price: 25 })).toEqual({
        amount: 25,
        currency: 'xp',
        interval: 'once',
      });
      expect(__testing.parseCommunityFee({ isPaid: false, price: 25 })).toBeNull();
      expect(__testing.parseCommunityFee({ fee: { amount: 0 } })).toBeNull();
    });
  });

  it('creates a one-time NGN order without a Paystack plan', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'paystack',
      currency: 'NGN',
      amountMinor: 1000,
      authorizationUrl: 'https://checkout.paystack.com/membership',
    });
    expect(mocks.createPlan).not.toHaveBeenCalled();
    expect(state.upserts.filter((u: any) => u.table === 'community_subscriptions')).toHaveLength(0);

    const order = state.inserts.find((i: any) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      buyer_id: BUYER,
      kind: 'community_membership',
      target_id: 'community-1',
      seller_id: OWNER,
      currency: 'NGN',
      total_cents: 1000,
      status: 'pending',
      funds_held: true,
      metadata: expect.objectContaining({ communityId: 'community-1', memberId: BUYER, interval: 'once' }),
    });
    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 1000, currency: 'NGN', plan: undefined }),
    );
  });

  it('creates a Paystack plan and a pending subscription before monthly checkout', async () => {
    state.community.fee = { amount: 15, currency: 'ngn', interval: 'month' };

    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(mocks.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 1500, currency: 'NGN', interval: 'monthly' }),
    );
    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 1500, currency: 'NGN', plan: 'PLN_monthly123' }),
    );

    const order = state.inserts.find((i: any) => i.table === 'orders')?.row;
    expect(order.metadata).toMatchObject({ interval: 'month', paystackPlanCode: 'PLN_monthly123' });

    const pending = state.upserts.find((u: any) => u.table === 'community_subscriptions')?.row;
    expect(pending).toMatchObject({
      community_id: 'community-1',
      member_id: BUYER,
      seller_id: OWNER,
      provider_plan_code: 'PLN_monthly123',
      provider_subscription_id: null,
      amount_cents: 1500,
      currency: 'NGN',
      interval: 'month',
      status: 'pending',
      last_order_id: order.id,
    });
  });

  it('explains a missing payments migration instead of a generic failure', async () => {
    state.community.fee = { amount: 15, currency: 'ngn', interval: 'month' };
    state.planError = {
      code: 'PGRST205',
      message: "Could not find the table 'public.community_subscription_plans' in the schema cache",
    };

    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(503);
    expect(String(result.body.error)).toMatch(/20261110000001_community_memberships\.sql/);
    expect(mocks.createPlan).not.toHaveBeenCalled();
    expect(state.inserts.filter((i: any) => i.table === 'orders')).toHaveLength(0);
  });

  it('rejects card checkout for XP fees, owners and active members', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');

    state.community.fee = { amount: 50, currency: 'xp', interval: 'once' };
    const xp = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');
    expect(xp.status).toBe(400);
    expect(String(xp.body.error)).toMatch(/XP/);

    state.community.fee = { amount: 10, currency: 'ngn', interval: 'once' };
    mocks.uidFromAuthHeader.mockResolvedValue(OWNER);
    const owner = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');
    expect(owner.status).toBe(400);
    expect(String(owner.body.error)).toMatch(/own community/);

    mocks.uidFromAuthHeader.mockResolvedValue(BUYER);
    state.member = { userId: BUYER, subscriptionStatus: 'active' };
    const member = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');
    expect(member.status).toBe(409);

    expect(state.inserts.filter((i: any) => i.table === 'orders')).toHaveLength(0);
    expect(mocks.initializeTransaction).not.toHaveBeenCalled();
  });

  it('lets a lapsed monthly member check out again', async () => {
    state.community.fee = { amount: 10, currency: 'ngn', interval: 'month' };
    state.member = {
      userId: BUYER,
      subscriptionStatus: 'active',
      membershipExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    };

    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(state.inserts.find((i: any) => i.table === 'orders')).toBeTruthy();
  });

  it('requires an approved join request for approval-gated communities', async () => {
    state.community.isPrivate = true;
    const { createCheckout } = await import('../api/_lib/payments.js');

    const withoutRequest = await createCheckout(
      { kind: 'community_membership', targetId: 'community-1' },
      'Bearer token',
    );
    expect(withoutRequest.status).toBe(403);
    expect(String(withoutRequest.body.error)).toMatch(/approved/);

    state.joinRequest = { status: 'pending' };
    const pending = await createCheckout(
      { kind: 'community_membership', targetId: 'community-1' },
      'Bearer token',
    );
    expect(pending.status).toBe(403);

    state.joinRequest = { status: 'approved' };
    const approved = await createCheckout(
      { kind: 'community_membership', targetId: 'community-1' },
      'Bearer token',
    );
    expect(approved.status).toBe(200);
    expect(mocks.initializeTransaction).toHaveBeenCalledTimes(1);
  });

  it('blocks a banned member from paying their way in', async () => {
    state.ban = { expiresAt: { toMillis: () => Date.now() + 86_400_000 } };
    const { createCheckout } = await import('../api/_lib/payments.js');

    const banned = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');
    expect(banned.status).toBe(403);

    // An expired ban no longer blocks checkout.
    state.ban = { expiresAt: { toMillis: () => Date.now() - 1000 } };
    const lapsed = await createCheckout({ kind: 'community_membership', targetId: 'community-1' }, 'Bearer token');
    expect(lapsed.status).toBe(200);
  });

  it('disables the Paystack subscription when a monthly member cancels', async () => {
    // Keep the paid period in the future: this assertion used to hardcode a date and started
    // failing once that date arrived.
    const periodEnd = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const graceUntil = new Date(new Date(periodEnd).getTime() + 3 * 86_400_000).toISOString();
    state.member = { userId: BUYER, role: 'member', paymentInterval: 'month' };
    state.subscription = {
      id: 'subscription-row-1',
      community_id: 'community-1',
      member_id: BUYER,
      provider_subscription_id: 'SUB_abc123',
      provider_email_token: 'email-token',
      status: 'active',
      current_period_end: periodEnd,
    };

    const { cancelCommunityMembership } = await import('../api/_lib/payments.js');
    const result = await cancelCommunityMembership({ communityId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      cancelled: true,
      mode: 'period_end',
      accessUntil: periodEnd,
      graceUntil,
    });
    expect(mocks.disableSubscription).toHaveBeenCalledWith({ code: 'SUB_abc123', token: 'email-token' });
    expect(state.updates).toContainEqual({
      table: 'community_subscriptions',
      row: expect.objectContaining({ status: 'non-renewing' }),
    });
    // Cancelling the renewal keeps the paid period, so the member document stays.
    expect(state.memberDeleted).toBeUndefined();
    expect(state.member.subscriptionStatus).toBe('non-renewing');
  });

  it('removes access immediately when the member chooses to leave now', async () => {
    state.member = { userId: BUYER, role: 'member', paymentInterval: 'month' };
    state.subscription = {
      id: 'subscription-row-1',
      community_id: 'community-1',
      member_id: BUYER,
      provider_subscription_id: 'SUB_abc123',
      provider_email_token: 'email-token',
      status: 'active',
      current_period_end: '2026-12-01T00:00:00.000Z',
    };

    const { cancelCommunityMembership } = await import('../api/_lib/payments.js');
    const result = await cancelCommunityMembership(
      { communityId: 'community-1', mode: 'now' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      cancelled: true,
      mode: 'now',
      accessUntil: null,
      graceUntil: '2026-12-04T00:00:00.000Z',
    });
    expect(state.updates).toContainEqual({
      table: 'community_subscriptions',
      row: expect.objectContaining({ status: 'cancelled' }),
    });
    expect(state.memberDeleted).toBe(true);
  });

  it('does not pretend to cancel when the subscription cannot be stopped', async () => {
    state.subscription = {
      id: 'subscription-row-1',
      provider_subscription_id: 'SUB_abc123',
      provider_email_token: null,
      status: 'active',
    };

    const { cancelCommunityMembership } = await import('../api/_lib/payments.js');
    const result = await cancelCommunityMembership({ communityId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(502);
    expect(mocks.disableSubscription).not.toHaveBeenCalled();
    expect(state.updates).not.toContainEqual({
      table: 'community_subscriptions',
      row: expect.objectContaining({ status: 'cancelled' }),
    });
  });

  it('returns cancelled=false when there is no subscription', async () => {
    state.subscription = null;

    const { cancelCommunityMembership } = await import('../api/_lib/payments.js');
    const result = await cancelCommunityMembership({ communityId: 'community-1' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ cancelled: false, mode: 'period_end' });
    expect(mocks.disableSubscription).not.toHaveBeenCalled();
  });

  describe('Paystack subscription.create linking', () => {
    function communityRow(overrides: Record<string, any> = {}) {
      return {
        id: 'sub-row',
        community_id: 'community-1',
        member_id: BUYER,
        seller_id: OWNER,
        provider_plan_code: 'PLN_monthly123',
        provider_subscription_id: null,
        provider_customer_code: null,
        provider_email_token: null,
        currency: 'NGN',
        amount_cents: 1500,
        interval: 'month',
        status: 'pending',
        current_period_end: null,
        ...overrides,
      };
    }

    function subscriptionCreated(overrides: Record<string, any> = {}) {
      const body = Buffer.from(
        JSON.stringify({
          event: 'subscription.create',
          data: {
            subscription_code: 'SUB_new',
            email_token: 'email-token',
            next_payment_date: new Date(Date.now() + 30 * 86_400_000).toISOString(),
            plan: { plan_code: 'PLN_monthly123' },
            customer: { email: 'buyer@example.com', customer_code: 'CUS_1' },
            ...overrides,
          },
        }),
      );
      return { body, signature: crypto.createHmac('sha512', 'sk_test_paystack').update(body).digest('hex') };
    }

    beforeEach(() => {
      state.plan = { provider_plan_code: 'PLN_monthly123' };
      state.usersList = [
        { id: BUYER, email: 'buyer@example.com', display_name: 'Buyer' },
        { id: 'buyer-2', email: 'other@example.com', display_name: 'Other' },
      ];
    });

    it('keeps an already-linked code on its own row instead of re-linking a pending row', async () => {
      state.subscriptionRows = [
        communityRow({ id: 'sub-active', provider_subscription_id: 'SUB_new', status: 'active' }),
        communityRow({ id: 'sub-pending', member_id: 'buyer-2' }),
      ];

      const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
      const { body, signature } = subscriptionCreated();
      const result = await handlePaystackWebhook(body, signature);

      expect(result.status).toBe(200);
      expect(state.subscriptionRows.find((row: any) => row.id === 'sub-pending')).toMatchObject({
        provider_subscription_id: null,
        status: 'pending',
      });
      expect(state.subscriptionRows.find((row: any) => row.id === 'sub-active')).toMatchObject({
        provider_subscription_id: 'SUB_new',
        status: 'active',
      });
    });

    it('links the pending community row whose member email matches the customer', async () => {
      state.subscriptionRows = [
        communityRow({ id: 'sub-other', member_id: 'buyer-2' }),
        communityRow({ id: 'sub-buyer', member_id: BUYER }),
      ];

      const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
      const { body, signature } = subscriptionCreated();
      const result = await handlePaystackWebhook(body, signature);

      expect(result.status).toBe(200);
      expect(state.subscriptionRows.find((row: any) => row.id === 'sub-buyer')).toMatchObject({
        provider_subscription_id: 'SUB_new',
        status: 'active',
      });
      expect(state.subscriptionRows.find((row: any) => row.id === 'sub-other')).toMatchObject({
        provider_subscription_id: null,
        status: 'pending',
      });
    });
  });
});

describe('community fee helpers', () => {
  it('formats and validates real-money and XP fees', async () => {
    const { feeOf, formatFee, validateFee, feeIsRealMoney, feeIsRecurring } = await import(
      '../src/lib/communityPricing'
    );

    expect(formatFee({ amount: 1000, currency: 'ngn', interval: 'once' })).toBe('₦1,000');
    expect(formatFee({ amount: 1250, currency: 'ngn', interval: 'month' })).toBe('₦1,250/month');
    expect(formatFee({ amount: 250, currency: 'xp', interval: 'once' })).toBe('250 XP');

    expect(validateFee({ amount: 1000, currency: 'ngn', interval: 'month' })).toBeNull();
    expect(validateFee({ amount: 10, currency: 'xp', interval: 'month' })).toMatch(/once/);
    expect(validateFee({ amount: 50, currency: 'ngn', interval: 'once' })).toMatch(/at least/);
    expect(validateFee({ amount: 1250.5, currency: 'ngn', interval: 'once' })).toMatch(/whole number/);
    expect(validateFee({ amount: 10.5, currency: 'xp', interval: 'once' })).toMatch(/whole number/);

    const fee = feeOf({ fee: { amount: 9000, currency: 'ngn', interval: 'month' } });
    expect(fee).not.toBeNull();
    expect(feeIsRealMoney(fee)).toBe(true);
    expect(feeIsRecurring(fee)).toBe(true);
    // Legacy USD fees are read as naira instead of falling back to the XP path.
    expect(feeOf({ fee: { amount: 9000, currency: 'usd', interval: 'month' } })).toEqual({
      amount: 9000,
      currency: 'ngn',
      interval: 'month',
    });
    expect(feeOf({ isPaid: true, price: 25 })).toEqual({ amount: 25, currency: 'xp', interval: 'once' });
  });
});
