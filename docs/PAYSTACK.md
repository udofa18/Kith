# Paystack payments

Kith uses one payment engine (`api/_lib/payments.ts`) for Stripe and Paystack. Paystack is an
additional collection provider, not a second order, pricing, fulfilment or ledger system.

Supported order kinds: `product`, `event_ticket`, `event_boost`, `product_boost`,
`community_membership`.

## Current mode: Paystack now, Stripe coming soon

`api/_lib/paymentProviders.ts` marks Stripe as **coming soon**. While that is true:

- Buyer checkout offers Paystack for both NGN and USD; Stripe is shown as disabled/coming soon.
- An explicit `provider: "stripe"` request returns a clear 400 instead of silently switching.
- `PAYMENT_PROVIDER` is also redirected to Paystack if it is still set to `stripe`.
- Creator payouts run on Paystack NGN transfers. Sellers add a bank account in `/studio/payouts`;
  their share is credited to the creator ledger and can be withdrawn after the hold period.
- The Stripe backend, adapters and webhooks remain in place so in-flight Stripe payments still
  fulfil and Stripe can be re-enabled by removing it from `COMING_SOON_PROVIDERS`.

## What Paystack does (and does not do)

- **Collects** buyer payments into the platform's Paystack account using hosted redirect checkout.
- **Verifies** every transaction server-side before an order is fulfilled.
- **Feeds** the existing order, commission and creator-ledger code.
- **Pays out** creator earnings as NGN transfers to a saved bank account. A Paystack transfer
  recipient is created from the resolved account name; subaccounts are not used.
- Boost and promotion prices (`event_boost`, `product_boost`) are defined in USD on the server.
  They therefore require Stripe or a Paystack merchant account approved for USD; Kith never converts
  them to naira with a hard-coded rate.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `PAYMENT_PROVIDER` | no | Deployment default: `paystack` (default while Stripe is coming soon) or `stripe`. Unknown values return 503. A `stripe` value is redirected to Paystack until Stripe is re-enabled. |
| `PAYSTACK_SECRET_KEY` | yes | `sk_test_...` or `sk_live_...`. Paystack is enabled only when this is set. |
| `PAYSTACK_PUBLIC_KEY` | no | `pk_test_...` / `pk_live_...`. Reserved for future inline checkout; not used by redirect checkout. |
| `PAYSTACK_MODE` | no | `test` or `live`. If set, it must match the secret key prefix. |
| `PAYSTACK_CURRENCIES` | no | Comma-separated currencies this merchant account may charge. Default `NGN,USD` because this account is approved for both. The database supports `NGN` and `USD`; only list what Paystack has approved. |
| `PAYSTACK_WEBHOOK_SECRET` | for current signatures | `whsec_...` signing secret(s), comma-separated during rotation. Required to verify the `Paystack-Signature` header. |
| `PAYSTACK_CALLBACK_URL` | no | Public origin used in Paystack redirect URLs when it differs from `APP_URL`. Must be an absolute http(s) URL. |
| `APP_URL` | recommended | Origin used for Stripe and fallback Paystack redirects. |

Provider selection:

1. A checkout request may include `provider` (`stripe` or `paystack`). The server validates that the
   provider is configured and can charge the order currency.
2. Without an override, `PAYMENT_PROVIDER` is used (currently Paystack; a stale `stripe` value is
   redirected to Paystack while Stripe is coming soon).
3. If the selected provider cannot charge the order currency, checkout fails with a clear error. There
   is no silent USD↔NGN conversion and no cross-provider fallback.

## Money rules

- All amounts crossing the payment boundary are integer minor units: cents for USD, kobo for NGN.
- Product prices are stored in `products.price_cents` (minor units).
- Event prices are stored in major units in Firestore and converted with `toMinorUnits` before
  creating the order; the Firestore value itself is never rewritten.
- Commission uses integer basis points (`PLATFORM_FEE_BPS`, default `1000` = 10%).
- Historical prices, currencies and ledger entries are never recalculated.

## Checkout flow

1. The browser calls `POST /api/payments/checkout-options` with `{ kind, targetId, tierId? }`.
   The server prices the target from Postgres/Firestore and returns:
   `{ currency, amountMinor, free, providers, comingSoonProviders, sellerReady, ... }`.
   Only active providers appear in `providers`; Stripe appears in `comingSoonProviders`.
2. The browser calls `POST /api/payments/checkout` with the chosen `provider`. The amount and currency
   in the request are ignored; the server reprices.
3. For Paystack the server inserts a normal `orders` row with `provider = 'paystack'`, then calls
   `POST https://api.paystack.co/transaction/initialize` with:
   - `reference` = the internal order id
   - `amount` = integer minor units
   - `currency` = the order currency
   - `callback_url` = the app return URL
   - stringified `metadata` containing `orderId`, `kind`, `targetId`, `buyerId`, `provider`
4. The buyer completes payment on Paystack and returns to the app with `?order=<id>&provider=paystack`.
   The app polls `GET /api/payments/order?id=<id>`.
5. The status poll verifies the transaction with Paystack (`GET /transaction/verify/<orderId>`) and
   calls the same `fulfilOrder` function used by webhooks.
6. `fulfilOrder` checks provider, reference, order metadata, buyer, amount and currency against the
   database row before atomically claiming the order (`status: pending → paid`). Only then does
   `grantOrder` create the entitlement/registration/boost and credit the creator ledger.

A redirect alone never grants access. A webhook body alone never grants access either: the handler
always re-verifies with Paystack.

## Community memberships

Communities can charge a real joining fee instead of XP. The fee lives on the community as
`fee: { amount, currency: 'xp' | 'ngn', interval: 'once' | 'month' }`; legacy `isPaid`/`price`
communities are treated as one-time XP fees. Older `usd` fees are read as naira so they keep using
the card path, but the owner should review the amount in community settings.

- **XP fees** stay on the legacy client-side XP transfer path. They never touch Paystack.
- **Naira fees** are `community_membership` orders priced by the server. The browser never sends the
  amount. `priceCommunityMembership` rejects XP fees, the owner, banned members, and members whose
  paid access is still active; a lapsed monthly member can check out again.
- **One-time naira fees** use a normal Paystack transaction. The membership is granted only after
  `charge.success` (or the status poll) verifies the payment.
- **Monthly fees** create/reuse a Paystack Plan (`POST /plan`) keyed by community, currency and
  amount, then initialize the transaction with `plan`. A pending `community_subscriptions` row is
  written before the redirect so `subscription.create` can be matched by plan code and customer
  email.

Approval-gated paid communities approve the request first; approving does **not** create the
membership, move XP or charge the applicant. The applicant opens the community again and pays.
Free and XP communities keep the old behaviour (membership and XP transfer happen on approval).
Directly joined paid communities pay before membership. The server enforces this too: pricing a card
membership for a private/approval-gated community requires the caller's join request to be
`approved`, so checkout cannot be used to skip review.

Membership grants are idempotent per order id and stored on the Firestore member document
(`paymentInterval`, `feeCurrency`, `feeAmount`, `membershipExpiresAt`, `subscriptionStatus`,
`providerSubscriptionId`, `lastOrderId`). Monthly renewals extend from the later of now and the
current expiry, so a delayed webhook never shortens access.

Access is enforced by Firestore rules through `membershipExpiresAtMs`, a millisecond mirror of
`membershipExpiresAt` (rules cannot parse an ISO string). When the paid period ends, channels lock
but the community stays visible for `MEMBERSHIP_GRACE_DAYS` (default 3). The nightly job then removes
the member document, which ends access entirely until they pay again.

Cancelling has two modes: `period_end` (default) stops future charges and keeps the period already
paid for; `now` stops charges and removes access immediately. Buyers manage both from `/billing`,
which also lists every membership payment with the period it covered and a printable receipt. The
owner sees the same payments, with member, date/time and reference, under Community settings →
Paid subscriptions.

### Subscription lifecycle

Paystack sends subscription events to the same webhook. Each is persisted in `payment_events` and
handled idempotently:

| Event | Effect |
| --- | --- |
| `subscription.create` | Links the Paystack subscription code/token to the pending row and marks the member active. |
| `invoice.update` (paid, success) | Re-verifies the renewal transaction with Paystack, creates a new paid `community_membership` order, credits the creator ledger and extends membership. The initial payment is recognised by its internal order reference and never credited twice. |
| `invoice.payment_failed` | Marks the subscription `attention`. The paid period is over, so the member enters grace; a successful retry (including a provider retry) re-grants access, otherwise the nightly job removes them when grace ends. |
| `subscription.not_renew` | Records `non-renewing`; access continues until the paid period ends. |
| `subscription.disable` | Marks the subscription `non-renewing` while paid time remains, otherwise `cancelled`/`completed`. Access is never cut short. |

Renewal amounts are checked against the subscription row after verification; a mismatched amount or
customer email fails the event and leaves the order unpaid. Starting a new subscription disables the
old Paystack subscription best-effort, so a member is not billed twice. Membership writes always
come from the server and bypass Firestore client rules.

Leaving a community with an active monthly membership calls `POST /api/payments/cancel-membership`
before the member document is removed. The server disables the Paystack subscription, marks the row
`cancelled` and removes the member document. If the subscription cannot be stopped, the leave is
refused so nobody is left paying for access they no longer have. The endpoint also removes the
member document when called directly, so it cannot be used to keep paid access while stopping
billing.

## Creator dashboard and buyer billing

Naira is the headline currency because Paystack is the active provider:

- `GET /api/payments/balance` returns every currency in `balances` and picks the headline
  `currency` as NGN when it exists, then USD, then the first currency with a balance. The old
  hard-coded USD headline is gone.
- `src/pages/studio/StudioOverview.tsx` totals one currency at a time from the studio order data, so
  the revenue stat and chart include **products, community memberships, event tickets and boosts**.
  Orders without `order_items` (memberships, tickets) used to be invisible to the product-only
  query. It uses NGN when the creator has any NGN sales and falls back to USD otherwise; naira and
  dollars are never silently added together. The revenue stat, chart subtitle, tooltip and axis all
  use the selected currency.
- `src/pages/studio/StudioPayouts.tsx` is always naira-first. The available, on-hold and lifetime
  cards read the NGN ledger row even when older USD earnings exist; any dollar balance stays under
  “Other balances” and is never added to the naira totals.
- The dashboard **Billing** tab calls `GET /api/payments/community/billing` and lists each
  community membership (state, price, last payment, period end/next charge) plus every
  `community_membership` payment with a link to its receipt. `/billing` remains the full page for
  cancellation and printable receipts, and the settings billing section links to it.
- New listings default to NGN in both the upload flow and the product editor. USD checkout is
  paused, so a naira listing cannot switch to USD; an older dollar listing can be switched back to
  naira. Changing currency never converts the entered number.

## Payouts

Creator withdrawals go through Paystack naira transfers:

- `POST /api/payments/payout-account` resolves the account number with Paystack (`/bank/resolve`),
  creates a transfer recipient, and stores `provider = 'paystack'`,
  `transfer_recipient_code`, `account_name` and `account_last4` on `creator_accounts`.
- `POST /api/payments/withdraw` reserves the amount with the `request_creator_payout` RPC, then calls
  `POST /transfer` with the payout UUID as the reference. The minimum NGN withdrawal is ₦1,000.
- `GET /api/payments/balance` returns `payoutAccount.ready` only when a Paystack recipient exists, and
  `withdrawableCurrencies` lists NGN.
- Transfers in `pending`/`otp` stay reserved. `transfer.success` settles the payout;
  `transfer.failed`/`transfer.reversed` release it back to the creator balance.
- `/api/payments/banks` returns only active, transfer-capable NGN institutions.
- Set `PAYOUTS_COMING_SOON=true` to pause new withdrawals without hiding balances, history or payout
  setup. It is off by default, so payouts are live wherever the Paystack secret key is configured.

## Webhooks

Configure the Paystack dashboard webhook URL as:

```
https://<your-domain>/api/payments/paystack-webhook
```

Both signature schemes are supported:

- **Current:** `Paystack-Signature: t=<unix>,v1=<whk_...>:<hex>[,v1=...]`.
  HMAC-SHA512 is computed over `<unix>.<raw body>` with each `whsec_...` secret. Timestamps outside
  ±300 seconds are rejected.
- **Legacy:** `x-paystack-signature`, HMAC-SHA512 over the raw body with `PAYSTACK_SECRET_KEY`.

If the current header is present, only that header is trusted. The server does not fall back to the
legacy header for the same request, which prevents downgrade attacks.

Signature verification uses the **raw request body**. Vercel (`bodyParser: false`) and the local
Express server (`express.raw`) both preserve it. Never re-stringify parsed JSON before verifying.

Set `PAYSTACK_WEBHOOK_SECRET` to the `whsec_...` signing secret shown in the Paystack dashboard
(comma-separate several values while rotating). Set `CRON_SECRET` too: `vercel.json` runs
`/api/payments/community/reconcile` daily at 03:00 and Vercel sends that secret as a bearer token.
Without it the endpoint refuses to run in production. `MEMBERSHIP_GRACE_DAYS` (default 3) controls
how long a lapsed member keeps read-only community access.

Handler behaviour:

- Every event is stored in `payment_events` keyed by `paystack:<event>:<event identifier>`. The
  identifier prefers the transaction/invoice/subscription/plan id, then the reference, and finally a
  hash of the raw body, so retries dedupe instead of overwriting unrelated events.
- `charge.success` fulfils orders. Subscription events drive community memberships (see the table
  above). `refund.processed` settles a creator refund, `refund.failed` releases the reserved creator
  share and restores the buyer's entitlement, and `transfer.success`/`transfer.failed`/
  `transfer.reversed` settle or reverse a payout. Unknown events are stored for audit only.
- Fulfilment is idempotent. Repeated, delayed and out-of-order events are safe:
  - a paid order is never granted twice (unique indexes and existence checks)
  - a later failure event cannot downgrade a paid order
  - webhooks and the status poll can run concurrently
- Processing errors mark `payment_events.processing_error` and return HTTP 500 so Paystack retries.
  Successful / duplicate deliveries return 200 promptly.

## Database

Apply `supabase/migrations/20261110000000_paystack_provider.sql`. It adds the webhook audit columns
(`payload`, `provider_reference`, `order_id`, `processed_at`, `processing_error`) and indexes used by
reconciliation. It does not modify existing orders, products, prices or ledger rows.

Community memberships also require
`supabase/migrations/20261110000001_community_memberships.sql`. It widens the `orders.kind` check to
include `community_membership` and creates:

- `community_subscription_plans` — one Paystack plan per community/currency/amount
- `community_subscriptions` — one row per `(community_id, member_id)`, holding the Paystack plan and
  subscription codes, status, amount/currency and the last invoice/order

The second migration is required before enabling a monthly fee. Without it, monthly checkout fails
when it tries to save the plan; one-time and XP fees are unaffected.

Creator Studio reads and payouts also require `20261123000000_marketplace_phase0.sql` (creator
order/item read policies and product ownership) and `20261127000000_creator_studio.sql`
(`creator_storefronts`, `order_refunds`, the refund RPCs and
`creator_accounts.transfer_recipient_code`). Apply both before opening `/studio/payouts`.

Deploy order: apply both migrations before or together with the code. If the code goes out first, the
webhook audit write falls back to the original `id/provider/type` row instead of failing, so Stripe
fulfilment and the order-status poll keep working until the columns exist.

Useful operator queries:

```sql
-- Events stored but not successfully processed
SELECT id, provider, type, received_at, processing_error
FROM payment_events
WHERE processed_at IS NULL
ORDER BY received_at DESC;

-- Orders for one Paystack transaction
SELECT id, status, currency, total_cents, paid_at, metadata
FROM orders
WHERE provider = 'paystack' AND metadata->>'providerReference' = '<reference>';
```

## Testing

`npm test` runs Vitest. Tests use mocked Paystack/Stripe clients and cover:

- currency parsing and integer minor-unit conversion
- fees and the 7-day ledger hold
- provider resolution and currency capability checks
- current and legacy webhook signatures, tolerance and tampering
- fulfilment validation (status, reference, buyer, amount, currency)
- idempotent fulfilment and duplicate webhook handling
- community fee parsing (XP/NGN/month/legacy) and pricing rejection rules
- one-time and monthly community checkout, Paystack plans and pending subscriptions

Run `npm run lint` (TypeScript) after changes.

## Not implemented yet

- Paystack disputes. `charge.dispute.*` events are stored for audit but do not change order state.
- Paystack subaccounts. Payouts use transfer recipients instead.
- Paystack inline JS. Checkout uses the hosted redirect flow.
- Refund/credit handling when a community subscription is cancelled mid-period. Cancelling (on leave)
  stops future charges; admins removing a member should ask them to leave first so billing stops.
