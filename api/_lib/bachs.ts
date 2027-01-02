/**
 * Bachs provider module.
 *
 * Everything that knows about Bachs' HTTP API, decimal amounts and webhook signatures lives here.
 * The payment engine only calls the typed helpers below and never talks to api.bachs.io directly.
 *
 * Bachs amounts are always decimal strings (`"12500.00"`) at the currency's precision; Kith keeps
 * integer minor units internally and converts only at this boundary.
 *
 * Docs:
 * - https://docs.bachs.io/api-reference/payments/create-checkout-session
 * - https://docs.bachs.io/guides/checkout/elements
 * - https://docs.bachs.io/api-reference/accounts/create-an-account
 * - https://docs.bachs.io/api-reference/payouts/create-payout
 * - https://docs.bachs.io/api-reference/refunds/create-refund
 * - https://docs.bachs.io/guides/webhooks/overview
 */
import crypto from 'crypto';
import { ProviderConfigError, ProviderUnavailableError } from './paymentErrors.js';
import {
  assertMinorUnits,
  normalizeCurrency,
  toMinorUnits,
  type SupportedCurrency,
} from './money.js';

const REQUEST_TIMEOUT_MS = 20_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;

export const BACHS_SANDBOX_API_BASE = 'https://sandbox-api.bachs.io';
export const BACHS_LIVE_API_BASE = 'https://api.bachs.io';
export const BACHS_SANDBOX_CHECKOUT_ORIGIN = 'https://sandbox-checkout.bachs.io';
export const BACHS_LIVE_CHECKOUT_ORIGIN = 'https://checkout.bachs.io';

export class BachsError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

export interface BachsConfig {
  apiKey: string;
  mode: 'sandbox' | 'live';
  baseUrl: string;
  checkoutOrigin: string;
  currencies: SupportedCurrency[];
  webhookSecrets: string[];
}

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Parses a URL-ish env var, stripping trailing slashes. Rejects anything that is not http(s). */
function originValue(value: string, name: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('invalid protocol');
    return value.replace(/\/+$/, '');
  } catch {
    throw new ProviderConfigError(`Bachs is misconfigured: ${name} must be an absolute http(s) URL.`);
  }
}

export function bachsConfig(env: NodeJS.ProcessEnv = process.env): BachsConfig {
  const apiKey = envValue(env, 'BACHS_API_KEY');
  if (!apiKey) {
    throw new ProviderConfigError('Bachs is not configured: BACHS_API_KEY is missing on the server.');
  }
  if (!apiKey.startsWith('sk_sandbox_') && !apiKey.startsWith('sk_live_')) {
    throw new ProviderConfigError(
      'Bachs is misconfigured: BACHS_API_KEY must start with sk_sandbox_ or sk_live_.',
    );
  }
  const mode: 'sandbox' | 'live' = apiKey.startsWith('sk_live_') ? 'live' : 'sandbox';

  const rawBase = envValue(env, 'BACHS_API_BASE');
  const baseUrl = rawBase
    ? originValue(rawBase, 'BACHS_API_BASE')
    : mode === 'live'
      ? BACHS_LIVE_API_BASE
      : BACHS_SANDBOX_API_BASE;

  const rawCheckoutOrigin = envValue(env, 'BACHS_CHECKOUT_ORIGIN');
  const checkoutOrigin = rawCheckoutOrigin
    ? originValue(rawCheckoutOrigin, 'BACHS_CHECKOUT_ORIGIN')
    : mode === 'live'
      ? BACHS_LIVE_CHECKOUT_ORIGIN
      : BACHS_SANDBOX_CHECKOUT_ORIGIN;

  const rawCurrencies = envValue(env, 'BACHS_CURRENCIES') || 'NGN,USD';
  const currencies: SupportedCurrency[] = [];
  for (const raw of rawCurrencies.split(',')) {
    const value = raw.trim();
    if (!value) continue;
    let currency: SupportedCurrency;
    try {
      currency = normalizeCurrency(value);
    } catch {
      throw new ProviderConfigError(
        `Bachs is misconfigured: BACHS_CURRENCIES contains "${value}". Kith supports NGN and USD.`,
      );
    }
    if (!currencies.includes(currency)) currencies.push(currency);
  }
  if (currencies.length === 0) {
    throw new ProviderConfigError('Bachs is misconfigured: BACHS_CURRENCIES must list at least one currency.');
  }

  const webhookSecrets = envValue(env, 'BACHS_WEBHOOK_SECRET')
    .split(',')
    .map(secret => secret.trim())
    .filter(Boolean);

  return { apiKey, mode, baseUrl, checkoutOrigin, currencies, webhookSecrets };
}

/** Never throws: used for capability discovery in the checkout UI. */
export function bachsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!envValue(env, 'BACHS_API_KEY');
}

/** Configured currencies; invalid configuration advertises none instead of crashing the page. */
export function bachsCurrencies(env: NodeJS.ProcessEnv = process.env): SupportedCurrency[] {
  try {
    return bachsConfig(env).currencies;
  } catch {
    return [];
  }
}

/** Checkout origin for the configured key mode; safe fallback for display when unconfigured. */
export function bachsCheckoutOrigin(env: NodeJS.ProcessEnv = process.env): string {
  try {
    return bachsConfig(env).checkoutOrigin;
  } catch {
    const key = envValue(env, 'BACHS_API_KEY');
    return key.startsWith('sk_live_') ? BACHS_LIVE_CHECKOUT_ORIGIN : BACHS_SANDBOX_CHECKOUT_ORIGIN;
  }
}

// ---------------------------------------------------------------------------
// Amount conversion (integer minor units <-> Bachs decimal strings)
// ---------------------------------------------------------------------------

/** Converts integer minor units to the decimal string Bachs expects, e.g. 1250000 -> "12500.00". */
export function toAmountString(amountMinor: number): string {
  assertMinorUnits(amountMinor);
  const whole = Math.floor(amountMinor / 100);
  const fraction = amountMinor % 100;
  return `${whole}.${String(fraction).padStart(2, '0')}`;
}

/** Parses a Bachs decimal string into integer minor units. Rejects malformed/excess precision. */
export function fromAmountString(amount: unknown, currency?: string): number {
  if (typeof amount === 'string' && !amount.trim()) {
    throw new BachsError('Bachs returned an empty amount', 502);
  }
  if (typeof amount !== 'string' && typeof amount !== 'number') {
    throw new BachsError('Bachs returned an invalid amount', 502);
  }
  try {
    return toMinorUnits(typeof amount === 'string' ? amount.trim() : amount, currency);
  } catch (e) {
    throw new BachsError(e instanceof Error ? e.message : 'Bachs returned an invalid amount', 502);
  }
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

interface RequestOptions {
  body?: unknown;
  accountId?: string;
  idempotencyKey?: string;
}

async function request<T>(
  method: 'GET' | 'POST',
  path: string,
  options: RequestOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  const config = bachsConfig(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    Accept: 'application/json',
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  // Only account-scoped calls (payouts, connected-account reads) send X-Account-Id. Checkout
  // sessions for destination charges must never send it.
  if (options.accountId) headers['X-Account-Id'] = options.accountId;

  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
  } catch (e) {
    const message = e instanceof Error && e.name === 'AbortError' ? 'Bachs request timed out' : 'Bachs request failed';
    throw new BachsError(message, 0);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const message =
      (parsed && (parsed.detail || parsed.message || parsed.error)) ||
      (text ? text.slice(0, 200) : `Bachs request failed (${res.status})`);
    const code =
      parsed && typeof parsed.error_code === 'string'
        ? parsed.error_code
        : parsed && typeof parsed.code === 'string'
          ? parsed.code
          : undefined;
    throw new BachsError(typeof message === 'string' ? message : 'Bachs request failed', res.status, code);
  }
  if (parsed === null) {
    if (!text) return {} as T;
    throw new BachsError('Bachs returned an invalid response', 502);
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// Checkout sessions
// ---------------------------------------------------------------------------

export interface BachsNewCustomer {
  email: string;
  name?: string;
}

export type BachsPaymentMethodType =
  | 'USD_CARD'
  | 'NGN_CARD'
  | 'NGN_BANK_TRANSFER'
  | 'NGN_OPAY';

export interface CreateCheckoutSessionInput {
  amountMinor: number;
  currency: SupportedCurrency;
  successUrl: string;
  reference: string;
  metadata: Record<string, unknown>;
  customer?: BachsNewCustomer;
  paymentMethodTypes?: BachsPaymentMethodType[];
  /** Kith's commission on a seller sale. Sent together with `destination`. */
  platformFeeMinor?: number;
  /**
   * Destination charge to a seller's connected account. With a positive `platformFeeMinor` the
   * request sends `transfer_data: { destination }` + `platform_fee` (auditable platform fee); with
   * no fee it fixes the seller's share through `transfer_data.amount`.
   */
  destination?: { accountId: string; sellerAmountMinor?: number };
  expiresInMinutes?: number;
  cancelUrl?: string;
  idempotencyKey?: string;
}

export interface BachsCheckoutSession {
  checkout_id: string;
  status: 'open' | 'completed' | 'expired' | 'cancelled' | string;
  mode?: string;
  source_type?: string;
  amount?: string;
  currency?: string;
  reference?: string | null;
  checkout_url?: string | null;
  client_secret?: string;
  expires_at?: string;
  created_at?: string;
  platform_fee?: string | null;
  destination_amount?: string | null;
}

/**
 * Creates an embedded Elements checkout session. `pricing` locks the amount and currency on
 * Bachs' side; `client_secret` is returned to the browser only through an owner-authorized route.
 */
export async function createCheckoutSession(
  input: CreateCheckoutSessionInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsCheckoutSession> {
  const payload: Record<string, unknown> = {
    ui_mode: 'embedded',
    pricing: {
      currency: input.currency,
      amount: toAmountString(input.amountMinor),
    },
    success_url: input.successUrl,
    reference: input.reference,
    metadata: input.metadata,
  };
  if (input.cancelUrl) payload.cancel_url = input.cancelUrl;
  if (input.customer?.email) {
    payload.customer = {
      email: input.customer.email,
      ...(input.customer.name ? { name: input.customer.name } : {}),
    };
  }
  if (input.paymentMethodTypes && input.paymentMethodTypes.length > 0) {
    payload.payment_method_types = input.paymentMethodTypes;
  }
  if (input.expiresInMinutes && Number.isInteger(input.expiresInMinutes) && input.expiresInMinutes >= 1) {
    payload.expires_in_minutes = Math.min(1440, input.expiresInMinutes);
  }

  if (input.destination) {
    if (input.platformFeeMinor !== undefined && input.platformFeeMinor > 0) {
      // Exactly one split term on a destination charge: platform_fee sets Kith's cut and the
      // seller receives the rest. Never send transfer_data.amount alongside it.
      payload.platform_fee = toAmountString(input.platformFeeMinor);
      payload.transfer_data = { destination: input.destination.accountId };
    } else {
      payload.transfer_data = {
        destination: input.destination.accountId,
        amount: toAmountString(input.destination.sellerAmountMinor ?? input.amountMinor),
      };
    }
  } else if (input.platformFeeMinor !== undefined && input.platformFeeMinor > 0) {
    payload.platform_fee = toAmountString(input.platformFeeMinor);
  }

  return request<BachsCheckoutSession>('POST', '/v1/checkout-sessions', {
    body: payload,
    idempotencyKey: input.idempotencyKey,
  }, env);
}

export interface BachsCheckoutSessionCharge {
  payment_id?: string;
  status?: string;
  amount?: string;
  currency?: string;
  fee_usd?: string;
  [key: string]: unknown;
}

export interface BachsCheckoutSessionDetail extends BachsCheckoutSession {
  payment_status?: string | null;
  charge?: BachsCheckoutSessionCharge | null;
  customer?: { id?: string; email?: string; name?: string } | null;
  customer_details?: { email?: string; name?: string } | null;
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/** Retrieves a checkout session by id. Never trusts redirect/webhook fields alone. */
export async function retrieveCheckoutSession(
  checkoutId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsCheckoutSessionDetail> {
  if (!/^[A-Za-z0-9_\-]{3,128}$/.test(checkoutId)) {
    throw new BachsError('Invalid Bachs checkout id', 400);
  }
  return request<BachsCheckoutSessionDetail>(
    'GET',
    `/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`,
    {},
    env,
  );
}

// ---------------------------------------------------------------------------
// Connected accounts
// ---------------------------------------------------------------------------

export interface BachsAccount {
  id: string;
  contact_email?: string;
  display_name?: string | null;
  country?: string;
  entity_type?: string;
  is_active?: boolean;
  capabilities?: Record<string, { status?: string; requested?: boolean; reason?: string | null }>;
  requirements?: Record<string, unknown> | null;
  responsibilities?: Record<string, unknown> | null;
  dashboard?: string;
  [key: string]: unknown;
}

export interface CreateAccountInput {
  contactEmail: string;
  displayName?: string;
  country?: string;
  entityType?: 'individual' | 'company';
  idempotencyKey?: string;
}

/**
 * Creates a seller connected account for Bachs Marketplace. The platform collects losses and
 * no Bachs dashboard is given; sellers only add a payout destination through a hosted link.
 * `responsibilities.fees.collector` is intentionally omitted: the default fee bearer applies and
 * that setting is irreversible.
 */
export async function createAccount(
  input: CreateAccountInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsAccount> {
  const payload: Record<string, unknown> = {
    contact_email: input.contactEmail,
    capabilities: { payouts: { requested: true } },
    responsibilities: { losses: { collector: 'platform' } },
    dashboard: 'none',
  };
  if (input.displayName) payload.display_name = input.displayName.slice(0, 120);
  if (input.country) payload.country = input.country;
  if (input.entityType) payload.entity_type = input.entityType;
  return request<BachsAccount>('POST', '/v1/accounts', {
    body: payload,
    idempotencyKey: input.idempotencyKey,
  }, env);
}

export async function retrieveAccount(
  accountId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsAccount> {
  return request<BachsAccount>('GET', `/v1/accounts/${encodeURIComponent(accountId)}`, {}, env);
}

export interface CreateAccountLinkInput {
  type: 'payout_destination' | 'onboarding' | 'update' | 'liveness';
  refreshUrl: string;
  returnUrl: string;
}

export interface BachsAccountLink {
  id: string;
  object?: string;
  account?: string;
  type?: string;
  created?: string;
  expires_at?: string;
  url: string;
  previous_link_superseded?: boolean;
}

/** One-time hosted link (payout destination setup, onboarding, updates). */
export async function createAccountLink(
  accountId: string,
  input: CreateAccountLinkInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsAccountLink> {
  return request<BachsAccountLink>(
    'POST',
    `/v1/accounts/${encodeURIComponent(accountId)}/account-links`,
    {
      body: {
        type: input.type,
        refresh_url: input.refreshUrl,
        return_url: input.returnUrl,
      },
    },
    env,
  );
}

// ---------------------------------------------------------------------------
// Payouts, balances and transfers
// ---------------------------------------------------------------------------

export type BachsPayoutStatus = 'pending' | 'processing' | 'completed' | 'failed' | string;

export interface BachsPayout {
  id: string;
  status: BachsPayoutStatus;
  amount: string;
  currency: string;
  source_currency?: string;
  fee?: string;
  total_debited?: string;
  destination?: string | null;
  reference?: string | null;
  narration?: string | null;
  session_id?: string | null;
  failure_reason?: string | null;
  created_at?: string;
}

export interface CreatePayoutInput {
  accountId: string;
  amountMinor: number;
  currency: SupportedCurrency;
  reference: string;
  destination?: string;
  narration?: string;
  idempotencyKey?: string;
}

/** Sends money from a connected account's Bachs balance to its saved payout destination. */
export async function createPayout(
  input: CreatePayoutInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsPayout> {
  if (!input.destination) {
    throw new BachsError('A payout destination is required', 400);
  }
  const payload: Record<string, unknown> = {
    destination: input.destination,
    amount: toAmountString(input.amountMinor),
    reference: input.reference,
  };
  if (input.narration) payload.narration = input.narration.slice(0, 100);
  return request<BachsPayout>('POST', '/v1/payouts', {
    body: payload,
    accountId: input.accountId,
    idempotencyKey: input.idempotencyKey,
  }, env);
}

export async function retrievePayout(
  payoutId: string,
  accountId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsPayout> {
  return request<BachsPayout>(
    'GET',
    `/v1/payouts/${encodeURIComponent(payoutId)}`,
    { accountId },
    env,
  );
}

/** Finds payouts by our reference. Bachs returns a list holding at most one match. */
export async function listPayoutsByReference(
  reference: string,
  accountId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsPayout[]> {
  const result = await request<unknown>(
    'GET',
    `/v1/payouts?reference=${encodeURIComponent(reference)}`,
    { accountId },
    env,
  );
  if (Array.isArray(result)) return result as BachsPayout[];
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  for (const key of ['payouts', 'data', 'items', 'results']) {
    const value = record[key];
    if (Array.isArray(value)) return value as BachsPayout[];
  }
  return [];
}

export interface BachsPayoutDestination {
  id: string;
  name?: string;
  type?: string;
  currency?: string;
  status?: string;
  status_reason?: string | null;
  is_usable?: boolean;
  is_default?: boolean;
  account_number?: string | null;
  account_name?: string | null;
  bank_code?: string | null;
  bank_name?: string | null;
  [key: string]: unknown;
}

/** Lists payout destinations registered on a connected account (scoped with X-Account-Id). */
export async function listPayoutDestinations(
  accountId?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsPayoutDestination[]> {
  const result = await request<unknown>(
    'GET',
    '/v1/payouts/destinations?limit=100',
    accountId ? { accountId } : {},
    env,
  );
  if (Array.isArray(result)) return result as BachsPayoutDestination[];
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  for (const key of ['destinations', 'items', 'data', 'results']) {
    const value = record[key];
    if (Array.isArray(value)) return value as BachsPayoutDestination[];
  }
  return [];
}

export interface BachsBalance {
  currency: string;
  available_balance: string;
  pending_balance?: string;
  reserve_balance?: string;
}

export interface BachsBalancesResponse {
  account_id?: string;
  balances?: BachsBalance[];
}

/** Retrieves balances. Without `accountId`, returns the platform's own balance. */
export async function getBalances(
  accountId?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsBalancesResponse> {
  return request<BachsBalancesResponse>(
    'GET',
    '/v1/balances',
    accountId ? { accountId } : {},
    env,
  );
}

export interface CreateTransferInput {
  /** Destination account id, or `"self"` when sent with an account's X-Account-Id. */
  destination: string;
  amountMinor: number;
  currency: SupportedCurrency;
  reference?: string;
  metadata?: Record<string, unknown>;
  accountId?: string;
  idempotencyKey?: string;
}

export interface BachsTransfer {
  id?: string;
  status?: string;
  amount?: string;
  currency?: string;
  [key: string]: unknown;
}

/** Moves available money between the platform and a connected account (or back via self). */
export async function createTransfer(
  input: CreateTransferInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsTransfer> {
  return request<BachsTransfer>('POST', '/v1/transfers', {
    body: {
      destination: input.destination,
      amount: toAmountString(input.amountMinor),
      currency: input.currency,
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    },
    accountId: input.accountId,
    idempotencyKey: input.idempotencyKey,
  }, env);
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

export interface CreateRefundInput {
  chargeId: string;
  reference: string;
  amountMinor?: number;
  reason?: string;
  idempotencyKey?: string;
}

export interface BachsRefund {
  refund_id: string;
  charge_id: string;
  reference?: string | null;
  status: 'processing' | 'success' | 'failed' | string;
  requested_amount?: string;
  refunded_amount?: string | null;
  refund_fee_amount?: string | null;
  currency?: string;
  reason?: string | null;
  created_at?: string;
  updated_at?: string;
  completed_at?: string | null;
}

/** Refunds a collected charge. `amount` is omitted for a full refund. */
export async function createRefund(
  input: CreateRefundInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<BachsRefund> {
  const payload: Record<string, unknown> = {
    charge_id: input.chargeId,
    reference: input.reference,
  };
  if (input.amountMinor !== undefined) payload.amount = toAmountString(input.amountMinor);
  if (input.reason) payload.reason = input.reason.slice(0, 200);
  if (input.idempotencyKey) payload.idempotency_key = input.idempotencyKey;
  return request<BachsRefund>('POST', '/v1/refunds', {
    body: payload,
    idempotencyKey: input.idempotencyKey ?? input.reference,
  }, env);
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export interface BachsWebhookHeaders {
  signatureV2?: string | string[];
  signature?: string | string[];
  timestamp?: string | string[];
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
}

function digestMatches(expectedHex: string, candidate: string): boolean {
  if (!HEX_SHA256_RE.test(candidate)) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(candidate, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/**
 * Verifies a Bachs webhook delivery against the raw request bytes.
 *
 * Prefers `X-Bachs-Signature-V2` (`t=<unix>,v1=<hex>[,v1=<hex>...]`). Accepts the delivery when
 * any `v1` matches any active secret (secret rotation sends both). Falls back to the legacy
 * `X-Bachs-Signature` + `X-Bachs-Timestamp` headers only when V2 is absent; an invalid V2 header
 * is never downgraded. Timestamps older/newer than five minutes are rejected.
 *
 * Returns the matched scheme (`"v2"` or `"legacy"`) or null when the delivery is not authentic.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  headers: BachsWebhookHeaders,
  env: NodeJS.ProcessEnv = process.env,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string | null {
  const config = bachsConfig(env);
  if (!Buffer.isBuffer(rawBody) || config.webhookSecrets.length === 0) return null;

  const v2 = firstHeader(headers.signatureV2);
  if (v2 !== undefined && v2 !== '') {
    let timestamp: number | null = null;
    const signatures: string[] = [];
    for (const part of v2.split(',')) {
      const index = part.indexOf('=');
      if (index === -1) continue;
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (key === 't') {
        if (timestamp !== null || !/^\d+$/.test(value)) return null;
        timestamp = Number(value);
      } else if (key === 'v1') {
        if (value) signatures.push(value);
      }
    }
    if (timestamp === null || signatures.length === 0) return null;
    if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return null;

    for (const secret of config.webhookSecrets) {
      const expected = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.`)
        .update(rawBody)
        .digest('hex');
      for (const candidate of signatures) {
        if (digestMatches(expected, candidate)) return 'v2';
      }
    }
    return null;
  }

  const signature = firstHeader(headers.signature);
  const timestampRaw = firstHeader(headers.timestamp);
  if (!signature || !timestampRaw || !/^\d+$/.test(timestampRaw.trim())) return null;
  const timestamp = Number(timestampRaw.trim());
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) return null;

  for (const secret of config.webhookSecrets) {
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest('hex');
    if (digestMatches(expected, signature.trim())) return 'legacy';
  }
  return null;
}

/** Validates an explicit provider/currency request the way the other provider modules do. */
export function assertBachsSupportsCurrency(currency: string, env: NodeJS.ProcessEnv = process.env): SupportedCurrency {
  const config = bachsConfig(env);
  const code = normalizeCurrency(currency);
  if (!config.currencies.includes(code)) {
    throw new ProviderUnavailableError(
      `Bachs is not enabled for ${code}. Ask the platform operator to confirm the Bachs account can charge ${code} and add it to BACHS_CURRENCIES.`,
      'bachs',
    );
  }
  return code;
}
