import { describe, expect, it } from 'vitest';
import {
  assertProviderSupportsCurrency,
  bachsResultFromSession,
  defaultPaymentProvider,
  getProviderInfo,
  providersForCurrency,
  resolvePaymentProvider,
} from '../api/_lib/paymentProviders.js';
import { ProviderConfigError, ProviderUnavailableError } from '../api/_lib/paymentErrors.js';

const env = {
  STRIPE_SECRET_KEY: 'sk_test_stripe',
  PAYSTACK_SECRET_KEY: 'sk_test_paystack',
  PAYSTACK_CURRENCIES: 'NGN',
  PAYMENT_PROVIDER: 'stripe',
} as NodeJS.ProcessEnv;

const bachsEnv = {
  STRIPE_SECRET_KEY: 'sk_test_stripe',
  PAYSTACK_SECRET_KEY: 'sk_test_paystack',
  PAYSTACK_CURRENCIES: 'NGN,USD',
  BACHS_API_KEY: 'sk_sandbox_test',
} as NodeJS.ProcessEnv;

describe('payment provider resolution', () => {
  it('resolves the Stripe default to Paystack while Stripe is coming soon', () => {
    expect(defaultPaymentProvider(env)).toBe('paystack');
    expect(defaultPaymentProvider({ ...env, PAYMENT_PROVIDER: 'PAYSTACK' } as NodeJS.ProcessEnv)).toBe('paystack');
    expect(defaultPaymentProvider({ ...env, PAYMENT_PROVIDER: 'paystack' } as NodeJS.ProcessEnv)).toBe('paystack');
  });

  it('errors on an unknown default instead of silently falling back', () => {
    expect(() => defaultPaymentProvider({ ...env, PAYMENT_PROVIDER: 'flutterwave' } as NodeJS.ProcessEnv)).toThrow(
      ProviderConfigError,
    );
  });

  it('only offers active providers that are enabled and support the currency', () => {
    expect(providersForCurrency('NGN', env).map(p => p.id)).toEqual(['paystack']);
    // Stripe is coming soon, so USD is empty unless Paystack is approved for USD.
    expect(providersForCurrency('USD', env).map(p => p.id)).toEqual([]);
    expect(
      providersForCurrency('USD', { ...env, PAYSTACK_CURRENCIES: 'NGN,USD' } as NodeJS.ProcessEnv).map(p => p.id),
    ).toEqual(['paystack']);
  });

  it('rejects an unavailable provider override', () => {
    expect(() => resolvePaymentProvider('paystack', { ...env, PAYSTACK_SECRET_KEY: '' } as NodeJS.ProcessEnv)).toThrow(
      ProviderConfigError,
    );
    expect(() => resolvePaymentProvider('nope', env)).toThrow(ProviderUnavailableError);
  });

  it('rejects Stripe checkout while it is marked coming soon', () => {
    expect(() => resolvePaymentProvider('stripe', env)).toThrow(/coming soon/i);
    expect(() => assertProviderSupportsCurrency('stripe', 'USD', env)).toThrow(/coming soon/i);
  });

  it('rejects a provider that cannot charge the order currency', () => {
    expect(assertProviderSupportsCurrency('paystack', 'NGN', env)).toBe('NGN');
    expect(() => assertProviderSupportsCurrency('paystack', 'USD', env)).toThrow(ProviderUnavailableError);
    expect(
      assertProviderSupportsCurrency('paystack', 'USD', { ...env, PAYSTACK_CURRENCIES: 'NGN,USD' } as NodeJS.ProcessEnv),
    ).toBe('USD');
  });
});

describe('bachs provider resolution', () => {
  it('defaults to Bachs when PAYMENT_PROVIDER is unset, while honouring an explicit provider', () => {
    expect(defaultPaymentProvider(bachsEnv)).toBe('bachs');
    expect(defaultPaymentProvider({ ...bachsEnv, PAYMENT_PROVIDER: '' } as NodeJS.ProcessEnv)).toBe('bachs');
    expect(defaultPaymentProvider({ ...bachsEnv, PAYMENT_PROVIDER: 'paystack' } as NodeJS.ProcessEnv)).toBe('paystack');
    expect(defaultPaymentProvider({ ...bachsEnv, PAYMENT_PROVIDER: 'bachs' } as NodeJS.ProcessEnv)).toBe('bachs');
  });

  it('requires BACHS_API_KEY to enable Bachs and resolves it when present', () => {
    expect(getProviderInfo('bachs', env).enabled).toBe(false);
    expect(() => resolvePaymentProvider('bachs', env)).toThrow(ProviderConfigError);
    expect(() =>
      resolvePaymentProvider(undefined, { ...env, PAYMENT_PROVIDER: 'bachs' } as NodeJS.ProcessEnv),
    ).toThrow(ProviderConfigError);
    expect(resolvePaymentProvider('bachs', bachsEnv)).toBe('bachs');
    expect(
      resolvePaymentProvider(undefined, { ...bachsEnv, PAYMENT_PROVIDER: '' } as NodeJS.ProcessEnv),
    ).toBe('bachs');
    expect(getProviderInfo('bachs', bachsEnv)).toMatchObject({
      id: 'bachs',
      label: 'Bachs',
      enabled: true,
      comingSoon: false,
      currencies: ['NGN', 'USD'],
    });
  });

  it('offers only Bachs for one-time checkouts once Bachs is enabled', () => {
    expect(providersForCurrency('NGN', bachsEnv).map(p => p.id)).toEqual(['bachs']);
    expect(providersForCurrency('USD', bachsEnv).map(p => p.id)).toEqual(['bachs']);
  });

  it('falls back to Paystack when Bachs is not enabled for the currency', () => {
    const ngnOnly = { ...bachsEnv, BACHS_CURRENCIES: 'NGN' } as NodeJS.ProcessEnv;
    expect(providersForCurrency('NGN', ngnOnly).map(p => p.id)).toEqual(['bachs']);
    expect(providersForCurrency('USD', ngnOnly).map(p => p.id)).toEqual(['paystack']);
    // Neither provider approved for USD (and Stripe is coming soon) means no option at all.
    expect(
      providersForCurrency('USD', { ...ngnOnly, PAYSTACK_CURRENCIES: 'NGN' } as NodeJS.ProcessEnv),
    ).toEqual([]);
  });

  it('validates currencies against BACHS_CURRENCIES', () => {
    expect(assertProviderSupportsCurrency('bachs', 'USD', bachsEnv)).toBe('USD');
    expect(() =>
      assertProviderSupportsCurrency('bachs', 'USD', { ...bachsEnv, BACHS_CURRENCIES: 'NGN' } as NodeJS.ProcessEnv),
    ).toThrow(ProviderUnavailableError);
  });
});

describe('bachs checkout session normalisation', () => {
  const baseSession = {
    checkout_id: 'chk_1',
    status: 'open',
    amount: '5000.00',
    currency: 'NGN',
    reference: 'order-1-1',
    metadata: { orderId: '11111111-1111-4111-8111-111111111111' },
  };

  it('reads order id from metadata first, then the reference prefix', () => {
    expect(bachsResultFromSession(baseSession as any)).toMatchObject({
      reference: '11111111-1111-4111-8111-111111111111',
      status: 'pending',
      amountMinor: 500_000,
      currency: 'NGN',
    });
    const withoutMetadata = { ...baseSession, metadata: null, reference: '11111111-1111-4111-8111-111111111111-2' };
    expect(bachsResultFromSession(withoutMetadata as any).reference).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('treats a succeeded charge as paid with charge id and processing fee', () => {
    const paid = {
      ...baseSession,
      status: 'completed',
      payment_status: 'paid',
      charge: {
        payment_id: 'ch_1',
        status: 'succeeded',
        amount: '5000.00',
        currency: 'NGN',
        fees: { amount: '50.00', currency: 'NGN' },
      },
      customer_details: { email: 'buyer@example.com' },
    };
    expect(bachsResultFromSession(paid as any)).toMatchObject({
      status: 'success',
      providerTransactionId: 'ch_1',
      providerChargeId: 'ch_1',
      processingFeeMinor: 5_000,
      amountMinor: 500_000,
      customerEmail: 'buyer@example.com',
    });
  });

  it('keeps an expired or cancelled session pending so retries and late transfers can still pay', () => {
    expect(bachsResultFromSession({ ...baseSession, status: 'expired' } as any).status).toBe('pending');
    expect(bachsResultFromSession({ ...baseSession, status: 'cancelled' } as any).status).toBe('pending');
    // A failed charge on a still-open session is retryable, not terminal.
    expect(
      bachsResultFromSession({ ...baseSession, charge: { status: 'failed' } } as any).status,
    ).toBe('pending');
    // A failed charge on a completed session is terminal.
    expect(
      bachsResultFromSession({ ...baseSession, status: 'completed', charge: { status: 'failed' } } as any).status,
    ).toBe('failed');
  });

  it('ignores a processing fee reported in another currency', () => {
    const paid = {
      ...baseSession,
      status: 'completed',
      charge: {
        payment_id: 'ch_2',
        status: 'succeeded',
        fees: { amount: '1.00', currency: 'USD' },
      },
    };
    const result = bachsResultFromSession(paid as any);
    expect(result.processingFeeMinor).toBeUndefined();
  });
});
