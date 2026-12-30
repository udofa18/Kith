# Bachs payment replacement — structure (proposal)

Status: **design only, no code yet.**
Branch: `feat/bachs-payment-replacement`
Sources: <https://docs.bachs.io> (llms.txt index, concepts, Connect, checkout, Elements, webhooks, fees, balances, subscriptions, virtual accounts, portal, idempotency).

This document maps Kith's existing payment model (see `docs/PAYSTACK.md`) onto Bachs. It covers
**users, user wallets, money flow, platform fees and payment UI**, plus the gaps in Bachs that Kith
has to design around.

---

## 0. Decisions up front

| # | Decision | Recommendation | Why |
| - | - | - | - |
| D1 | Bachs Connect setup | **Marketplace**: Kith takes the customer's payment, pays sellers their share; platform is responsible for losses | Closest to today's Paystack model. Sellers only add a bank account on one Bachs page. |
| D2 | How the seller share moves | **Destination charge** at checkout (`transfer_data` or `platform_fee`) | Money lands in the seller's connected account when the payment settles; one sale = one split, no second transfer to lose track of. |
| D3 | Who pays Bachs processing fee | **Kith** (default for destination charges), reviewed per currency | On a destination charge Bachs takes its fee from the platform balance, out of Kith's commission. |
| D4 | Who pays the ₦50 payout fee | **TBD** — creator (default) or Kith (`responsibilities.fees.collector = platform`, fixed at account creation) | Cannot be changed after a connected account is created. Decide before opening accounts. |
| D5 | Checkout UI for v1 | **Hosted redirect** (`checkout_url`) for parity with Paystack; **overlay** (`bachs.js`) next; **Elements** only if Kith wants a custom embedded form | Redirect is the smallest change to the existing flow; overlay keeps users in-app. |
| D6 | Subscriptions | **Do not cut over monthly NGN memberships yet** | Bachs subscriptions bill **USD cards only** today. NGN monthly memberships stay on Paystack until Bachs supports NGN recurring (or Kith reprices in USD, which must be a product decision, never a silent conversion). |
| D7 | Money format at the boundary | Kith keeps integer minor units internally; the Bachs adapter converts to/from **decimal strings** | Bachs money is always a decimal string + ISO 4217 currency, never minor units. No floats anywhere. |
| D8 | Source of truth | **Bachs webhooks** for payment/payout state; **Kith ledger** for "what we owe whom" (hold, withdrawable, refunds); reconcile both daily | Redirects and browser events are never fulfilment signals. |

### Consequence of D1/D2

With destination charges the seller's share is **not** held on the platform balance. It sits in the
seller's connected account and becomes available when the payment settles (NGN immediately; USD card
2 days, weekend → Monday, at 09:00 UTC).

Kith's **7-day hold** therefore becomes an **application-level gate on withdrawal**: Bachs does not
run a "payout 7 days after sale" schedule, so Kith creates payouts manually (`POST /v1/payouts` with
`X-Account-Id`) when the creator requests a withdrawal and Kith's ledger says it is withdrawable.
Connected accounts are opened with `dashboard: "none"`, so only Kith can trigger their payouts.

Alternative if a legal/compliance review says Kith must not let creator money sit in creator-owned
accounts before the hold ends: keep the charge unsplit on the platform balance and send the share
with `POST /v1/transfers` after the hold (Bachs "separate charges and transfers"). That preserves the
current ledger shape exactly but requires Kith to hold other people's money temporarily and to keep
automatic payouts on the platform NGN balance switched off. Pick one before Phase 1 and do not mix.

---

## 1. Users

Bachs has three distinct "user" objects. Kith already has its own user model (auth + Firestore
profiles + Supabase). Nothing about Kith accounts changes; we add mappings.

### 1.1 Kith platform account (the business)

- Kith's own Bachs organisation (`acct_…`), created once at signup.
- Holds the platform balance (USD always; NGN once enabled in Settings → Payout destinations and
  currencies), the API keys (`sk_sandbox_…` / `sk_live_…`), the webhook endpoint and the products
  catalog.
- Must be verified for live mode. Keys are environment-specific: sandbox keys only work against
  `https://sandbox-api.bachs.io`, live keys only against `https://api.bachs.io`. Going live is a key
  swap, not a code change.

### 1.2 Buyer → Bachs customer (`cust_…`)

| Choice | When | Notes |
| - | - | - |
| Pass `customer: { email, name }` on every one-time checkout | Default | Bachs creates or matches by email. Store `customer_details` from the webhook on the order. |
| `customer_creation: "if_required"` (default) | One-time purchases | Guest buyer is **not** added to the customer directory and cannot be matched to an existing customer by typing their email — safer. |
| `customer_creation: "always"` | Only if Kith wants every buyer in the Bachs directory | Email matching is on the unverified email alone: anyone who knows a customer's email can attach a purchase to that customer. |
| `customer: { customer_id: cust_… }` | Repeat billing, portal, saved cards | Needed for subscriptions and customer portal sessions. |

- **Subscriptions always require a customer** (to hold the renewal card); guest checkout is refused
  for recurring products.
- Optional `billing_customers` mapping table: `(user_id, bachs_customer_id, email, livemode)`.
- Everything else about buyer identity, entitlements and auth stays in Kith.

### 1.3 Creator / seller → Connected account (`acct_…`)

One connected account per creator who can sell or receive payouts. Created through
`POST /v1/accounts` with an `Idempotency-Key` tied to the Kith user (`creator-account-<userId>`).

| Field | Value | Why |
| - | - | - |
| `contact_email` | The creator's own email | Bachs refuses Kith's own address or one on Kith's domain. |
| `display_name` | Storefront / display name | Shown as the account name. |
| `first_name`, `last_name` | Creator's legal name | Names the person behind the account. |
| `country` | `NG` (or creator's country) | Decides which banks can be paid to. |
| `entity_type` | `individual` or `company` | Creator vs registered business. |
| `capabilities` | `{ "payouts": { "requested": true } }` | Marketplace seller only receives from Kith and pays out — owes no extra details. `platform_transfers` comes with it. |
| `responsibilities.losses.collector` | `"platform"` | Required for payout-only accounts; Kith answers for negative balances. |
| `dashboard` | `"none"` | Creator sees earnings in Kith Studio, not in a Bachs dashboard. |
| `responsibilities.fees.collector` | omit (creator pays own ₦50 payout fee) **or** `"platform"` (Kith pays) | D4 — fixed for the life of the account. |

- `entity_type: company` sellers may owe more details/requirements; track `requirements` and
  `capabilities.payouts.status` from `account.updated` / `capability.updated` webhooks.
- **Never** send `X-Account-Id` on a destination-charge checkout (it makes the sale the seller's and
  is refused with `CONTRADICTORY_CHARGE_TYPE`).
- Mixing setups is allowed per account, but an account keeps its setup for life.

### 1.4 Creator bank onboarding

- Replace Paystack `/bank/resolve` + transfer recipient with a **payout destination link**:
  `POST /v1/accounts/{acct}/account-links` with `type: "payout_destination"`, `refresh_url`,
  `return_url`.
- Link is single-use and expires in minutes: create it **when the creator taps "Add your bank"** and
  redirect immediately. Never email it.
- Success is `payout_destination.approved` (webhook) — **not** the return to `return_url`.
- Later, Kith may also save the bank itself through the API (`POST /v1/payouts/destinations` with
  `X-Account-Id`) since it controls the account and has no dashboard. Not needed for v1.
- A destination is usable the moment it is saved.

### 1.5 Mapping tables (structure)

```
payment_accounts          -- one row per creator connected account
  user_id (PK), provider='bachs', livemode,
  bachs_account_id (acct_…, unique per livemode),
  status (pending|active|restricted|rejected),
  payouts_status (none|pending|active|restricted),
  default_destination_id, destination_last4, bank_name,
  fees_collector (bachs|platform),
  created_at, updated_at

billing_customers         -- optional buyer → Bachs customer
  user_id, bachs_customer_id (cust_…), email, livemode
```

Existing `creator_accounts` keeps display data and can be superseded by / merged with
`payment_accounts` when code work starts.

---

## 2. Wallets

There are **three wallet contexts**. Only two are real money balances at Bachs; the Kith ledger is a
projection used for product rules and reporting.

### 2.1 Platform wallet (Kith's own Bachs balance)

- Per-currency Bachs balance: **available / pending / reserve** (`GET /v1/balances`).
- Holds: Kith commission, boost revenue (`event_boost`, `product_boost`), and any unsplit charge
  until it is transferred.
- Currency set: **USD always held; NGN must be enabled** on the Bachs account. NGN cannot be
  assumed.
- Refunds, lost disputes and dispute fees leave this balance (Kith is the merchant of record).
- Treasury rule: refunds are refused with `INSUFFICIENT_BALANCE` when the platform available balance
  cannot cover them, so keep a buffer (do not sweep the platform balance to zero).

### 2.2 Creator wallet (one connected-account balance per creator)

- Same three buckets at Bachs: `available_balance`, `pending_balance`, `reserve_balance`
  (`GET /v1/balances` with `X-Account-Id`). USD always present, NGN once it has activity.
- Destination-charge share lands here **when the payment settles** (`transfer.created`,
  `kind: "payout"`, `source_charge_id` = the customer's charge). For a `platform_fee` split the
  transfer carries the gross and the platform fee is a separate `pf_…` record, so the account's net is
  gross minus fee; for a `transfer_data.amount` split the transfer carries exactly the seller share.
- Payouts leave from here: `POST /v1/payouts` with `X-Account-Id`, destination = saved bank
  destination, `amount` = what arrives, fee on top (manual payout), status
  `pending → processing → completed | failed`. Failure returns amount (and fee) to the balance.
- First-payout review: **never held** for an account that only receives money from Kith (the
  marketplace setup), so creators are not blocked by the $300 review.
- A balance below zero in any currency blocks every transfer and payout for that account; with
  `losses.collector = platform`, Bachs pulls the missing amount from Kith's balance to bring the
  creator back to zero.

### 2.3 Buyer wallet

- **None by default.** Buyers pay per order; Kith does not hold buyer stored value, so there is no
  buyer ledger. (Bachs virtual accounts are the building block if Kith ever wants buyer top-ups /
  credits — each deposit becomes a payment, matched by sender account or narration. Out of scope for
  v1.)

### 2.4 Kith ledger (product source of truth for "what we owe whom")

Keep the existing creator ledger concept (`creator_balances` / ledger entries) as **double-entry,
integer minor units, append-only**. Bachs is authoritative for cash; the ledger is authoritative for
Kith's rules (7-day hold, withdrawal reservation, refund clawback, reporting).

```
wallet_accounts        owner_type (platform|user), owner_id, currency
wallet_entries         id, wallet_account_id, currency, amount_minor (signed),
                       kind, order_id, provider_ref, created_at, idempotency_key
                       kinds: sale_seller_share, platform_fee,
                              bachs_processing_fee (reporting, paid by platform),
                              refund_seller_clawback, refund_platform_cost,
                              dispute_debit, dispute_fee,
                              payout_reserve, payout_settled, payout_released,
                              payout_fee, adjustment
wallet_balances        materialized view: available_minor, held_minor, pending_minor
```

States a creator balance passes through:

| Kith state | Meaning | Where the money really is |
| - | - | - |
| `pending_settlement` | Order paid, Bachs hasn't settled it yet (USD card: up to 2 days, weekend → Monday) | Bachs `pending_balance` (or not yet moved) |
| `held` | Settled but inside Kith's 7-day hold (`PAYOUT_HOLD_DAYS`) | Creator's Bachs `available_balance`, gated by Kith |
| `withdrawable` | Hold elapsed; withdrawable on request | Creator's Bachs `available_balance` |
| `reserved` | Withdrawal requested; payout in `pending`/`processing` | Debited from creator balance, in flight |
| `negative` | Refund/dispute exceeded the creator's balance; Kith covers it | Bachs `negative_balance` transfer from platform |

Rule: a creator can only be `withdrawable` when **both** Bachs has settled the funds (checked via
webhook/`GET /v1/balances`) **and** Kith's hold has elapsed. Never let Kith's ledger run ahead of
Bachs settlement — that is how Paystack's "credit on fulfilment, hold 7 days" maps onto Bachs'
"share arrives on settlement" (NGN immediate, USD up to 2 days).

Reconciliation: nightly job compares per-account Kith ledger totals to `GET /v1/balances`
(`available + pending + reserve`) for the platform and each active connected account; mismatches go
to an ops queue.

---

## 3. Money flow

### 3.1 Objects at Bachs

| Object | ID | Purpose |
| - | - | - |
| Product | `prod_…` | Catalog item (optional for Kith if `pricing` is used) |
| Checkout session | `chk_…` | Price + customer + `checkout_url` (hosted/overlay) or `client_secret` (embedded) |
| Charge / payment | `ch_…` | The actual attempt; needed for refunds and disputes |
| Transfer | `tr_…` | Move available money between platform and connected account (`kind`: `manual`, `payout`, `negative_balance`) |
| Platform fee | `pf_…` | Record of Kith's cut on a split charge |
| Payout | withdrawal id | Money out to a bank/wallet |
| Refund | `rfnd_…` | Refund of a charge |
| Subscription / invoice | `sub_…` / `inv_…` | Recurring billing |

### 3.2 One-time sale (product, ticket, boost, one-time membership)

1. **Price on the server.** Browser calls `POST /api/payments/checkout-options` → server prices
   from Postgres/Firestore and returns currency, amount, and available payment corridors. The client
   never sends an amount.
2. **Create checkout session** (`POST /v1/checkout-sessions`, `Idempotency-Key: checkout-<orderId>`):
   - `pricing: { currency, amount: "10000.00" }` (decimal string) — or `product_cart` with a Kith
     product id if the catalog is mirrored into Bachs. Using `pricing` first avoids syncing the
     catalog.
   - `customer: { email, name }`, `reference: <kith order id>` (unique per org **forever**, ≤128
     chars, cannot be reused while an open session with it exists), `metadata: { orderId, kind,
     targetId, buyerId }` (≤20 key/value, ≤10 KB).
   - `success_url`, `cancel_url` — must be public http(s); **localhost is refused even in sandbox**
     → use a tunnel for local testing.
   - `payment_method_types` — restrict to the corridors Kith wants (see §3.5).
   - Split rules:
     - **Seller sale**: `transfer_data: { destination: acct_seller, amount: "<seller share>" }`
       **or** `platform_fee: "<Kith commission>"`. Send exactly one, never both. The other side is
       the rest.
     - **Platform-only sale** (boosts): no `transfer_data`, no `platform_fee` — everything stays on
       the platform balance.
     - A destination charge needs either `platform_fee` or `transfer_data.amount`, each > 0 and <
       gross, rounded half-up to currency precision. A value that rounds to zero is refused.
   - Kith inserts the order row first (`provider = 'bachs'`, status `pending`, `provider_checkout_id`
     = `chk_…`) then calls Bachs. Store the checkout id before redirecting.
3. **Buyer pays** on `checkout_url` (hosted or overlay). Methods are chosen by Bachs from the
   corridors enabled on the account and the session currency.
4. **Result arrives twice, unordered** — `checkout.completed` and `collection.succeeded`. Either can
   come first. Fulfil on whichever arrives first, **once**:
   - `checkout.completed`: check `data.payment_status === "paid"` (a free checkout sends only this,
     with no money).
   - `collection.succeeded`: payment collected; carries `charge_id`, `amount`, `currency`;
     `checkout_id` is `null` for virtual-account deposits.
   - Verify signature, then match `checkout_id`/`reference`, amount, currency and metadata against
     the Kith order before claiming `pending → paid` (same guard rules as today's `fulfilOrder`).
   - `collection.failed`: attempt failed, checkout stays open (buyer can retry) — show a retry
     message, do not cancel the order.
   - `checkout.expired`: session lapsed past `expires_at` (default 60 min; `expires_in_minutes`
     1–1440). UI prompts to start over.
   - `collection.underpaid`: crypto only; not in scope while Kith sticks to NGN/USD cards and
     transfers.
5. **Grant and write ledger.** On verified fulfilment: grant entitlement / registration / boost /
   membership, and write ledger entries:
   - seller share (`sale_seller_share`, status `pending_settlement` until Bachs settles),
   - Kith commission (`platform_fee`),
   - Bachs processing fee (from the payment's `fees.amount` / `processing_fee`, paid by platform) for
     reporting only — it is already netted out at Bachs, not a Kith credit.
6. **Settlement and share transfer.**
   - Bachs moves the payment from pending to available at settlement (NGN immediate; USD 2 days at
     09:00 UTC; weekend → Monday). The seller share moves with it.
   - `transfer.created` with `kind: "payout"` and `source_charge_id` is the confirmation the seller's
     share landed. **Do not** send a second transfer for the same sale.
   - Kith flips ledger entries `pending_settlement → held`, then `held → withdrawable` when the hold
     elapses.
7. **Payout / withdrawal** (existing `/studio/payouts`, minimum ₦1,000):
   - Creator requests withdrawal → Kith reserves it in the ledger (`request_creator_payout`),
     requires `payouts` capability active and a default destination.
   - `POST /v1/payouts` with `X-Account-Id: acct_seller`, `amount` (what arrives), `destination`
     (saved destination id; optional, default is used otherwise), `reference` = Kith payout id,
     `Idempotency-Key: withdrawal-<payoutId>`.
   - Manual payout: the fee is **added on top** (`total_debited` = amount + fee). With the default
     `fees.collector = bachs` the creator's balance must cover `amount + ₦50`; with `platform` Kith's
     balance pays the ₦50. Decide D4 and make the UI state it before confirming.
   - `payout.paid` → ledger `payout_settled`. `payout.failed` → money and fee return to balance;
     ledger `payout_released` (available again). A payout that fails at the destination can sit in
     `pending` for review; there is no cancel.
   - Bachs minimum payout is ₦100 from NGN / $1.20 from USD (before fee) — Kith's ₦1,000 floor is
     stricter and stays.
   - Later option: set a payout schedule on each connected account (`POST /v1/balance_settings` with
     `X-Account-Id`, `daily`/`instant`). Not for v1 because it bypasses Kith's hold/request model.
8. **Refund and dispute** (see §3.4).

### 3.3 Subscriptions (community monthly memberships)

- Bachs has **no create-subscription endpoint**. A subscription starts only when a buyer completes
  a checkout for a product with a `billing_cycle` (`day | week | month | year`, plus `frequency`).
  A direct `product_cart` of a recurring `prod_…` is required for subscriptions — inline `pricing`
  sessions become one-time checkouts.
- Subscriptions bill **USD cards only** today. An NGN monthly price cannot be subscribed with
  Bachs. No silent conversion of existing naira prices.
- Cancelling / changing plans: `PATCH /v1/subscriptions/{sub_id}`, `DELETE /v1/subscriptions/{sub_id}`,
  or the hosted **customer portal** (create a portal session `POST /v1/customers/{cust}/portal-sessions`
  server-side and redirect; the URL is a short-lived credential — never log or store it).
- Webhooks to handle: `customer.subscription.created|updated|deleted`, `invoice.created`,
  `invoice.paid`, `invoice.payment_failed`. Grant/revoke access from these, never from the redirect
  or the portal.
- Statuses: `trialing → active → past_due → (active | unpaid | canceled)`; `canceled` is terminal.
  Bachs runs its own retry/dunning and emails card-update links.
- **Gaps to resolve before moving memberships:**
  1. NGN recurring is unsupported → keep the current Paystack Plan/Subscription path for NGN
     monthly communities, or move subscription pricing to USD as an explicit product decision.
  2. Whether a subscription checkout can carry `transfer_data`/`platform_fee` is **not documented**.
     Verify in sandbox. If not, subscription revenue settles to the platform balance and Kith pays
     the creator share manually with `POST /v1/transfers` after settlement (same pattern as
     "separate charges and transfers").
  3. Discounts/promo codes do not work on recurring products yet.

### 3.4 Refunds and disputes (who pays)

- Customer pays **Kith** → the refund and any lost dispute come out of **Kith's platform balance**,
  all of it. Neither the Bachs processing fee nor the platform fee is returned.
- **Refund recipe** (destination charge):
  1. If the creator's share is still in their connected account balance and Kith's policy is to
     recover it: `POST /v1/transfers` with `X-Account-Id: acct_seller`, `destination: "self"`,
     `amount` = seller share, `currency`, `transfer_group` = charge id. Works only while the money
     is still available there.
  2. `POST /v1/refunds { charge_id, reference, reason }` as the platform. Refund debits platform
     available balance in the settlement currency and may go negative only up to what unsettled
     payments will pay in that currency.
  3. Track `refund.created` → `refund.paid` | `refund.failed`; adjust the Kith ledger
     (`refund_seller_clawback`, `refund_platform_cost`).
- If the creator was already paid out, the money is in their bank and cannot be clawed back —
  the platform absorbs it (same as today's Paystack reality). Plan this into reserves.
- **Not refundable through the API:** OPay payments, virtual-account deposits, and some crypto
  refunds carry a network fee (`fee_bearer` decides who pays it).
- **Disputes:** `dispute.created|updated|won|lost` and `dispute.alert.created`. A dispute takes the
  amount from the platform balance when it opens (held or removed depending on card route), plus a
  **$15 dispute fee** and a **$29 early dispute warning fee** (warning fee is charged once per
  payment; a warned payment that becomes a full dispute pays both). A won dispute returns the amount.
  A disputed charge cannot be refunded (`409 CHARGE_DISPUTED`). Responding requires evidence
  submission endpoints and an ops queue — new capability compared to Paystack, where disputes were
  only stored for audit.
- Ledger kinds: `refund_seller_clawback`, `refund_platform_cost`, `dispute_debit`, `dispute_fee`.

### 3.5 Currencies, corridors and limits

- **Balance currencies:** USD always; NGN must be enabled. **Collection currencies** are wider
  than balance currencies; anything else settles by conversion at the quote on the charge.
- **Withdrawal currencies:** NGN to Nigerian banks (₦50), USD bank/mobile/crypto (1%, $1–$15 for
  banks).
- Corridors Kith needs for parity with Paystack (NGN + USD checkout):

| Corridor | Method | Currency | Smallest | Bachs fee | Subscriptions |
| - | - | - | - | - | - |
| `NGN_CARD` | Nigerian card | NGN | ₦100 | 2% capped ₦2,000 | Not supported |
| `NGN_BANK_TRANSFER` | Bank transfer at checkout | NGN | ₦100 | 1.5% capped ₦2,000 | Not supported |
| `NGN_OPAY` | OPay | NGN | ₦200 | 1.5% capped ₦2,000 | Not supported; **cannot be refunded** |
| `USD_CARD` | International card | USD, GBP, EUR, CAD, AUD | $1.00 | 5% + 0.40 + 1.5% non-US card + $0.03 3DS | **Supported (USD only)** |

- Cap mechanics: the fee is a percentage until it hits the cap, then stays at the cap (e.g. NGN
  card ≤ ₦100,000 pays 2%; above pays ₦2,000).
- Corridors are enabled per Bachs account (Settings → Checkouts); a corridor can be enabled yet not
  appear on a checkout (below minimum, wrong currency, subscription/restriction). The definitive list
  for a session is `payment_methods` on the checkout session.
- `CRYPTO`, mobile money (`MOMO_*`) and virtual-account deposits are optional later additions; not
  v1 parity surfaces.
- Never convert existing prices or ledger entries. A naira price stays naira; a dollar price stays
  dollar.

### 3.6 Webhooks — the contract

- Endpoint: `POST /api/payments/bachs-webhook` (new route, raw body preserved).
- Verify **`X-Bachs-Signature-V2`**: `t=<unix>,v1=<hex>[,v1=…]`, HMAC-SHA256 of
  `<timestamp>.<raw body>` with the endpoint signing secret, tolerance ±300 s, accept if **any**
  `v1` matches (rotation keeps the old secret valid 24 h). `X-Bachs-Signature` (same digest, no
  scheme) is also sent; prefer V2. Verify against the raw body before JSON parsing.
- Subscribe the endpoint with `event_source: "all"` (or `connect`) so connected-account events reach
  Kith. Events from a connected account carry a top-level `account` (and use that account as
  `organization_id`); read the account from the payload.
- Deduplicate durably on the event `id` (`payment_events` keyed `bachs:<event id>`); delivery is
  at-least-once and unordered — compare `created_at` before overwriting state. Parse leniently:
  ignore unknown fields (additive changes are not breaking).
- Respond `2xx` quickly after storing; return `5xx` on processing failure so Bachs retries (up to 5
  tries over ~80 minutes). `4xx` stops retries. Re-enable a disabled endpoint and replay missed
  events after fixing.
- Minimum event set for v1:
  `checkout.completed`, `checkout.expired`, `collection.succeeded`, `collection.failed`,
  `payout.paid`, `payout.failed`, `refund.created`, `refund.paid`, `refund.failed`,
  `dispute.created`, `dispute.updated`, `dispute.won`, `dispute.lost`, `dispute.alert.created`,
  `account.updated`, `capability.updated`, `payout_destination.approved`, `transfer.created`,
  and (when subscriptions move) `customer.subscription.*`, `invoice.paid`, `invoice.payment_failed`.
- Idempotency and recovery on every write: `Idempotency-Key` on all `POST`/`PATCH` that create or
  move money. A timeout/5xx is an *uncertain* write — look the operation up (`GET /v1/payouts/…`,
  `GET /v1/checkout-sessions/…`, etc.) before retrying with the same key. `409
  IDEMPOTENCY_IN_PROGRESS` → wait and retry; `409 IDEMPOTENCY_CONFLICT` means the key was reused
  with a different body — bug, not retry.
- Out-of-band catch-up: `GET /v1/checkout-sessions/{id}` and `GET /v1/payments` exist for status
  polling/reconciliation; the app's "confirming payment" poll should read the **Kith order row**, not
  call Bachs from the browser.

---

## 4. Platform fees

There are **three separate fees** in the new model. Keep them separate in code, ledger and UI.

### 4.1 Kith's platform fee (revenue)

- Source: `PLATFORM_FEE_BPS` (default 1000 = 10%) in integer basis points, computed server-side on
  the order subtotal. Store the computed fee and seller share in integer minor units on the order.
- Sent to Bachs as `platform_fee` (an **amount**, decimal string, never a percentage) on destination
  charges, **or** equivalently `transfer_data.amount = gross − fee`. Send exactly one. Each is > 0
  and < gross; rounded half-up to currency precision; a value that rounds to zero is refused.
- With `platform_fee`: the seller transfer carries the gross and Bachs records Kith's fee as a
  `pf_…` record (`GET /v1/platform_fees`, `GET /v1/platform_fees/{fee_id}`, fields
  `collected_from`, `earned_by`, `amount`, `currency`, `amount_refunded`, `refunded`). The seller's
  net is transfer minus fee. With `transfer_data.amount`: the transfer carries exactly the seller
  share and no `pf_` record is made.
  **Pick `platform_fee`** so every commission has an auditable Bachs record.
- No split on platform-only sales (boosts) and no fee on a free checkout.
- Refunds: Bachs does not return the platform fee; `amount_refunded`/`refunded` on the `pf_` record
  reflect what Kith chose to refund. Kith's own ledger must record the reversal policy explicitly.
- Per-creator fee overrides (e.g. a future "Creator Pro lower take rate") belong in Kith's pricing
  table, not hard-coded in the Bachs call.

### 4.2 Bachs processing fee (cost of acceptance — paid by Kith on destination charges)

- Taken by Bachs **from Kith's platform balance** after the seller's share lands; it never reduces
  the seller's share. On a `platform_fee` split the fee comes out of Kith's commission.
- Rates (standard, may be account-specific; read the actual amount per payment in `fees.amount` /
  `processing_fee` and `fee_bearer`): NGN card 2% cap ₦2,000; NGN bank transfer / OPay 1.5% cap
  ₦2,000; international card 5% + 0.40 + 1.5% non-US card + $0.03 3DS; virtual account deposit 1%
  cap ₦300; mobile money 3.5–4.5%; crypto 1.5%.
- **Who pays it on the checkout:** account-level `fee_handling` (`account_pays_fee` vs
  `customer_pays_fee`, written as `fee_preference: org_pays | customer_pays`) or per-checkout
  `customer_bears_fee` adds the fee on top of the price so the customer pays it. On a destination
  charge Kith's account setting applies. `fee_paid_by` reads `merchant` or `platform` (null until
  settlement).
- **Unit-economics check** — the 10% commission vs the Bachs fee:

  | Sale | Kith fee (10%) | Bachs fee | Kith net |
  | - | - | - | - |
  | ₦10,000 NGN bank transfer | ₦1,000 | ₦150 (1.5%) | **₦850** |
  | ₦10,000 NGN card | ₦1,000 | ₦200 (2%) | **₦800** |
  | ₦50,000 NGN card | ₦5,000 | ₦1,000 (2%) | **₦4,000** |
  | ₦300,000 NGN card | ₦30,000 | ₦2,000 (cap) | **₦28,000** |
  | $100 USD card, US-issued, no 3DS | $10.00 | $5.40 (5% + $0.40) | **$4.60** |
  | $100 USD card, non-US + 3DS | $10.00 | $6.93 ($5.40 + $1.50 + $0.03) | **$3.07** |
  | $20 USD card, non-US + 3DS | $2.00 | $1.73 ($1.40 + $0.30 + $0.03) | **$0.27** |
  | $5 USD card, non-US + 3DS | $0.50 | $0.76 ($0.40 + $0.075 + $0.03) | **−$0.26 (loss)** |

  → For USD card sales below roughly $15–$25 the 10% commission does not cover Bachs' 5% + $0.40
  (+1.5% + $0.03). Options: minimum USD listing price, price USD items in NGN, or set
  `customer_bears_fee` / `fee_preference: customer_pays` for USD checkout in the Bachs account
  settings. This is a decision for product/pricing, not an implementation detail.
- No Bachs fee is charged for issuing a refund (except crypto network fee) or for transfers.

### 4.3 Payout (withdrawal) fees

- **NGN bank payout: ₦50** per payout (Bachs; Kith currently has no withdrawal fee).
  - Manual payout created by Kith: fee is added on top of `amount` → `total_debited = amount + ₦50`.
  - Scheduled payout: fee comes out of what is sent (₦9,000 available → ₦8,950 arrives).
  - Who pays: the connected account by default (`fees.collector = bachs`); if Kith chose
    `fees.collector = platform` when the account was opened, Kith's balance pays the ₦50 and the
    creator receives the full requested amount. **Fixed at account creation (D4).**
  - If Kith's balance cannot cover a platform-paid fee: `PLATFORM_FEE_UNFUNDED`; a failed payout
    returns the fee.
- USD payouts: 1% of what leaves the balance, min $1.00, max $15.00 to a bank.
- Minimum payout: ₦100 (NGN) / $1.20 (USD) before fee. Kith's ₦1,000 minimum remains the product
  rule.
- Scheduler fee (if auto payouts are ever enabled) is the same ₦50, deducted from the payout.
- Refund/dispute fees charged to Kith: $15 dispute, $29 early dispute warning, once each per
  payment/dispute as described in §3.4.

### 4.4 Fee visibility

Every payment shows the fee breakdown at Bachs (collected, processing fee, net credited). Mirror
that in Kith: order/receipt shows Kith commission (already embedded in the displayed price),
creator shows "you earned X, Kith fee Y" if Kith chooses to expose it, and Studio payout history
shows the ₦50 payout fee when it is charged. Never present Bachs' processing fee as a creator
deduction — it is a platform cost.

---

## 5. Payment UI

### 5.1 Surfaces and who owns what

| Surface | Route (existing) | Change |
| - | - | - |
| Checkout options | `POST /api/payments/checkout-options` | Provider list returns `bachs`; add `payment_methods`/corridors from Bachs when needed |
| Checkout create | `POST /api/payments/checkout` | Server prices, creates order + Bachs session, returns `{ provider: 'bachs', checkoutUrl, orderId }` |
| Hosted checkout page | Bachs-hosted (`checkout.bachs.io`) | Bachs renders card/transfer/OPay UI; Kith never sees card data |
| Overlay | Kith page + `https://checkout.bachs.io/bachs.js` | Modal via `Bachs.Checkout.open({ checkoutUrl })` |
| Return page | `/library` and order/product pages | Reads `?checkout_id=`; shows "Confirming payment…" and polls the Kith order |
| Creator payouts | `/studio/payouts` | "Set up payouts" → payout-destination link; withdraw → Bachs payout; statuses from ledger |
| Billing / memberships | `/billing`, BillingSection | Receipts/invoices; "Manage billing" → Bachs customer portal session (when subscriptions move) |
| Billing | `/billing` | unchanged UX; provider label changes |
| Admin / ops | (new) | Webhook log, refund/dispute queue, reconciliation |

### 5.2 Checkout UI flow (v1: hosted redirect)

1. User taps Buy on a product / ticket / boost / membership. Kith calls `checkout-options`; server
   returns currency, amount, and `providers: ['bachs']` (plus any others still live).
2. User picks a method group if Kith shows one (Card / Bank transfer / OPay for NGN; Card for USD).
   Kith calls `POST /api/payments/checkout`; the server creates the order row (`pending`) and the
   Bachs checkout session, persists `checkout_id`, returns `checkout_url`.
3. Browser redirects to `checkout_url`. Bachs shows its hosted page: order summary, enabled payment
   methods for the session currency, its own loading/error states.
4. On completion Bachs redirects to `success_url` with `?checkout_id=chk_…` appended; cancel goes to
   `cancel_url`. **Neither proves payment.**
5. Return page: show a "Confirming your payment" state, read the Kith order (server-side poll of
   the order row, which the webhook updates), then success or "still processing" (for bank transfer
   / settlement delay) or failure with retry. Do not fulfil or show a receipt before the order is
   `paid` in Kith.
6. If the session expires (`checkout.expired`, default 60 min) the UI offers "Pay again" which
   creates a **new** session for the same order.

### 5.3 Overlay checkout (`bachs.js`) — v1.1

- Load `https://checkout.bachs.io/bachs.js` (npm `@bachs/js` → `loadBachs()`). Never load both
  `/bachs.js` and `/v1/bachs.js` on one page.
- `Bachs.Initialize({ onEvent })` once on app load; on Pay click fetch a **fresh** `checkout_url`
  from Kith's server and call `Bachs.Checkout.open({ checkoutUrl })`.
- Events drive UI only: `checkout.opened`, `checkout.loaded`, `checkout.ready` (hide loading),
  `checkout.completed` (show success screen), `checkout.failed` (retry prompt), `checkout.expired`
  (start over), `checkout.closed` (reset button state), `checkout.error` (log message).
- **Never fulfil from the browser event** — a buyer can close the overlay after paying before the
  handler runs. The server webhook is the source of truth.
- Card data stays in Bachs' iframe; amounts are fixed server-side; the SDK origin-locks messages.

### 5.4 Bachs Elements — later, only if Kith wants a custom embedded checkout

- `ui_mode: "embedded"` on the session returns `client_secret` instead of `checkout_url`; frontend
  loads `https://checkout.bachs.io/v1/bachs.js` (sandbox:
  `https://sandbox-checkout.bachs.io/v1/bachs.js`) and calls `initCheckout({ clientSecret })`.
- Three levels: **Payment Element** (prebuilt drop-in, all methods), **Card box** (own layout + card
  + verification), **split card fields** (NGN cards only). One-time payments only.
- Needs its own UI for bank-transfer/OPay/mobile-money/crypto instructions when not using the
  Payment Element; adds CSP entries (`script-src` + `frame-src` for the checkout host).
- Not needed for parity with the current Paystack redirect flow.

### 5.5 Return page and app state mapping

| Bachs / Kith state | What the UI shows |
| - | - |
| `pending` (session open) | "Waiting for payment" / retry |
| `checkout.completed` with `payment_status: paid` / `collection.succeeded` | Success → poll Kith order until `paid` |
| `collection.failed` | Attempt failed, checkout still open → "Try again" on same session |
| `checkout.expired` | Session ended → "Pay again" (new session) |
| Paid but Bachs hasn't settled (USD card up to 2 days) | Paid receipt visible immediately; creator balance shows pending |
| Refund `processing` → `paid`/`failed` | Buyer: "Refund on its way" → "Refunded"; failure returns to available |
| Payout `pending`/`processing` → `paid`/`failed` | Creator: "Withdrawal requested" → "Paid"; failed → amount back in wallet |

Query param changes: today the return reads `?order=<id>&provider=paystack`; with Bachs the redirect
appends `?checkout_id=chk_…` — the return page must tolerate both and resolve the Kith order via
`checkout_id` → order mapping (never trust an order id alone as proof).

### 5.6 Creator Studio payout UI (replacing Paystack bank resolve)

States:

1. **Not set up** — "Set up payouts". Click → server creates a fresh `payout_destination` link and
   redirects immediately.
2. **Pending approval** — link opened; wait for `payout_destination.approved`. Returning to
   `return_url` does not mean success; show "checking…".
3. **Ready** — bank destination saved (show bank name / last 4). Balances: available, on-hold (Kith
   hold), pending settlement, lifetime.
4. **Withdraw** — amount input with min ₦1,000, fee disclosure (D4), confirm → `POST /api/payments/withdraw`
   → reserved → payout created.
5. **Restricted/action needed** — `capability.updated` / `account.updated` status is not active:
   show what is needed and link to a new account link (`update` / `onboarding` type if applicable).

The Studio Billing tab keeps listing membership payments; when a subscription moves to Bachs it
shows `sub_…`/`inv_…` references and a "Manage billing" button that opens the hosted portal
session. Receipts and "printable receipt" stay in Kith; portal is only for card update, cancel,
plan change, invoice history.

### 5.7 Admin / support UI (new, minimal)

- Webhook events list (`payment_events` with Bachs type, received_at, processed_at,
  processing_error, retry/replay hint).
- Orders with provider refs (`checkout_id`, `charge_id`) and reconciliation status.
- Refund action (with the clawback steps in §3.4) and dispute queue (evidence upload, deadline).
- Payout list with status and failure reason.

---

## 6. Code/module structure (for when implementation starts — not started)

No code is changed on this branch. Suggested shape, mirroring existing conventions:

```
api/_lib/
  bachs/
    client.ts          # base URL (sandbox|live), auth, Idempotency-Key, errors, retries policy
    money.ts           # minor-unit integer <-> decimal string; fee math; no floats
    accounts.ts        # connected accounts, account links, destinations
    checkouts.ts       # create/get checkout session, pricing, split args
    transfers.ts       # transfer to self / to account
    payouts.ts         # create payout as connected account, balance settings
    refunds.ts         # refunds, disputes
    subscriptions.ts   # products with billing_cycle, subscription management, portal sessions
    webhooks.ts        # V2 signature verification, event envelope parsing
  payments.ts          # existing engine: add provider 'bachs' branch beside stripe/paystack
  paymentProviders.ts  # add bachs; keep paystack for in-flight/drain
api/payments/
  bachs-webhook.ts     # raw body, verify, persist, dispatch (or reuse paystack-webhook route pattern)
  checkout.ts / checkout-options.ts / order.ts / balance.ts / payout-account.ts / withdraw.ts / banks.ts
```

Environment (replacing `PAYSTACK_*`):

| Variable | Meaning |
| - | - |
| `BACHS_SECRET_KEY` | `sk_sandbox_…` or `sk_live_…`; server only |
| `BACHS_API_BASE` | `https://sandbox-api.bachs.io` or `https://api.bachs.io` |
| `BACHS_MODE` | `sandbox` or `live` (must match key prefix) |
| `BACHS_WEBHOOK_SECRET` | Signing secret for the Kith webhook endpoint (WHSEC-style), supports rotation |
| `BACHS_CURRENCIES` | Allowed collection currencies (start `NGN,USD`) |
| `BACHS_CHECKOUT_ORIGIN` | Optional, for overlay script/CSP per environment |
| `PAYMENTS_PROVIDER` | `bachs` default; `paystack`/`stripe` only for in-flight drain |

No publishable key is needed for hosted, overlay or Elements (`client_secret`/`checkout_url` only).

Database additions (names illustrative, follow existing migration style):

- `orders`: add `provider = 'bachs'`, `provider_checkout_id`, `provider_charge_id`,
  `provider_reference`, `processing_fee_minor`, `settled_at`.
- `payment_events`: already provider-generic; key `bachs:<event id>`, store `account_id` for
  connect events.
- `payment_accounts`, `wallet_accounts`, `wallet_entries`, `wallet_balances` (§1.5, §2.4).
- `platform_fee_records` (`pf_…`, charge_id, amount, refunded), `transfers` (`tr_…`,
  `source_charge_id`, `kind`), `payouts` (existing withdrawal rows + `bachs_payout_id`,
  `destination_id`, `total_debited`), `refunds` (`rfnd_…`), `disputes` (`dp_…`, deadline, status).
- `community_subscriptions`: add `bachs_subscription_id`, `bachs_customer_id`,
  `bachs_product_id`, `current_period_end`, `cancel_at_period_end` (only when subscriptions move).

`paystack-webhook` and verification stay live while `provider = 'paystack'` orders drain; both
providers share `fulfilOrder` and the ledger.

---

## 7. Gaps, risks and open questions to verify in sandbox first

| # | Item | Impact | Action |
| - | - | - | - |
| 1 | Subscription checkout + `transfer_data`/`platform_fee` is undocumented | Creator split on monthly memberships may not be automatic | Sandbox test; if unsupported, platform collects subscription invoices and pays creators via `POST /v1/transfers` after settlement |
| 2 | NGN recurring subscriptions unsupported (USD cards only) | Monthly naira community memberships cannot move to Bachs | Keep Paystack for those, or explicit USD repricing decision (D6) |
| 3 | USD card cost (5% + $0.40 + 1.5% + $0.03) vs 10% fee | Loss on small USD sales | Pricing floor, NGN pricing, or customer-pays-fee setting |
| 4 | `fees.collector = platform` is irreversible per account | ₦50 payout fee bearer cannot be changed later | Decide D4 before creating any live connected account |
| 5 | Refund/dispute comes out of platform balance; refund fails if balance is short | Treasury/negative platform balance risk | Keep a buffer; don't sweep platform balance; alert on low balance |
| 6 | OPay and virtual-account deposits are not refundable via API | Buyer-protection/support policy | Either keep OPay off in v1 or document the policy |
| 7 | `success_url` cannot be localhost (even sandbox) | Local dev returns break | Use a tunnel for local testing |
| 8 | Checkout `reference` is unique per org forever | Reusing a Kith order id for a second session fails | Use order id for the first session; for retries after expiry use a new suffix or new order |
| 9 | Disputes/dispute fees are new (Paystack disputes were not implemented) | New ops workflow needed | Plan evidence upload + deadline tracking in Phase 2/3 |
| 10 | Connected-account events need `event_source: "all"`/`connect` | Missing it means silence on seller accounts | Set explicitly on the webhook endpoint; test with a connected-account event |
| 11 | Whether direct charges (`X-Account-Id`, seller is merchant of record) are ever needed | Current model is Kith merchant of record | Keep marketplace (D1); revisit only if Kith wants sellers as merchant of record |
| 12 | Legal: holding creator funds on their connected balance before Kith's 7-day hold | Regulatory/accounting review | Review Option A (platform holds + delayed transfer) vs Option B (destination charge) before Phase 1 |

---

## 8. Suggested phases

1. **Phase 0 — sandbox validation (no user impact).** Sandbox account, keys, webhook endpoint on a
   tunnel, probe items in §7, especially subscription split behavior, corridor availability for
   NGN/USD, connected-account creation with payout-only + `dashboard: none`, payout-destination link
   flow, refund flow, payout fee behavior.
2. **Phase 1 — one-time payments on Bachs in sandbox → live.** Bachs client + webhook receiver +
   hosted checkout for `product`, `event_ticket`, `event_boost`, `product_boost`, one-time
   `community_membership`; destination split; creator connected accounts + payout-destination links;
   payouts via `X-Account-Id`; refund clawback; ledger + reconciliation; provider feature flag
   (`PAYMENT_PROVIDER=bachs`) with Paystack draining in-flight orders.
3. **Phase 2 — parity + UX.** Overlay checkout, Studio payout UI polish, admin webhook/refund/dispute
   queues, receipts with Bachs refs; decide and implement subscriptions path (USD cards via Bachs
   products/subscriptions + customer portal, or keep Paystack for NGN monthly).
4. **Phase 3 — optional growth.** Automatic payout schedules per creator, multi-seller carts
   (`POST /v1/transfers`), virtual accounts (buyer top-ups / creator NGN numbers), crypto/mobile
   money corridors, FX/conversion quotes, saved cards and off-session charges, disputes evidence
   tooling.

### Go-live checks (from Bachs go-live guidance)

- Live keys verified; sandbox keys never in production.
- Webhook endpoint `event_source: "all"` (or `connect`), signature verified against a live
  delivery, raw body preserved, dedupe on event id, 5xx on processing failure.
- Every money-moving call sends `Idempotency-Key`; uncertain writes reconciled before retry.
- Platform account verified and able to take every corridor offered (NGN card, NGN bank transfer,
  USD card); NGN balance enabled if creators are paid in NGN.
- Refund/dispute balance buffer funded; ops knows refunds/disputes come out of Kith's balance.
- Reconciliation job running between Kith ledger and `GET /v1/balances` for the platform and every
  active connected account.
