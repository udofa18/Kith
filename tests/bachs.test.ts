import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACHS_LIVE_API_BASE,
  BACHS_LIVE_CHECKOUT_ORIGIN,
  BACHS_SANDBOX_API_BASE,
  BACHS_SANDBOX_CHECKOUT_ORIGIN,
  BachsError,
  bachsCheckoutOrigin,
  bachsConfig,
  bachsCurrencies,
  bachsEnabled,
  createAccount,
  createAccountLink,
  createCheckoutSession,
  createPayout,
  createRefund,
  createTransfer,
  fromAmountString,
  listPayoutDestinations,
  retrieveCheckoutSession,
  toAmountString,
  verifyWebhookSignature,
} from '../api/_lib/bachs.js';
import { ProviderConfigError, ProviderUnavailableError } from '../api/_lib/paymentErrors.js';

const SANDBOX_ENV = {
  BACHS_API_KEY: 'sk_sandbox_test_key',
  BACHS_WEBHOOK_SECRET: 'whsec_bachs',
} as NodeJS.ProcessEnv;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function lastFetchCall(mock: ReturnType<typeof vi.fn>) {
  const [url, init] = mock.mock.calls[mock.mock.calls.length - 1] as [string, RequestInit];
  return {
    url,
    init,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(String(init.body)) : undefined,
  };
}

function signV2(secret: string, timestamp: number, body: Buffer): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('bachs configuration', () => {
  it('requires a server secret key with a sandbox or live prefix', () => {
    expect(() => bachsConfig({} as NodeJS.ProcessEnv)).toThrow(ProviderConfigError);
    expect(() => bachsConfig({ BACHS_API_KEY: 'pk_live_123' } as NodeJS.ProcessEnv)).toThrow(/sk_sandbox_ or sk_live_/);
    // A legacy BACHS_SECRET_KEY name must not silently work.
    expect(() => bachsConfig({ BACHS_SECRET_KEY: 'sk_sandbox_test' } as NodeJS.ProcessEnv)).toThrow(ProviderConfigError);
  });

  it('derives sandbox base/checkout origins from a sandbox key', () => {
    const config = bachsConfig(SANDBOX_ENV);
    expect(config.mode).toBe('sandbox');
    expect(config.baseUrl).toBe(BACHS_SANDBOX_API_BASE);
    expect(config.checkoutOrigin).toBe(BACHS_SANDBOX_CHECKOUT_ORIGIN);
    expect(config.currencies).toEqual(['NGN', 'USD']);
    expect(config.webhookSecrets).toEqual(['whsec_bachs']);
  });

  it('derives live base/checkout origins from a live key', () => {
    const config = bachsConfig({ BACHS_API_KEY: 'sk_live_key' } as NodeJS.ProcessEnv);
    expect(config.mode).toBe('live');
    expect(config.baseUrl).toBe(BACHS_LIVE_API_BASE);
    expect(config.checkoutOrigin).toBe(BACHS_LIVE_CHECKOUT_ORIGIN);
  });

  it('honours explicit overrides and strips trailing slashes', () => {
    const config = bachsConfig({
      BACHS_API_KEY: 'sk_sandbox_test',
      BACHS_API_BASE: 'https://proxy.example/bachs/',
      BACHS_CHECKOUT_ORIGIN: 'https://pay.example/',
      BACHS_CURRENCIES: 'ngn, usd , NGN',
      BACHS_WEBHOOK_SECRET: 'whsec_1, whsec_2',
    } as NodeJS.ProcessEnv);
    expect(config.baseUrl).toBe('https://proxy.example/bachs');
    expect(config.checkoutOrigin).toBe('https://pay.example');
    expect(config.currencies).toEqual(['NGN', 'USD']);
    expect(config.webhookSecrets).toEqual(['whsec_1', 'whsec_2']);
  });

  it('rejects malformed base URLs and unsupported currencies', () => {
    expect(() =>
      bachsConfig({ ...SANDBOX_ENV, BACHS_API_BASE: 'not a url' } as NodeJS.ProcessEnv),
    ).toThrow(ProviderConfigError);
    expect(() =>
      bachsConfig({ ...SANDBOX_ENV, BACHS_CHECKOUT_ORIGIN: 'ftp://pay.example' } as NodeJS.ProcessEnv),
    ).toThrow(ProviderConfigError);
    expect(() =>
      bachsConfig({ ...SANDBOX_ENV, BACHS_CURRENCIES: 'NGN,EUR' } as NodeJS.ProcessEnv),
    ).toThrow(/EUR/);
    expect(() =>
      bachsConfig({ ...SANDBOX_ENV, BACHS_CURRENCIES: ' , ' } as NodeJS.ProcessEnv),
    ).toThrow(ProviderConfigError);
  });

  it('advertises capability and safe checkout origin without throwing on missing config', () => {
    expect(bachsEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(bachsEnabled(SANDBOX_ENV)).toBe(true);
    expect(bachsCurrencies({} as NodeJS.ProcessEnv)).toEqual([]);
    // Live-mode fallback origin when the key is set but config is otherwise invalid.
    expect(bachsCheckoutOrigin({ BACHS_API_KEY: 'sk_live_key' } as NodeJS.ProcessEnv)).toBe(
      BACHS_LIVE_CHECKOUT_ORIGIN,
    );
    expect(bachsCheckoutOrigin({} as NodeJS.ProcessEnv)).toBe(BACHS_SANDBOX_CHECKOUT_ORIGIN);
  });

  it('rejects a currency the Bachs account is not enabled for', async () => {
    const { assertBachsSupportsCurrency } = await import('../api/_lib/bachs.js');
    const env = { ...SANDBOX_ENV, BACHS_CURRENCIES: 'NGN' } as NodeJS.ProcessEnv;
    expect(assertBachsSupportsCurrency('ngn', env)).toBe('NGN');
    expect(() => assertBachsSupportsCurrency('USD', env)).toThrow(ProviderUnavailableError);
  });
});

describe('bachs money conversion', () => {
  it('formats integer minor units as decimal strings without floats', () => {
    expect(toAmountString(0)).toBe('0.00');
    expect(toAmountString(5)).toBe('0.05');
    expect(toAmountString(50)).toBe('0.50');
    expect(toAmountString(2_900)).toBe('29.00');
    expect(toAmountString(1_250_000)).toBe('12500.00');
    expect(toAmountString(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
  });

  it('rejects invalid minor unit inputs', () => {
    expect(() => toAmountString(-1)).toThrow();
    expect(() => toAmountString(12.5)).toThrow();
    expect(() => toAmountString(Number.NaN)).toThrow();
  });

  it('parses Bachs decimal strings back into integer minor units', () => {
    expect(fromAmountString('12500.00')).toBe(1_250_000);
    expect(fromAmountString('29')).toBe(2_900);
    expect(fromAmountString('29.5')).toBe(2_950);
    expect(fromAmountString('0.05')).toBe(5);
    expect(fromAmountString(29.5)).toBe(2_950);
    expect(fromAmountString('12500.00', 'NGN')).toBe(1_250_000);
  });

  it('rejects malformed amounts instead of rounding', () => {
    for (const bad of ['', '   ', null, undefined, 'abc', '12.345', '-5.00', '1e3', '1,000.00']) {
      expect(() => fromAmountString(bad)).toThrow(BachsError);
    }
  });
});

describe('bachs checkout sessions', () => {
  it('creates an embedded destination charge with platform_fee and no X-Account-Id', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        checkout_id: 'chk_123',
        status: 'open',
        client_secret: 'cs_123',
        expires_at: '2026-12-31T12:00:00Z',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const session = await createCheckoutSession(
      {
        amountMinor: 500_000,
        currency: 'NGN',
        successUrl: 'https://kith.example/checkout/order-1',
        reference: 'order-1-1',
        metadata: { orderId: 'order-1' },
        customer: { email: 'buyer@example.com', name: 'Ada' },
        paymentMethodTypes: ['NGN_CARD', 'NGN_BANK_TRANSFER', 'NGN_OPAY'],
        destination: { accountId: 'acct_seller', sellerAmountMinor: 450_000 },
        platformFeeMinor: 50_000,
        idempotencyKey: 'checkout-order-1-1',
      },
      SANDBOX_ENV,
    );

    expect(session.checkout_id).toBe('chk_123');
    expect(session.client_secret).toBe('cs_123');

    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/checkout-sessions`);
    expect(call.init.method).toBe('POST');
    expect(call.headers.Authorization).toBe('Bearer sk_sandbox_test_key');
    expect(call.headers['Idempotency-Key']).toBe('checkout-order-1-1');
    expect(call.headers['X-Account-Id']).toBeUndefined();
    expect(call.body).toEqual({
      ui_mode: 'embedded',
      pricing: { currency: 'NGN', amount: '5000.00' },
      success_url: 'https://kith.example/checkout/order-1',
      reference: 'order-1-1',
      metadata: { orderId: 'order-1' },
      payment_method_types: ['NGN_CARD', 'NGN_BANK_TRANSFER', 'NGN_OPAY'],
      customer: { email: 'buyer@example.com', name: 'Ada' },
      platform_fee: '500.00',
      transfer_data: { destination: 'acct_seller' },
    });
    // Exactly one split term on a destination charge.
    expect(call.body.transfer_data.amount).toBeUndefined();
    expect(call.body.platform_fee).toBe('500.00');
  });

  it('uses transfer_data.amount when a destination charge has no platform fee', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ checkout_id: 'chk_2', status: 'open', client_secret: 'cs_2' }));
    vi.stubGlobal('fetch', fetchMock);

    await createCheckoutSession(
      {
        amountMinor: 2_500_000,
        currency: 'USD',
        successUrl: 'https://kith.example/checkout/order-2',
        reference: 'order-2-1',
        metadata: { orderId: 'order-2' },
        destination: { accountId: 'acct_seller', sellerAmountMinor: 2_500_000 },
      },
      SANDBOX_ENV,
    );

    const call = lastFetchCall(fetchMock);
    expect(call.body.pricing).toEqual({ currency: 'USD', amount: '25000.00' });
    expect(call.body.transfer_data).toEqual({ destination: 'acct_seller', amount: '25000.00' });
    expect(call.body.platform_fee).toBeUndefined();
    expect(call.body.customer).toBeUndefined();
    expect(call.body.payment_method_types).toBeUndefined();
    expect(call.body.cancel_url).toBeUndefined();
  });

  it('sends cancel_url and platform_fee for a platform-only charge', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ checkout_id: 'chk_3', status: 'open', client_secret: 'cs_3' }));
    vi.stubGlobal('fetch', fetchMock);

    await createCheckoutSession(
      {
        amountMinor: 900,
        currency: 'NGN',
        successUrl: 'https://kith.example/checkout/order-3',
        cancelUrl: 'https://kith.example/checkout/order-3',
        reference: 'order-3-1',
        metadata: { orderId: 'order-3' },
        platformFeeMinor: 100,
        expiresInMinutes: 30,
      },
      SANDBOX_ENV,
    );

    const call = lastFetchCall(fetchMock);
    expect(call.body.cancel_url).toBe('https://kith.example/checkout/order-3');
    expect(call.body.expires_in_minutes).toBe(30);
    expect(call.body.platform_fee).toBe('1.00');
    expect(call.body.transfer_data).toBeUndefined();
  });

  it('surfaces Bachs API errors with status and code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ detail: 'Amount is too small', error_code: 'amount_too_small' }, 422)),
    );

    await expect(
      createCheckoutSession(
        {
          amountMinor: 1,
          currency: 'NGN',
          successUrl: 'https://kith.example/checkout/order-4',
          reference: 'order-4-1',
          metadata: {},
        },
        SANDBOX_ENV,
      ),
    ).rejects.toMatchObject({ name: 'Error', status: 422, code: 'amount_too_small', message: 'Amount is too small' });
  });

  it('maps a network abort to a timeout error and rejects invalid checkout ids', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }),
    );
    await expect(retrieveCheckoutSession('chk_valid', SANDBOX_ENV)).rejects.toMatchObject({
      status: 0,
      message: 'Bachs request timed out',
    });

    const fresh = vi.fn();
    vi.stubGlobal('fetch', fresh);
    await expect(retrieveCheckoutSession('bad id!', SANDBOX_ENV)).rejects.toMatchObject({ status: 400 });
    expect(fresh).not.toHaveBeenCalled();
  });

  it('retrieves a checkout session by id', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ checkout_id: 'chk_9', status: 'open', amount: '29.00', currency: 'USD' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const session = await retrieveCheckoutSession('chk_9', SANDBOX_ENV);
    expect(session.status).toBe('open');
    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/checkout-sessions/chk_9`);
    expect(call.init.method).toBe('GET');
    expect(call.headers['X-Account-Id']).toBeUndefined();
  });
});

describe('bachs connected accounts and payouts', () => {
  it('creates a Marketplace seller account as platform losses collector with no dashboard or fee collector', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'acct_1', capabilities: { payouts: { requested: true } } }));
    vi.stubGlobal('fetch', fetchMock);

    await createAccount(
      {
        contactEmail: 'seller@example.com',
        displayName: 'Ada',
        country: 'NG',
        entityType: 'individual',
        idempotencyKey: 'creator-account-seller',
      },
      SANDBOX_ENV,
    );

    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/accounts`);
    expect(call.headers['Idempotency-Key']).toBe('creator-account-seller');
    expect(call.body).toEqual({
      contact_email: 'seller@example.com',
      display_name: 'Ada',
      country: 'NG',
      entity_type: 'individual',
      capabilities: { payouts: { requested: true } },
      responsibilities: { losses: { collector: 'platform' } },
      dashboard: 'none',
    });
    expect(call.body.responsibilities.fees).toBeUndefined();
  });

  it('creates a payout_destination account link with refresh and return URLs', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ id: 'link_1', url: 'https://connect.bachs.io/setup/abc', type: 'payout_destination' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const link = await createAccountLink(
      'acct_1',
      {
        type: 'payout_destination',
        refreshUrl: 'https://kith.example/studio/payouts?connect=refresh',
        returnUrl: 'https://kith.example/studio/payouts?connect=return',
      },
      SANDBOX_ENV,
    );

    expect(link.url).toBe('https://connect.bachs.io/setup/abc');
    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/accounts/acct_1/account-links`);
    expect(call.body).toEqual({
      type: 'payout_destination',
      refresh_url: 'https://kith.example/studio/payouts?connect=refresh',
      return_url: 'https://kith.example/studio/payouts?connect=return',
    });
  });

  it('creates a payout scoped to the seller account with a decimal amount', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ id: 'wd_1', status: 'pending', amount: '9500.00', currency: 'NGN' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createPayout(
      {
        accountId: 'acct_1',
        destination: 'pd_1',
        amountMinor: 950_000,
        currency: 'NGN',
        reference: 'payout-1',
        narration: 'Kith creator payout',
        idempotencyKey: 'payout-payout-1',
      },
      SANDBOX_ENV,
    );

    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/payouts`);
    expect(call.headers['X-Account-Id']).toBe('acct_1');
    expect(call.headers['Idempotency-Key']).toBe('payout-payout-1');
    expect(call.body).toEqual({
      destination: 'pd_1',
      amount: '9500.00',
      reference: 'payout-1',
      narration: 'Kith creator payout',
    });
  });

  it('requires a payout destination before calling Bachs', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      createPayout(
        { accountId: 'acct_1', amountMinor: 100, currency: 'NGN', reference: 'payout-2' },
        SANDBOX_ENV,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists payout destinations with and without an account scope', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ destinations: [{ id: 'pd_1', is_usable: true, is_default: true }] }))
      .mockResolvedValueOnce(jsonResponse([{ id: 'pd_2', is_usable: true }]));
    vi.stubGlobal('fetch', fetchMock);

    const scoped = await listPayoutDestinations('acct_1', SANDBOX_ENV);
    expect(scoped).toEqual([{ id: 'pd_1', is_usable: true, is_default: true }]);
    const first = lastFetchCall(fetchMock);
    expect(first.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/payouts/destinations?limit=100`);
    expect(first.headers['X-Account-Id']).toBe('acct_1');

    const platform = await listPayoutDestinations(undefined, SANDBOX_ENV);
    expect(platform).toEqual([{ id: 'pd_2', is_usable: true }]);
    const second = lastFetchCall(fetchMock);
    expect(second.headers['X-Account-Id']).toBeUndefined();
  });

  it('creates a full refund without amount and a partial refund with a decimal amount', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ refund_id: 'ref_1', status: 'processing' }));
    vi.stubGlobal('fetch', fetchMock);

    await createRefund({ chargeId: 'ch_1', reference: 'refund-order-1', idempotencyKey: 'refund-1' }, SANDBOX_ENV);
    let call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/refunds`);
    expect(call.headers['Idempotency-Key']).toBe('refund-1');
    expect(call.body).toEqual({
      charge_id: 'ch_1',
      reference: 'refund-order-1',
      idempotency_key: 'refund-1',
    });
    expect(call.body.amount).toBeUndefined();

    await createRefund(
      { chargeId: 'ch_1', reference: 'refund-order-1-part', amountMinor: 1_250, reason: 'Partial refund' },
      SANDBOX_ENV,
    );
    call = lastFetchCall(fetchMock);
    expect(call.headers['Idempotency-Key']).toBe('refund-order-1-part');
    expect(call.body).toEqual({
      charge_id: 'ch_1',
      reference: 'refund-order-1-part',
      amount: '12.50',
      reason: 'Partial refund',
    });
  });

  it('moves money between the platform and a connected account', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ id: 'tr_1', status: 'pending', amount: '50.00', currency: 'NGN' }));
    vi.stubGlobal('fetch', fetchMock);

    await createTransfer(
      {
        destination: 'self',
        amountMinor: 5_000,
        currency: 'NGN',
        reference: 'topup-1',
        metadata: { reason: 'payout_shortfall' },
        accountId: 'acct_1',
        idempotencyKey: 'topup-payout-1',
      },
      SANDBOX_ENV,
    );

    const call = lastFetchCall(fetchMock);
    expect(call.url).toBe(`${BACHS_SANDBOX_API_BASE}/v1/transfers`);
    expect(call.headers['X-Account-Id']).toBe('acct_1');
    expect(call.headers['Idempotency-Key']).toBe('topup-payout-1');
    expect(call.body).toEqual({
      destination: 'self',
      amount: '50.00',
      currency: 'NGN',
      reference: 'topup-1',
      metadata: { reason: 'payout_shortfall' },
    });
  });
});

describe('bachs webhook signatures', () => {
  const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'checkout.completed' }));
  const now = 1_800_000_000;

  it('verifies a V2 signature with one or several v1 entries', () => {
    const hex = signV2('whsec_bachs', now, body);
    const env = { ...SANDBOX_ENV, BACHS_WEBHOOK_SECRET: 'whsec_old,whsec_bachs' } as NodeJS.ProcessEnv;

    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex}` }, env, now)).toBe('v2');
    // Rotation delivers signatures for both secrets; either match is accepted.
    const other = signV2('whsec_old', now, body);
    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex},v1=${other}` }, env, now)).toBe('v2');
  });

  it('rejects a tampered body or wrong secret', () => {
    const hex = signV2('whsec_bachs', now, body);
    expect(
      verifyWebhookSignature(Buffer.from('{"id":"evt_1"}'), { signatureV2: `t=${now},v1=${hex}` }, SANDBOX_ENV, now),
    ).toBeNull();
    const wrongSecretHex = signV2('whsec_other', now, body);
    expect(
      verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${wrongSecretHex}` }, SANDBOX_ENV, now),
    ).toBeNull();
  });

  it('rejects stale or future timestamps beyond the five-minute tolerance', () => {
    const hex = signV2('whsec_bachs', now, body);
    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex}` }, SANDBOX_ENV, now + 300)).toBe('v2');
    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex}` }, SANDBOX_ENV, now + 301)).toBeNull();
    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex}` }, SANDBOX_ENV, now - 301)).toBeNull();
  });

  it('never downgrades a present-but-invalid V2 header to the legacy signature', () => {
    const legacy = signV2('whsec_bachs', now, body);
    expect(
      verifyWebhookSignature(
        body,
        { signatureV2: `t=${now},v1=${'0'.repeat(64)}`, signature: legacy, timestamp: String(now) },
        SANDBOX_ENV,
        now,
      ),
    ).toBeNull();
  });

  it('rejects malformed V2 headers', () => {
    const hex = signV2('whsec_bachs', now, body);
    for (const header of [
      `v1=${hex}`,
      `t=abc,v1=${hex}`,
      `t=${now}`,
      `t=${now},t=${now},v1=${hex}`,
      `t=${now},v1=not-hex`,
      `t=${now},v1=${hex.slice(0, 63)}`,
    ]) {
      expect(verifyWebhookSignature(body, { signatureV2: header }, SANDBOX_ENV, now)).toBeNull();
    }
  });

  it('accepts the legacy signature pair only when V2 is absent', () => {
    const hex = signV2('whsec_bachs', now, body);
    expect(
      verifyWebhookSignature(body, { signature: hex, timestamp: String(now) }, SANDBOX_ENV, now),
    ).toBe('legacy');
    expect(
      verifyWebhookSignature(body, { signature: hex, timestamp: String(now - 301) }, SANDBOX_ENV, now),
    ).toBeNull();
    expect(verifyWebhookSignature(body, { signature: hex }, SANDBOX_ENV, now)).toBeNull();
    expect(
      verifyWebhookSignature(body, { signature: 'not-hex', timestamp: String(now) }, SANDBOX_ENV, now),
    ).toBeNull();
  });

  it('refuses everything when no webhook secret is configured', () => {
    const hex = signV2('whsec_bachs', now, body);
    const env = { BACHS_API_KEY: 'sk_sandbox_test' } as NodeJS.ProcessEnv;
    expect(verifyWebhookSignature(body, { signatureV2: `t=${now},v1=${hex}` }, env, now)).toBeNull();
    expect(verifyWebhookSignature(body, { signature: hex, timestamp: String(now) }, env, now)).toBeNull();
  });
});
