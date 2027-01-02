import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';

const mocks = vi.hoisted(() => ({
  supabaseAdmin: vi.fn(),
  uidFromAuthHeader: vi.fn(),
  firestoreAdmin: vi.fn(),
  initializeTransaction: vi.fn(),
  verifyTransaction: vi.fn(),
  bachsCreateCheckoutSession: vi.fn(),
  bachsRetrieveCheckoutSession: vi.fn(),
  bachsCreateAccount: vi.fn(),
  bachsCreateAccountLink: vi.fn(),
  bachsRetrieveAccount: vi.fn(),
  bachsListPayoutDestinations: vi.fn(),
  bachsCreatePayout: vi.fn(),
  bachsCreateTransfer: vi.fn(),
  bachsCreateRefund: vi.fn(),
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
    verifyTransaction: mocks.verifyTransaction,
  };
});
vi.mock('../api/_lib/bachs.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../api/_lib/bachs.js')>();
  return {
    ...actual,
    createCheckoutSession: mocks.bachsCreateCheckoutSession,
    retrieveCheckoutSession: mocks.bachsRetrieveCheckoutSession,
    createAccount: mocks.bachsCreateAccount,
    createAccountLink: mocks.bachsCreateAccountLink,
    retrieveAccount: mocks.bachsRetrieveAccount,
    listPayoutDestinations: mocks.bachsListPayoutDestinations,
    createPayout: mocks.bachsCreatePayout,
    createTransfer: mocks.bachsCreateTransfer,
    createRefund: mocks.bachsCreateRefund,
  };
});

const BUYER = 'buyer-1';
const SELLER = 'seller-1';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

interface Insert {
  table: string;
  row: any;
}

function fakeDb(state: { inserts: Insert[]; updates: Array<{ table: string; row: any }>; order: any; product: any; lovePage?: any; loveContributions?: any[] }) {
  const client: any = {
    from(table: string) {
      const query: any = { table, __update: null };
      query.select = () => query;
      query.eq = () => query;
      query.order = () => query;
      query.limit = () => query;
      query.maybeSingle = async () => {
        if (table === 'products') return { data: state.product, error: null };
        if (table === 'creator_accounts') return { data: { provider: 'stripe', payouts_enabled: true }, error: null };
        if (table === 'users') return { data: { email: 'buyer@example.com', display_name: 'Buyer' }, error: null };
        if (table === 'purchases') return { data: null, error: null };
        if (table === 'orders') return { data: state.order, error: null };
        if (table === 'love_pages') return { data: state.lovePage ?? null, error: null };
        return { data: null, error: null };
      };
      query.single = async () => {
        if (table === 'orders') return { data: state.order, error: null };
        return { data: null, error: null };
      };
      query.insert = async (row: any) => {
        state.inserts.push({ table, row });
        return { error: null };
      };
      query.update = (row: any) => {
        query.__update = row;
        return query;
      };
      query.upsert = async (row: any) => {
        state.inserts.push({ table, row });
        return { error: null };
      };
      query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
        if (query.__update) {
          state.updates.push({ table, row: query.__update });
          if (table === 'orders' && query.__update.status === 'paid') state.order.status = 'paid';
          if (table === 'orders' && query.__update.status === 'failed') state.order.status = 'failed';
        }
        if (table === 'love_contributions' && !query.__update) {
          return Promise.resolve({ data: state.loveContributions ?? [], error: null }).then(resolve, reject);
        }
        return Promise.resolve({ error: null, data: null }).then(resolve, reject);
      };
      return query;
    },
  };
  return client;
}

function firestoreFake() {
  return {
    doc: (path: string) => ({ path }),
    runTransaction: vi.fn(async (cb: any) =>
      cb({
        get: async () => ({ exists: false, data: () => ({ promotion: null, title: 'Event' }) }),
        update: () => undefined,
        set: () => undefined,
      }),
    ),
  };
}

describe('payment engine', () => {
  let state: any;

  beforeEach(() => {
    vi.stubEnv('PAYMENT_PROVIDER', 'stripe');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_stripe');
    vi.stubEnv('PAYSTACK_SECRET_KEY', 'sk_test_paystack');
    vi.stubEnv('PAYSTACK_CURRENCIES', 'NGN,USD');
    vi.stubEnv('PAYSTACK_WEBHOOK_SECRET', 'whsec_test');

    state = {
      inserts: [],
      updates: [],
      product: {
        id: 'product-1',
        title: 'Naira guide',
        creator_uid: SELLER,
        status: 'published',
        price_cents: 500000,
        currency: 'NGN',
      },
      order: null,
      lovePage: {
        id: '22222222-2222-4222-8222-222222222222',
        owner_id: SELLER,
        title: 'Ada’s birthday',
        status: 'active',
        currency: 'NGN',
        target_cents: 500000,
        fee_payer: 'buyer',
        allow_overfunding: true,
      },
      loveContributions: [],
    };

    mocks.supabaseAdmin.mockReturnValue(fakeDb(state));
    mocks.uidFromAuthHeader.mockResolvedValue(BUYER);
    mocks.firestoreAdmin.mockReturnValue(firestoreFake());
    mocks.initializeTransaction.mockImplementation(async input => ({
      authorization_url: 'https://checkout.paystack.com/abc',
      access_code: 'abc',
      reference: input.reference,
    }));
    mocks.verifyTransaction.mockReset();

    for (const fn of [
      mocks.bachsCreateCheckoutSession,
      mocks.bachsRetrieveCheckoutSession,
      mocks.bachsCreateAccount,
      mocks.bachsCreateAccountLink,
      mocks.bachsRetrieveAccount,
      mocks.bachsListPayoutDestinations,
      mocks.bachsCreatePayout,
      mocks.bachsCreateTransfer,
      mocks.bachsCreateRefund,
    ]) {
      fn.mockReset();
    }
    mocks.bachsCreateAccount.mockResolvedValue({
      id: 'acct_seller_1',
      country: 'NG',
      capabilities: { payouts: { status: 'pending', requested: true } },
    });
    mocks.bachsListPayoutDestinations.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('creates one NGN order and initializes Paystack with integer minor units', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'paystack' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'paystack',
      currency: 'NGN',
      amountMinor: 500000,
      authorizationUrl: 'https://checkout.paystack.com/abc',
    });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      buyer_id: BUYER,
      status: 'pending',
      currency: 'NGN',
      total_cents: 500000,
      provider: 'paystack',
      fee_cents: 50000,
      seller_cents: 450000,
      funds_held: true,
    });

    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'buyer@example.com',
        amountMinor: 500000,
        currency: 'NGN',
        reference: order.id,
        metadata: expect.objectContaining({ orderId: order.id, buyerId: BUYER, provider: 'paystack' }),
      }),
    );
  });

  it('adds the platform fee to the buyer total when the buyer covers it', async () => {
    state.product = { ...state.product, fee_payer: 'buyer' };
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'paystack' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'paystack',
      currency: 'NGN',
      amountMinor: 550000,
    });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      total_cents: 550000,
      fee_cents: 50000,
      // The creator still receives their full list price; the buyer paid the fee on top.
      seller_cents: 500000,
    });

    const item = state.inserts.find((i: Insert) => i.table === 'order_items')?.row?.[0];
    expect(item).toMatchObject({
      unit_price_cents: 550000,
      platform_fee_cents: 50000,
      creator_amount_cents: 500000,
    });

    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ amountMinor: 550000, currency: 'NGN' }),
    );
  });

  it('collects only the deposit now for a deposit service', async () => {
    state.product = {
      ...state.product,
      product_type: 'service',
      pricing_mode: 'deposit',
      price_cents: 120000,
      deposit_percent: 50,
    };
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'paystack' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ amountMinor: 60000 });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      total_cents: 60000,
      fee_cents: 6000,
      seller_cents: 54000,
    });
    expect(order.metadata).toMatchObject({
      pricingMode: 'deposit',
      listAmountMinor: 120000,
      amountDueMinor: 60000,
    });
  });

  it('charges the hourly minimum and lets the buyer cover the fee', async () => {
    state.product = {
      ...state.product,
      product_type: 'service',
      pricing_mode: 'hourly',
      price_cents: 15000,
      min_hours: 4,
      fee_payer: 'buyer',
    };
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'paystack' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ amountMinor: 66000 });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      total_cents: 66000,
      fee_cents: 6000,
      seller_cents: 60000,
    });
    expect(order.metadata).toMatchObject({
      pricingMode: 'hourly',
      listAmountMinor: 15000,
      amountDueMinor: 60000,
    });
  });

  it('collects a fixed deposit amount when one is set', async () => {
    state.product = {
      ...state.product,
      product_type: 'service',
      pricing_mode: 'deposit',
      price_cents: 120000,
      deposit_percent: 50,
      deposit_amount_cents: 30000,
    };
    const { getCheckoutOptions } = await import('../api/_lib/payments.js');
    const options = await getCheckoutOptions({ kind: 'product', targetId: 'product-1' }, 'Bearer token');

    expect(options.body).toMatchObject({
      amountMinor: 30000,
      feeMinor: 3000,
      feePayer: 'seller',
    });
  });

  it('offers only active providers that can charge the order currency', async () => {
    const { getCheckoutOptions } = await import('../api/_lib/payments.js');

    const ngn = await getCheckoutOptions({ kind: 'product', targetId: 'product-1' }, 'Bearer token');
    expect(ngn.status).toBe(200);
    expect(ngn.body).toMatchObject({ currency: 'NGN', amountMinor: 500000, free: false, sellerReady: true });
    expect(ngn.body.providers).toEqual([expect.objectContaining({ id: 'paystack', enabled: true })]);
    expect(ngn.body.comingSoonProviders).toEqual([{ id: 'stripe', label: 'Stripe' }]);

    state.product = { ...state.product, price_cents: 1200, currency: 'USD' };
    const usd = await getCheckoutOptions({ kind: 'product', targetId: 'product-1' }, 'Bearer token');
    expect(usd.body.providers).toEqual([expect.objectContaining({ id: 'paystack', enabled: true })]);
  });

  it('rejects Stripe checkout while Stripe is coming soon', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'stripe' },
      'Bearer token',
    );

    expect(result.status).toBe(400);
    expect(String(result.body.error)).toMatch(/coming soon/i);
    expect(state.inserts.some((i: Insert) => i.table === 'orders')).toBe(false);
    expect(mocks.initializeTransaction).not.toHaveBeenCalled();
  });

  it('marks the order paid only after a matching verification', async () => {
    const { __testing } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      funds_held: false,
    };

    await __testing.fulfilOrder(ORDER_ID, 'paystack', {
      status: 'success',
      reference: ORDER_ID,
      providerTransactionId: 'tx-1',
      amountMinor: 900,
      currency: 'NGN',
      customerEmail: 'buyer@example.com',
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ status: 'paid', provider_transaction_id: 'tx-1' }),
    });
    const firestore = mocks.firestoreAdmin.mock.results[0]?.value;
    expect(firestore.runTransaction).toHaveBeenCalledTimes(1);

    // A webhook replay after fulfilment must not claim the order again.
    await __testing.fulfilOrder(ORDER_ID, 'paystack', {
      status: 'success',
      reference: ORDER_ID,
      providerTransactionId: 'tx-1',
      amountMinor: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });
    expect(state.updates.filter((u: { row: any }) => u.row.status === 'paid')).toHaveLength(1);
  });

  it('rejects an amount mismatch and grants nothing', async () => {
    const { __testing } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      funds_held: false,
    };

    await __testing.fulfilOrder(ORDER_ID, 'paystack', {
      status: 'success',
      reference: ORDER_ID,
      providerTransactionId: 'tx-2',
      amountMinor: 899,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    expect(state.updates).toContainEqual({ table: 'orders', row: { status: 'failed' } });
    expect(state.order.status).toBe('failed');
    expect(mocks.firestoreAdmin).not.toHaveBeenCalled();
  });

  it('verifies a signed charge.success webhook before fulfilling', async () => {
    const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      funds_held: false,
    };
    mocks.verifyTransaction.mockResolvedValue({
      id: 123,
      status: 'success',
      reference: ORDER_ID,
      amount: 900,
      currency: 'NGN',
      customer: { email: 'buyer@example.com' },
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    const rawBody = Buffer.from(
      JSON.stringify({ event: 'charge.success', data: { id: 123, reference: ORDER_ID } }),
    );
    const legacySignature = crypto.createHmac('sha512', 'sk_test_paystack').update(rawBody).digest('hex');

    const result = await handlePaystackWebhook(rawBody, { legacySignature });
    expect(result.status).toBe(200);
    expect(mocks.verifyTransaction).toHaveBeenCalledWith(ORDER_ID);
    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ status: 'paid', provider_transaction_id: '123' }),
    });
    expect(state.inserts).toContainEqual({
      table: 'payment_events',
      row: expect.objectContaining({ provider: 'paystack', type: 'charge.success', order_id: ORDER_ID }),
    });
  });

  it('accepts the current Paystack-Signature header end to end', async () => {
    const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      funds_held: false,
    };
    mocks.verifyTransaction.mockResolvedValue({
      id: 456,
      status: 'success',
      reference: ORDER_ID,
      amount: 900,
      currency: 'NGN',
      customer: { email: 'buyer@example.com' },
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    const rawBody = Buffer.from(
      JSON.stringify({ event: 'charge.success', data: { id: 456, reference: ORDER_ID } }),
    );
    const t = Math.floor(Date.now() / 1000);
    const hex = crypto
      .createHmac('sha512', 'whsec_test')
      .update(`${t}.`)
      .update(rawBody)
      .digest('hex');

    const result = await handlePaystackWebhook(rawBody, {
      paystackSignature: `t=${t},v1=whk_test:${hex}`,
      // A valid legacy header must not be used when the current header is present.
      legacySignature: crypto.createHmac('sha512', 'wrong').update(rawBody).digest('hex'),
    });
    expect(result.status).toBe(200);
    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ status: 'paid', provider_transaction_id: '456' }),
    });
  });

  it('fulfils when Paystack adds its fee to the charged amount', async () => {
    const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      funds_held: false,
    };
    // Paystack "passes the fee to the customer" accounts charge `amount` = requested + fees.
    mocks.verifyTransaction.mockResolvedValue({
      id: 789,
      status: 'success',
      reference: ORDER_ID,
      amount: 917,
      requested_amount: 900,
      fees: 17,
      currency: 'NGN',
      customer: { email: 'buyer@example.com' },
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    const rawBody = Buffer.from(
      JSON.stringify({ event: 'charge.success', data: { id: 789, reference: ORDER_ID } }),
    );
    const legacySignature = crypto.createHmac('sha512', 'sk_test_paystack').update(rawBody).digest('hex');

    const result = await handlePaystackWebhook(rawBody, { legacySignature });
    expect(result.status).toBe(200);
    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ status: 'paid', provider_transaction_id: '789' }),
    });
  });

  it('rejects a webhook with a bad signature before touching the database', async () => {
    const { handlePaystackWebhook } = await import('../api/_lib/payments.js');
    const rawBody = Buffer.from(JSON.stringify({ event: 'charge.success', data: { id: 1 } }));
    const result = await handlePaystackWebhook(rawBody, { legacySignature: 'not-a-signature' });

    expect(result.status).toBe(401);
    expect(state.inserts).toHaveLength(0);
    expect(mocks.verifyTransaction).not.toHaveBeenCalled();
  });

  it('prices a Send Love gift with the fee added on top when the giver covers it', async () => {
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      {
        kind: 'love_contribution',
        targetId: '22222222-2222-4222-8222-222222222222',
        amountMinor: 100_000,
        coverFee: true,
        contributorName: 'Ada',
        contributorEmail: 'buyer@example.com',
        provider: 'paystack',
      },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ amountMinor: 110_000, currency: 'NGN' });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      kind: 'love_contribution',
      buyer_id: BUYER,
      total_cents: 110_000,
      fee_cents: 10_000,
      seller_cents: 100_000,
      funds_held: true,
    });
    expect(order.metadata).toMatchObject({
      pageId: '22222222-2222-4222-8222-222222222222',
      contributionAmountMinor: 100_000,
      feePayer: 'buyer',
      coverFee: true,
      // The beneficiary's target is only credited the gift itself.
      pageOwnerId: SELLER,
    });
  });

  it('prices a Send Love gift with the fee deducted from the host share', async () => {
    state.lovePage = { ...state.lovePage, fee_payer: 'seller' };
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      {
        kind: 'love_contribution',
        targetId: '22222222-2222-4222-8222-222222222222',
        amountMinor: 100_000,
        coverFee: false,
        contributorName: 'Ada',
        contributorEmail: 'buyer@example.com',
        provider: 'paystack',
      },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ amountMinor: 100_000, currency: 'NGN' });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      total_cents: 100_000,
      fee_cents: 10_000,
      // The host absorbs the fee; progress counts the net.
      seller_cents: 90_000,
    });
    expect(order.metadata).toMatchObject({ feePayer: 'seller', coverFee: false });
  });

  it('clamps a Send Love gift to the balance left when overfunding is off', async () => {
    state.lovePage = { ...state.lovePage, allow_overfunding: false };
    state.loveContributions = [{ net_cents: 450_000 }];
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      {
        kind: 'love_contribution',
        targetId: '22222222-2222-4222-8222-222222222222',
        amountMinor: 100_000,
        coverFee: true,
        contributorName: 'Ada',
        contributorEmail: 'buyer@example.com',
        provider: 'paystack',
      },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ amountMinor: 55_000 });

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      total_cents: 55_000,
      fee_cents: 5_000,
      seller_cents: 50_000,
    });
    expect(order.metadata).toMatchObject({ contributionAmountMinor: 50_000, remainingBeforeMinor: 50_000 });
  });

  it('refuses a Send Love gift once a closed page reaches its target', async () => {
    state.lovePage = { ...state.lovePage, allow_overfunding: false };
    state.loveContributions = [{ net_cents: 500_000 }];
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      {
        kind: 'love_contribution',
        targetId: '22222222-2222-4222-8222-222222222222',
        amountMinor: 100_000,
        contributorName: 'Ada',
        contributorEmail: 'ada@example.com',
        provider: 'paystack',
      },
      'Bearer token',
    );

    expect(result.status).toBe(409);
    expect(String(result.body.error)).toMatch(/reached its target/i);
    expect(state.inserts.some((i: Insert) => i.table === 'orders')).toBe(false);
  });

  it('lets a guest gift create a synthetic buyer and a receipt token', async () => {
    mocks.uidFromAuthHeader.mockResolvedValue(null);
    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout({
      kind: 'love_contribution',
      targetId: '22222222-2222-4222-8222-222222222222',
      amountMinor: 100_000,
      coverFee: true,
      contributorName: 'Guest Giver',
      contributorEmail: 'guest@example.com',
      contributorPhone: '+2348012345678',
      message: 'Happy birthday!',
      provider: 'paystack',
    });

    expect(result.status).toBe(200);

    const guest = state.inserts.find((i: Insert) => i.table === 'users')?.row;
    expect(guest).toMatchObject({ email: 'guest@example.com', display_name: 'Guest Giver' });
    expect(guest.id).toMatch(/^guest_/);

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({ kind: 'love_contribution', buyer_id: guest.id });
    expect(order.metadata).toMatchObject({
      contributorId: null,
      contributorName: 'Guest Giver',
      contributorEmail: 'guest@example.com',
      contributorPhone: '+2348012345678',
      message: 'Happy birthday!',
    });
    expect(typeof order.metadata.loveToken).toBe('string');
    expect(order.metadata.loveToken.length).toBeGreaterThan(20);

    expect(mocks.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'guest@example.com',
        callbackUrl: expect.stringContaining(`loveToken=${order.metadata.loveToken}`),
      }),
    );
  });

  it('records a paid Send Love contribution against the host ledger', async () => {
    const { __testing } = await import('../api/_lib/payments.js');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'paystack',
      total_cents: 110_000,
      currency: 'NGN',
      kind: 'love_contribution',
      target_id: '22222222-2222-4222-8222-222222222222',
      seller_id: SELLER,
      seller_cents: 100_000,
      fee_cents: 10_000,
      funds_held: true,
      metadata: {
        orderId: ORDER_ID,
        buyerId: BUYER,
        pageId: '22222222-2222-4222-8222-222222222222',
        contributionAmountMinor: 100_000,
        contributorId: BUYER,
        contributorName: 'Ada',
        contributorEmail: 'buyer@example.com',
        loveToken: 'token-1234567890-abcdefghij',
      },
    };

    await __testing.fulfilOrder(ORDER_ID, 'paystack', {
      status: 'success',
      reference: ORDER_ID,
      providerTransactionId: 'love-tx-1',
      amountMinor: 110_000,
      currency: 'NGN',
      customerEmail: 'buyer@example.com',
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
    });

    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ status: 'paid', provider_transaction_id: 'love-tx-1' }),
    });

    const contribution = state.inserts.find((i: Insert) => i.table === 'love_contributions')?.row;
    expect(contribution).toMatchObject({
      page_id: '22222222-2222-4222-8222-222222222222',
      order_id: ORDER_ID,
      buyer_id: BUYER,
      contributor_id: BUYER,
      contributor_name: 'Ada',
      contributor_email: 'buyer@example.com',
      amount_cents: 100_000,
      fee_cents: 10_000,
      // Progress and the host ledger use the same net figure.
      net_cents: 100_000,
      currency: 'NGN',
    });

    const ledger = state.inserts.find((i: Insert) => i.table === 'creator_ledger')?.row;
    expect(ledger).toMatchObject({ creator_id: SELLER, amount_cents: 100_000, order_id: ORDER_ID });
  });

  it('creates an embedded Bachs checkout with a destination split and no redirect', async () => {
    vi.stubEnv('BACHS_API_KEY', 'sk_sandbox_test');
    vi.stubEnv('BACHS_WEBHOOK_SECRET', 'whsec_bachs_test');
    vi.stubEnv('APP_URL', 'https://test.example');
    mocks.bachsCreateCheckoutSession.mockResolvedValue({
      checkout_id: 'chk_test_1',
      status: 'open',
      client_secret: 'cs_test_1',
      expires_at: '2030-01-01T00:00:00.000Z',
    });

    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'bachs' },
      'Bearer token',
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      provider: 'bachs',
      orderId: expect.any(String),
      currency: 'NGN',
      amountMinor: 500_000,
      returnPath: '/library',
      checkoutId: 'chk_test_1',
      clientSecret: 'cs_test_1',
      checkoutOrigin: 'https://sandbox-checkout.bachs.io',
      expiresAt: '2030-01-01T00:00:00.000Z',
    });
    expect((result.body as any).authorizationUrl).toBeUndefined();

    const order = state.inserts.find((i: Insert) => i.table === 'orders')?.row;
    expect(order).toMatchObject({
      buyer_id: BUYER,
      status: 'pending',
      provider: 'bachs',
      total_cents: 500_000,
      fee_cents: 50_000,
      seller_cents: 450_000,
    });

    // Kith creates the seller's connected account (platform loses collector, no dashboard) and
    // keeps the commission as an explicit platform_fee on the destination charge.
    expect(mocks.bachsCreateAccount).toHaveBeenCalledWith(
      expect.objectContaining({ country: 'NG', entityType: 'individual' }),
    );
    expect(mocks.bachsCreateCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMinor: 500_000,
        currency: 'NGN',
        reference: `${order.id}-1`,
        successUrl: `https://test.example/checkout/${order.id}`,
        metadata: expect.objectContaining({ orderId: order.id, provider: 'bachs' }),
        paymentMethodTypes: ['NGN_CARD', 'NGN_BANK_TRANSFER', 'NGN_OPAY'],
        destination: { accountId: 'acct_seller_1', sellerAmountMinor: 450_000 },
        platformFeeMinor: 50_000,
      }),
    );

    const session = state.inserts.find((i: Insert) => i.table === 'bachs_checkout_sessions')?.row;
    expect(session).toMatchObject({
      order_id: order.id,
      attempt: 1,
      reference: `${order.id}-1`,
      checkout_id: 'chk_test_1',
      client_secret: 'cs_test_1',
      status: 'open',
      currency: 'NGN',
      amount_minor: 500_000,
      expires_at: '2030-01-01T00:00:00.000Z',
    });
    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({ provider_checkout_id: 'chk_test_1', provider_reference: `${order.id}-1` }),
    });
  });

  it('refuses Bachs checkout when APP_URL is localhost', async () => {
    vi.stubEnv('BACHS_API_KEY', 'sk_sandbox_test');
    vi.stubEnv('APP_URL', 'http://localhost:3000');

    const { createCheckout } = await import('../api/_lib/payments.js');
    const result = await createCheckout(
      { kind: 'product', targetId: 'product-1', provider: 'bachs' },
      'Bearer token',
    );

    expect(result.status).toBe(503);
    expect(String(result.body.error)).toMatch(/localhost/i);
    expect(mocks.bachsCreateCheckoutSession).not.toHaveBeenCalled();
  });

  it('fulfils a Bachs order from a signed V2 checkout.completed webhook and ignores replays', async () => {
    vi.stubEnv('BACHS_API_KEY', 'sk_sandbox_test');
    vi.stubEnv('BACHS_WEBHOOK_SECRET', 'whsec_bachs_test');
    vi.stubEnv('APP_URL', 'https://test.example');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'bachs',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER, tierId: 'feed_3d' },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      fee_cents: 0,
      funds_held: false,
      provider_checkout_id: 'chk_evt_1',
    };
    mocks.bachsRetrieveCheckoutSession.mockResolvedValue({
      checkout_id: 'chk_evt_1',
      status: 'completed',
      payment_status: 'paid',
      amount: '9.00',
      currency: 'NGN',
      metadata: { orderId: ORDER_ID },
      charge: {
        payment_id: 'ch_evt_1',
        status: 'succeeded',
        amount: '9.00',
        currency: 'NGN',
        fees: { amount: '0.14', currency: 'NGN' },
      },
    });

    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_checkout_completed_1',
        type: 'checkout.completed',
        data: {
          checkout_id: 'chk_evt_1',
          payment_status: 'paid',
          metadata: { orderId: ORDER_ID },
        },
      }),
    );
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHmac('sha256', 'whsec_bachs_test')
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');

    const { handleBachsWebhook } = await import('../api/_lib/payments.js');
    const result = await handleBachsWebhook(rawBody, {
      signatureV2: `t=${timestamp},v1=${signature}`,
    });

    expect(result.status).toBe(200);
    // The webhook is only a trigger: the session is re-fetched from Bachs before fulfilment.
    expect(mocks.bachsRetrieveCheckoutSession).toHaveBeenCalledWith('chk_evt_1');
    expect(state.updates).toContainEqual({
      table: 'orders',
      row: expect.objectContaining({
        status: 'paid',
        provider_transaction_id: 'ch_evt_1',
        provider_charge_id: 'ch_evt_1',
        processing_fee_minor: 14,
      }),
    });
    expect(state.inserts).toContainEqual({
      table: 'payment_events',
      row: expect.objectContaining({
        id: 'bachs:evt_checkout_completed_1',
        provider: 'bachs',
        type: 'checkout.completed',
        order_id: ORDER_ID,
      }),
    });
    expect(state.order.status).toBe('paid');

    // Replaying the same event id must not claim the order a second time.
    const replay = await handleBachsWebhook(rawBody, { signatureV2: `t=${timestamp},v1=${signature}` });
    expect(replay.status).toBe(200);
    expect(
      state.updates.filter(
        (u: { table: string; row: any }) => u.table === 'orders' && u.row.status === 'paid',
      ),
    ).toHaveLength(1);
  });

  it('does not fulfil when Bachs still reports the session unpaid, even if the webhook claims paid', async () => {
    vi.stubEnv('BACHS_API_KEY', 'sk_sandbox_test');
    vi.stubEnv('BACHS_WEBHOOK_SECRET', 'whsec_bachs_test');
    state.order = {
      id: ORDER_ID,
      buyer_id: BUYER,
      status: 'pending',
      provider: 'bachs',
      total_cents: 900,
      currency: 'NGN',
      metadata: { orderId: ORDER_ID, buyerId: BUYER },
      kind: 'event_boost',
      target_id: 'event-1',
      seller_id: null,
      seller_cents: 0,
      fee_cents: 0,
      funds_held: false,
      provider_checkout_id: 'chk_unpaid_1',
    };
    mocks.bachsRetrieveCheckoutSession.mockResolvedValue({
      checkout_id: 'chk_unpaid_1',
      status: 'open',
      amount: '9.00',
      currency: 'NGN',
      metadata: { orderId: ORDER_ID },
      charge: { payment_id: 'ch_unpaid_1', status: 'pending' },
    });

    const rawBody = Buffer.from(
      JSON.stringify({
        id: 'evt_checkout_completed_unpaid',
        type: 'checkout.completed',
        data: { checkout_id: 'chk_unpaid_1', payment_status: 'paid' },
      }),
    );
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHmac('sha256', 'whsec_bachs_test')
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');

    const { handleBachsWebhook } = await import('../api/_lib/payments.js');
    const result = await handleBachsWebhook(rawBody, { signatureV2: `t=${timestamp},v1=${signature}` });

    expect(result.status).toBe(200);
    expect(state.order.status).toBe('pending');
    expect(
      state.updates.some((u: { table: string; row: any }) => u.table === 'orders' && u.row.status === 'paid'),
    ).toBe(false);
  });

  it('rejects a Bachs webhook with a bad signature before touching the database', async () => {
    vi.stubEnv('BACHS_API_KEY', 'sk_sandbox_test');
    vi.stubEnv('BACHS_WEBHOOK_SECRET', 'whsec_bachs_test');
    const rawBody = Buffer.from(JSON.stringify({ id: 'evt_bad', type: 'checkout.completed', data: {} }));

    const { handleBachsWebhook } = await import('../api/_lib/payments.js');
    const result = await handleBachsWebhook(rawBody, {
      signatureV2: `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`,
    });

    expect(result.status).toBe(401);
    expect(state.inserts).toHaveLength(0);
    expect(mocks.bachsRetrieveCheckoutSession).not.toHaveBeenCalled();
  });
});

describe('creator refund math', () => {
  it('debits the exact remaining creator share on a full refund', async () => {
    const { refundCreatorDebit } = await import('../api/_lib/payments.js');
    // Creator keeps 90% (platform fee is 10%). Refunding everything remaining must not leave dust.
    expect(refundCreatorDebit(899, 999, 999, 999)).toBe(899);
    expect(refundCreatorDebit(899, 999, 999, 1000)).toBe(899);
  });

  it('debits the creator proportionally on a partial refund and rounds down', async () => {
    const { refundCreatorDebit } = await import('../api/_lib/payments.js');
    expect(refundCreatorDebit(900, 1000, 500, 1000)).toBe(450);
    expect(refundCreatorDebit(333, 1000, 333, 1000)).toBe(110);
    expect(refundCreatorDebit(1, 3, 1, 3)).toBe(0);
  });

  it('never debits more than the creator still has or less than zero', async () => {
    const { refundCreatorDebit } = await import('../api/_lib/payments.js');
    expect(refundCreatorDebit(900, 1000, 2000, 1000)).toBe(900);
    expect(refundCreatorDebit(0, 1000, 500, 1000)).toBe(0);
    expect(refundCreatorDebit(900, 0, 500, 1000)).toBe(0);
    expect(refundCreatorDebit(900, 1000, 0, 1000)).toBe(0);
  });

  it('matches the client-side preview used by the refund dialog', async () => {
    const { refundCreatorDebit } = await import('../api/_lib/payments.js');
    const { refundCreatorShare } = await import('../src/lib/studio.js');
    const cases: Array<[number, number, number, number]> = [
      [900, 1000, 1000, 1000],
      [900, 1000, 250, 1000],
      [333, 1000, 333, 1000],
      [1, 3, 1, 3],
      [0, 1000, 500, 1000],
    ];
    for (const [creator, unit, amount, remaining] of cases) {
      expect(refundCreatorShare(creator, unit, amount, remaining)).toBe(
        refundCreatorDebit(creator, unit, amount, remaining),
      );
    }
  });
});
