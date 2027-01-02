import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  supabaseAdmin: vi.fn(),
  uidFromAuthHeader: vi.fn(),
  firestoreAdmin: vi.fn(),
  initializeTransaction: vi.fn(),
  createPlan: vi.fn(),
  disableSubscription: vi.fn(),
  verifyTransaction: vi.fn(),
  fetchSubscription: vi.fn(),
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
    verifyTransaction: mocks.verifyTransaction,
    fetchSubscription: mocks.fetchSubscription,
  };
});
vi.mock('../src/firebase', () => ({ db: {} }));

const BUYER = 'buyer-1';
const DAY = 86_400_000;

function snapshot(value: any) {
  return { exists: value != null, data: () => value };
}

function firestoreFake(state: any) {
  const refFor = (path: string) => ({
    path,
    get: async () => snapshot(path.startsWith('users/') ? state.user : null),
    set: async (fields: any, options?: { merge?: boolean }) => {
      state.sets.push({ path, fields });
      if (path.startsWith('users/')) {
        state.user = options?.merge ? { ...(state.user ?? {}), ...fields } : fields;
      }
    },
  });

  return {
    doc: refFor,
    runTransaction: async (callback: any) =>
      callback({
        get: async (ref: any) => ref.get(),
        set: async (ref: any, fields: any, options?: { merge?: boolean }) => ref.set(fields, options),
        update: () => undefined,
        delete: () => undefined,
      }),
  };
}

/** Minimal PostgREST fake for Premium checkout, webhook fulfilment and reconciliation. */
function fakeDb(state: any) {
  return {
    from(table: string) {
      const query: any = {
        table,
        filters: {},
        nullFilters: {},
        inFilters: {},
        __update: null,
        contains: false,
      };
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
      query.contains = () => {
        query.contains = true;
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
          if (Array.isArray(state.usersList)) {
            return { data: state.usersList.find(matches) ?? null, error: null };
          }
          return { data: { email: 'buyer@example.com', display_name: 'Buyer' }, error: null };
        }
        if (table === 'platform_subscription_plans') return { data: state.planCache, error: null };
        if (table === 'platform_subscriptions') {
          if (Array.isArray(state.platformRows)) {
            return { data: state.platformRows.find(matches) ?? null, error: null };
          }
          if (query.filters.provider_subscription_id) {
            const code = state.platformSub?.provider_subscription_id;
            return {
              data: code === query.filters.provider_subscription_id ? state.platformSub : null,
              error: null,
            };
          }
          return { data: state.platformSub, error: null };
        }
        if (table === 'orders') return { data: query.contains ? null : null, error: null };
        return { data: null, error: null };
      };

      query.single = async () => {
        if (table === 'orders') return { data: state.order, error: null };
        return { data: null, error: null };
      };

      query.insert = async (row: any) => {
        state.inserts.push({ table, row });
        if (table === 'orders') state.order = row;
        if (table === 'platform_subscription_plans') {
          state.planCache = {
            plan_id: row.plan_id,
            provider_plan_code: row.provider_plan_code,
            currency: row.currency,
            amount_cents: row.amount_cents,
          };
        }
        return { error: null };
      };

      query.upsert = async (row: any, options?: any) => {
        state.upserts.push({ table, row, options });
        if (table === 'platform_subscriptions') state.platformSub = row;
        return { error: null };
      };

      query.update = (row: any) => {
        query.__update = row;
        return query;
      };

      query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
        if (query.__update) {
          if (table === 'platform_subscriptions' && Array.isArray(state.platformRows)) {
            const targets = state.platformRows.filter(matches);
            const code = query.__update.provider_subscription_id;
            const clash =
              code != null &&
              state.platformRows.some(
                (row: any) =>
                  row.provider_subscription_id === code && !targets.some((target: any) => target.id === row.id),
              );
            if (clash) {
              return Promise.resolve({
                error: {
                  code: '23505',
                  details: `Key (provider_subscription_id)=(${code}) already exists.`,
                  message:
                    'duplicate key value violates unique constraint "platform_subscriptions_provider_subscription_id_key"',
                },
              }).then(resolve, reject);
            }
            state.updates.push({ table, row: query.__update });
            for (const row of targets) Object.assign(row, query.__update);
            return Promise.resolve({ error: null }).then(resolve, reject);
          }
          state.updates.push({ table, row: query.__update });
          if (table === 'platform_subscriptions' && state.platformSub) {
            Object.assign(state.platformSub, query.__update);
          }
          return Promise.resolve({ error: null }).then(resolve, reject);
        }
        if (table === 'platform_subscriptions') {
          if (Array.isArray(state.platformRows)) {
            return Promise.resolve({ data: state.platformRows.filter(matches), error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: state.platformSubs, error: null }).then(resolve, reject);
        }
        if (table === 'users' && Array.isArray(state.usersList)) {
          return Promise.resolve({ data: state.usersList.filter(matches), error: null }).then(resolve, reject);
        }
        if (table === 'payment_events' && Array.isArray(state.paymentEvents)) {
          return Promise.resolve({ data: state.paymentEvents.filter(matches), error: null }).then(resolve, reject);
        }
        if (table === 'platform_subscription_plans' && state.planCache) {
          return Promise.resolve({ data: [state.planCache], error: null }).then(resolve, reject);
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      };

      return query;
    },
  };
}

function legacySignature(body: Buffer, secret: string): string {
  return crypto.createHmac('sha512', secret).update(body).digest('hex');
}

describe('Kith Premium payments', () => {
  let state: any;

  beforeEach(() => {
    vi.stubEnv('PAYMENT_PROVIDER', 'paystack');
    vi.stubEnv('PAYSTACK_SECRET_KEY', 'sk_test_paystack');
    vi.stubEnv('PAYSTACK_CURRENCIES', 'NGN,USD');

    state = {
      inserts: [] as Array<{ table: string; row: any }>,
      updates: [] as Array<{ table: string; row: any }>,
      upserts: [] as Array<{ table: string; row: any }>,
      sets: [] as Array<{ path: string; fields: any }>,
      platformSub: null,
      platformSubs: [],
      planCache: null,
      order: null,
      user: { isPremium: false },
    };

    mocks.supabaseAdmin.mockReturnValue(fakeDb(state));
    mocks.uidFromAuthHeader.mockResolvedValue(BUYER);
    mocks.firestoreAdmin.mockReturnValue(firestoreFake(state));
    mocks.initializeTransaction.mockImplementation(async (input: any) => ({
      authorization_url: 'https://checkout.paystack.com/premium',
      access_code: 'premium-code',
      reference: input.reference,
    }));
    mocks.createPlan.mockImplementation(async (input: any) => ({
      plan_code: 'PLN_premium123',
      name: input.name,
      amount: input.amountMinor,
      interval: input.interval,
      currency: input.currency,
    }));
    mocks.disableSubscription.mockReset();
    mocks.verifyTransaction.mockReset();
    mocks.fetchSubscription.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('fixed plans', () => {
    it('resolves loose tier names to the exact server prices', async () => {
      const { __testing } = await import('../api/_lib/payments.js');

      expect(__testing.resolvePremiumPlanId('yearly')).toBe('yearly_ngn');
      expect(__testing.resolvePremiumPlanId('annual')).toBe('yearly_ngn');
      expect(__testing.resolvePremiumPlanId('monthly_usd')).toBe('monthly_usd');
      expect(__testing.resolvePremiumPlanId('annual-usd')).toBe('yearly_usd');
      expect(__testing.resolvePremiumPlanId('nonsense')).toBe('monthly_ngn');
      expect(__testing.resolvePremiumPlanId(undefined)).toBe('monthly_ngn');

      expect(__testing.premiumPlanOptions()).toEqual([
        { id: 'monthly_ngn', label: 'Kith Premium · Monthly', currency: 'NGN', amountMinor: 250_000, interval: 'month' },
        { id: 'yearly_ngn', label: 'Kith Premium · Yearly', currency: 'NGN', amountMinor: 2_500_000, interval: 'year' },
        { id: 'monthly_usd', label: 'Kith Premium · Monthly', currency: 'USD', amountMinor: 400, interval: 'month' },
        { id: 'yearly_usd', label: 'Kith Premium · Yearly', currency: 'USD', amountMinor: 3_600, interval: 'year' },
      ]);
    });
  });

  it('starts a yearly Premium checkout with server pricing and a reusable Paystack plan', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'platform_subscription', targetId: 'kith-premium', tierId: 'yearly' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'paystack',
      currency: 'NGN',
      amountMinor: 2_500_000,
      authorizationUrl: 'https://checkout.paystack.com/premium',
    });
    expect(mocks.createPlan).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 2_500_000, currency: 'NGN', interval: 'annually' }),
    );
    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 2_500_000, currency: 'NGN', plan: 'PLN_premium123' }),
    );

    const order = state.inserts.find((entry: any) => entry.table === 'orders')?.row;
    expect(order).toMatchObject({
      buyer_id: BUYER,
      kind: 'platform_subscription',
      target_id: 'kith-premium',
      seller_id: null,
      currency: 'NGN',
      total_cents: 2_500_000,
      status: 'pending',
    });
    expect(order.metadata).toMatchObject({
      planId: 'yearly_ngn',
      interval: 'year',
      paystackPlanCode: 'PLN_premium123',
    });

    const pending = state.upserts.find((entry: any) => entry.table === 'platform_subscriptions')?.row;
    expect(pending).toMatchObject({
      buyer_id: BUYER,
      plan_id: 'yearly_ngn',
      provider_plan_code: 'PLN_premium123',
      provider_subscription_id: null,
      currency: 'NGN',
      amount_cents: 2_500_000,
      interval: 'year',
      status: 'pending',
      last_order_id: order.id,
    });
  });

  it('grants Premium only from a paid invoice and stays idempotent on retries', async () => {
    const periodEnd = new Date(Date.now() + 30 * DAY).toISOString();
    state.platformSub = {
      id: 'platform-sub-1',
      buyer_id: BUYER,
      plan_id: 'monthly_ngn',
      provider_subscription_id: 'SUB_premium',
      provider_email_token: 'email-token',
      currency: 'NGN',
      amount_cents: 250_000,
      interval: 'month',
      status: 'active',
      current_period_end: periodEnd,
      last_order_id: null,
      last_invoice_code: null,
    };
    mocks.verifyTransaction.mockResolvedValue({
      status: 'success',
      amount: 250_000,
      currency: 'NGN',
      customer: { email: 'buyer@example.com' },
    });

    const event = {
      event: 'invoice.paid',
      data: {
        id: 9911,
        invoice_code: 'INV_premium_1',
        paid: true,
        status: 'success',
        transaction: { reference: 'PSK_premium_ref_1' },
        subscription: { subscription_code: 'SUB_premium' },
        period_end: periodEnd,
      },
    };
    const body = Buffer.from(JSON.stringify(event));
    const signature = legacySignature(body, 'sk_test_paystack');

    const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
    const result = await handlePaystackWebhook(body, signature);

    expect(result.status).toBe(200);
    expect(mocks.verifyTransaction).toHaveBeenCalledWith('PSK_premium_ref_1');

    const order = state.inserts.find(
      (entry: any) => entry.table === 'orders' && entry.row.kind === 'platform_subscription',
    )?.row;
    expect(order).toMatchObject({
      buyer_id: BUYER,
      kind: 'platform_subscription',
      target_id: 'kith-premium',
      seller_id: null,
      total_cents: 250_000,
      currency: 'NGN',
      status: 'paid',
      provider_transaction_id: 'PSK_premium_ref_1',
    });
    expect(order.metadata).toMatchObject({ invoiceCode: 'INV_premium_1', planId: 'monthly_ngn' });

    expect(state.user).toMatchObject({
      isPremium: true,
      premiumUntil: periodEnd,
      premiumPlan: 'monthly_ngn',
      premiumInterval: 'month',
      premiumStatus: 'active',
      premiumLastOrderId: order.id,
    });
    expect(state.updates).toContainEqual({
      table: 'platform_subscriptions',
      row: expect.objectContaining({ status: 'active', last_invoice_code: 'INV_premium_1', last_order_id: order.id }),
    });
    expect(state.updates).toContainEqual({
      table: 'users',
      row: expect.objectContaining({ is_premium: true, premium_until_ms: Date.parse(periodEnd) }),
    });

    // A retried invoice reuses the same paid order and never extends or re-writes entitlement.
    const setsAfterFirst = state.sets.length;
    const retry = await handlePaystackWebhook(body, signature);
    expect(retry.status).toBe(200);
    expect(state.sets).toHaveLength(setsAfterFirst);
  });

  it('cancels renewal at period end while keeping Premium through the paid period', async () => {
    const periodEnd = new Date(Date.now() + 7 * DAY).toISOString();
    state.platformSub = {
      id: 'platform-sub-1',
      buyer_id: BUYER,
      provider_subscription_id: 'SUB_premium',
      provider_email_token: 'email-token',
      status: 'active',
      current_period_end: periodEnd,
    };

    const { cancelPlatformSubscription } = await import('../api/_lib/payments.js');
    const result = await cancelPlatformSubscription({ mode: 'period_end' }, 'Bearer token');

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ cancelled: true, mode: 'period_end', accessUntil: periodEnd });
    expect(mocks.disableSubscription).toHaveBeenCalledWith({ code: 'SUB_premium', token: 'email-token' });
    expect(state.updates).toContainEqual({
      table: 'platform_subscriptions',
      row: expect.objectContaining({ status: 'non-renewing' }),
    });
    expect(state.user).toMatchObject({
      isPremium: true,
      premiumUntil: periodEnd,
      premiumStatus: 'non-renewing',
    });
  });

  it('does not restore Premium for a subscription cancelled immediately', async () => {
    const periodEnd = new Date(Date.now() + 10 * DAY).toISOString();
    state.platformSubs = [
      {
        id: 'platform-sub-1',
        buyer_id: BUYER,
        plan_id: 'monthly_ngn',
        provider_subscription_id: null,
        currency: 'NGN',
        amount_cents: 250_000,
        interval: 'month',
        status: 'cancelled',
        current_period_end: periodEnd,
        last_order_id: 'order-1',
      },
    ];

    const { reconcilePlatformSubscriptions } = await import('../api/_lib/payments.js');
    const result = await reconcilePlatformSubscriptions();

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ended: 1, active: 0, inGrace: 0 });
    expect(state.user.isPremium).toBe(false);
    expect(state.updates).toContainEqual({
      table: 'platform_subscriptions',
      row: expect.objectContaining({ status: 'completed' }),
    });
  });

  it('revokes Premium after grace when reconciliation finds an unpaid period', async () => {
    const periodEnd = new Date(Date.now() - 10 * DAY).toISOString();
    state.platformSubs = [
      {
        id: 'platform-sub-1',
        buyer_id: BUYER,
        plan_id: 'monthly_ngn',
        provider_subscription_id: null,
        currency: 'NGN',
        amount_cents: 250_000,
        interval: 'month',
        status: 'active',
        current_period_end: periodEnd,
        last_order_id: 'order-1',
      },
    ];

    const { reconcilePlatformSubscriptions } = await import('../api/_lib/payments.js');
    const result = await reconcilePlatformSubscriptions();

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ended: 1, active: 0, inGrace: 0 });
    expect(state.user).toMatchObject({ isPremium: false, premiumStatus: 'ended', premiumUntil: periodEnd });
    expect(state.updates).toContainEqual({
      table: 'platform_subscriptions',
      row: expect.objectContaining({ status: 'completed' }),
    });
    expect(state.updates).toContainEqual({
      table: 'users',
      row: expect.objectContaining({ is_premium: false, premium_until_ms: Date.parse(periodEnd) }),
    });
  });

  describe('Paystack subscription.create linking', () => {
    function subscriptionCreatedEvent(overrides: Record<string, any> = {}) {
      const event = {
        event: 'subscription.create',
        data: {
          subscription_code: 'SUB_premium',
          email_token: 'email-token',
          next_payment_date: new Date(Date.now() + 30 * DAY).toISOString(),
          plan: { plan_code: 'PLN_premium123' },
          customer: { email: 'buyer@example.com', customer_code: 'CUS_1' },
          ...overrides,
        },
      };
      const body = Buffer.from(JSON.stringify(event));
      return { body, signature: legacySignature(body, 'sk_test_paystack') };
    }

    function platformRow(overrides: Record<string, any> = {}) {
      return {
        id: 'sub-row',
        buyer_id: BUYER,
        plan_id: 'monthly_ngn',
        provider_plan_code: 'PLN_premium123',
        provider_subscription_id: null,
        provider_customer_code: null,
        provider_email_token: null,
        currency: 'NGN',
        amount_cents: 250_000,
        interval: 'month',
        status: 'pending',
        current_period_end: null,
        last_order_id: null,
        last_invoice_code: null,
        ...overrides,
      };
    }

    beforeEach(() => {
      state.planCache = {
        plan_id: 'monthly_ngn',
        provider_plan_code: 'PLN_premium123',
        currency: 'NGN',
        amount_cents: 250_000,
      };
      state.usersList = [
        { id: BUYER, email: 'buyer@example.com', display_name: 'Buyer' },
        { id: 'buyer-2', email: 'other@example.com', display_name: 'Other' },
      ];
    });

    it('keeps an already-linked code on its own row instead of re-linking a pending row', async () => {
      state.platformRows = [
        platformRow({
          id: 'sub-active',
          buyer_id: BUYER,
          provider_subscription_id: 'SUB_premium',
          provider_email_token: 'email-token',
          status: 'active',
        }),
        platformRow({ id: 'sub-pending', buyer_id: 'buyer-2' }),
      ];

      const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
      const { body, signature } = subscriptionCreatedEvent();
      const result = await handlePaystackWebhook(body, signature);

      expect(result.status).toBe(200);
      expect(state.platformRows.find((row: any) => row.id === 'sub-active')).toMatchObject({
        provider_subscription_id: 'SUB_premium',
        status: 'active',
      });
      expect(state.platformRows.find((row: any) => row.id === 'sub-pending')).toMatchObject({
        provider_subscription_id: null,
        status: 'pending',
      });
    });

    it('links the pending row whose buyer email matches the Paystack customer', async () => {
      state.platformRows = [
        platformRow({ id: 'sub-other', buyer_id: 'buyer-2' }),
        platformRow({ id: 'sub-buyer', buyer_id: BUYER }),
      ];

      const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
      const { body, signature } = subscriptionCreatedEvent();
      const result = await handlePaystackWebhook(body, signature);

      expect(result.status).toBe(200);
      expect(state.platformRows.find((row: any) => row.id === 'sub-buyer')).toMatchObject({
        provider_subscription_id: 'SUB_premium',
        status: 'active',
      });
      expect(state.platformRows.find((row: any) => row.id === 'sub-other')).toMatchObject({
        provider_subscription_id: null,
        status: 'pending',
      });
    });

    it('acknowledges without linking when no pending row belongs to the customer', async () => {
      state.platformRows = [platformRow({ id: 'sub-buyer', buyer_id: BUYER })];

      const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
      const { body, signature } = subscriptionCreatedEvent({
        customer: { email: 'stranger@example.com', customer_code: 'CUS_x' },
      });
      const result = await handlePaystackWebhook(body, signature);

      expect(result.status).toBe(200);
      expect(state.platformRows[0]).toMatchObject({ provider_subscription_id: null, status: 'pending' });
    });

    it('repairs billing without failing when the stored event belongs to a code linked elsewhere', async () => {
      state.platformRows = [
        platformRow({ id: 'sub-buyer', buyer_id: BUYER }),
        platformRow({
          id: 'sub-other',
          buyer_id: 'buyer-2',
          provider_subscription_id: 'SUB_premium',
          status: 'active',
        }),
      ];
      state.paymentEvents = [
        {
          provider: 'paystack',
          type: 'subscription.create',
          payload: JSON.parse(subscriptionCreatedEvent().body.toString('utf8')),
        },
      ];

      const { getMyPremium } = await import('../api/_lib/payments.js');
      const result = await getMyPremium('Bearer token');

      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ premium: expect.objectContaining({ status: 'pending' }) });
      expect(state.platformRows.find((row: any) => row.id === 'sub-other')).toMatchObject({
        provider_subscription_id: 'SUB_premium',
        status: 'active',
      });
      expect(state.platformRows.find((row: any) => row.id === 'sub-buyer')).toMatchObject({
        provider_subscription_id: null,
        status: 'pending',
      });
    });
  });
});
