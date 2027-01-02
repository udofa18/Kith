# Bachs payment replacement — structure and implementation notes

Status: **v1 implemented on `feat/bachs-payment-replacement` (pending migration + sandbox verification).**
Branch: `feat/bachs-payment-replacement`
Sources: <https://docs.bachs.io> (llms.txt index, concepts, Connect, checkout, Elements, webhooks, fees, balances, subscriptions, virtual accounts, portal, idempotency).
Requirements update: server key is **`BACHS_API_KEY`** in env; Kith wants a **custom embedded checkout** (Bachs Elements) — see D5 and §5.

> **Implementation notes (v1).** One-time checkout, webhooks, connected accounts/payout onboarding,
> payouts, refunds and the payout/checkout UI are implemented; §6 lists the files and the schema
> migration (`supabase/migrations/20261231000000_bachs_payments.sql`, **not yet applied**).
> Not built in v1: composable Elements (Phase 2), disputes tooling, reconciliation job, admin
> webhook/refund queues, subscription move (stays on Paystack per D6). The migration must be
> applied before Bachs checkout/payouts work in an environment; some reads have deployment-order
> fallbacks, but `bachs_checkout_sessions`, `payouts_status_reason`, `fee_cents`,
> `provider_charge_id`, `processing_fee_minor` and the new RPC arities require it.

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
| D4 | Who pays the ₦50 payout fee | **Resolved: creator bears it** — omit `responsibilities.fees.collector` (Bachs default `fees.collector = bachs`). Fixed at account creation, so accounts opened before this decision would need to stay on Kith if they were created with `platform`. | Ledger reserves `amount + fee` (`request_creator_payout(..., p_fee_cents)`), `creator_payouts.amount_cents` stays what the creator receives, `fee_cents` records the fee, failed-payout reversal restores both. Studio shows the fee and caps withdrawal at `available − fee`. |
| D5 | Checkout UI for v1 | **Custom embedded checkout with Bachs Elements** on a Kith-owned checkout page (`ui_mode: "embedded"`, `client_secret`, `/v1/bachs.js`) — Kith wants its own checkout UI, Bachs isolates card/PIN/OTP/3DS inputs | Required product direction. Hosted checkout (`checkout_url`) stays only as the fallback for subscriptions / unsupported surfaces, because Elements is one-time payments only. |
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
| `responsibilities.fees.collector` | **omit** — creator pays own ₦50 payout fee (D4 resolved) | Fixed for the life of the account; `platform` would be irreversible. |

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

**As implemented (v1):** Kith reuses `creator_accounts` instead of adding parallel
`payment_accounts`/`wallet_*` tables. It already holds the per-user bank display fields; the
migration adds Bachs columns (`provider_account_id`, `payout_destination_id`, `payouts_status`,
`payouts_status_reason`, `requirements_outstanding`, etc.). Starting Bachs onboarding upserts the
row with `provider = 'bachs'` (a legacy Paystack row transitions to Bachs on that upsert).
Checkout attempts live in a new `bachs_checkout_sessions` table (one row per order attempt, store
`checkout_id`, `client_secret`, `reference`, `status`, `expires_at`). Configured destinations are
read back via `GET /v1/payouts/destinations` with `X-Account-Id` and only the bank name / account
name / last 4 are stored.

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
| Checkout session | `chk_…` | Price + customer + `client_secret` for Kith's embedded checkout (`ui_mode: "embedded"`); hosted/overlay sessions return `checkout_url` instead |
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
2. **Create embedded checkout session** (`POST /v1/checkout-sessions`,
   `Idempotency-Key: checkout-<orderId>-<attempt>`):
   - `ui_mode: "embedded"` — the response returns `checkout_id` and a short-lived `client_secret`
     (no `checkout_url`, it is `null`). The amount and currency are locked server-side; the
     `client_secret` only authorizes paying this one session until `expires_at`.
   - `pricing: { currency, amount: "10000.00" }` (decimal string) — or `product_cart` with a Kith
     product id if the catalog is mirrored into Bachs. Using `pricing` first avoids syncing the
     catalog.
   - `customer: { email, name }` optional — omit it to let the buyer type their email in Kith's own
     checkout UI, then call `checkout.updateEmail(email)` (once; cannot overwrite an email already
     attached to the session). `customer` is required only for subscriptions.
   - `reference`: `<orderId>-<attempt>` (unique per org **forever**, ≤128 chars, even after
     expiry — a retry after `checkout.expired` needs a new attempt suffix or Bachs rejects the
     duplicate). `metadata: { orderId, kind, targetId, buyerId }` (≤20 key/value, ≤10 KB) is the
     canonical link back to the Kith order.
   - `success_url` (required): public `http(s)` address where redirect-based methods (OPay, some
     card issuers / 3DS) send the buyer back; Bachs appends `?checkout_id=…&redirect_status=…`.
     **`localhost` is refused even in sandbox** → use a tunnel for local testing. In pure
     embedded card flows the buyer never leaves the page.
   - `payment_method_types` — optional; restrict to the corridors Kith offers (see §3.5). Omit to
     let the session offer every enabled corridor.
   - Split rules:
     - **Seller sale**: `transfer_data: { destination: acct_seller, amount: "<seller share>" }`
       **or** `platform_fee: "<Kith commission>"`. Send exactly one, never both. The other side is
       the rest.
     - **Platform-only sale** (boosts): no `transfer_data`, no `platform_fee` — everything stays on
       the platform balance.
     - A destination charge needs either `platform_fee` or `transfer_data.amount`, each > 0 and <
       gross, rounded half-up to currency precision. A value that rounds to zero is refused.
   - Kith inserts the order row first (`provider = 'bachs'`, status `pending`,
     `provider_checkout_id = chk_…`, `provider_reference`, `client_secret` stored server-side
     against the attempt) then calls Bachs. The browser receives only `checkout_id`,
     `client_secret`, the checkout script origin, and the public order summary — never the API key.
3. **Buyer pays inside Kith's checkout page** (custom embedded Elements; see §5.2–5.4). Kith renders
   the page, order summary, currency, method chooser and Pay button; Bachs renders card/PIN/OTP/3DS
   inputs in isolated iframes. Methods offered come from the session (`checkout.paymentMethods`,
   `checkout.currencies`, `checkout.networks`, `checkout.cryptoAssets`), which Bachs derives from the
   account's enabled corridors, the session currency and its minimums.
4. **Redirect-based methods and reloads.** OPay and some card issuers take the buyer out to approve
   and return them to `success_url?checkout_id=…&redirect_status=succeeded|processing|failed`.
   `redirect_status` is a display hint only: the return page re-reads status with the stored
   `client_secret` (`retrieveCheckout(clientSecret)` or re-running `initCheckout` with the same
   `client_secret`) and lifts the session's existing state (`succeeded`, `requires_action`,
   `processing` — do not call `updateCurrency`/`updatePaymentMethod` while a payment is running).
5. **Result arrives twice, unordered** — `checkout.completed` and `collection.succeeded`. Either can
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
6. **Grant and write ledger.** On verified fulfilment: grant entitlement / registration / boost /
   membership, and write ledger entries:
   - seller share (`sale_seller_share`, status `pending_settlement` until Bachs settles),
   - Kith commission (`platform_fee`),
   - Bachs processing fee (from the payment's `fees.amount` / `processing_fee`, paid by platform) for
     reporting only — it is already netted out at Bachs, not a Kith credit.
7. **Settlement and share transfer.**
   - Bachs moves the payment from pending to available at settlement (NGN immediate; USD 2 days at
     09:00 UTC; weekend → Monday). The seller share moves with it.
   - `transfer.created` with `kind: "payout"` and `source_charge_id` is the confirmation the seller's
     share landed. **Do not** send a second transfer for the same sale.
   - Kith flips ledger entries `pending_settlement → held`, then `held → withdrawable` when the hold
     elapses.
8. **Payout / withdrawal** (existing `/studio/payouts`, minimum ₦1,000):
   - Creator requests withdrawal → Kith reserves it in the ledger (`request_creator_payout`),
     requires `payouts` capability active and a default destination.
   - `POST /v1/payouts` with `X-Account-Id: acct_seller`, `amount` (what arrives), `destination`
     (saved destination id; optional, default is used otherwise), `reference` = Kith payout id,
     `Idempotency-Key: withdrawal-<payoutId>`.
   - Manual payout: the fee is **added on top** (`total_debited` = amount + fee). D4 is resolved:
     the creator bears it (default `fees.collector = bachs`), so Kith's ledger reserves `amount +
     fee` in `request_creator_payout(p_amount_cents, p_currency, p_fee_cents)` before calling
     Bachs, and the UI shows the fee and caps the withdrawal at `available − fee`. The creator's
     connected-account balance must cover `amount + ₦50`.
   - `payout.paid` → ledger `payout_settled`. `payout.failed` → money and fee return to balance;
     ledger `payout_released` (available again). A payout that fails at the destination can sit in
     `pending` for review; there is no cancel.
   - Bachs minimum payout is ₦100 from NGN / $1.20 from USD (before fee) — Kith's ₦1,000 floor is
     stricter and stays.
   - Later option: set a payout schedule on each connected account (`POST /v1/balance_settings` with
     `X-Account-Id`, `daily`/`instant`). Not for v1 because it bypasses Kith's hold/request model.
9. **Refund and dispute** (see §3.4).

### 3.3 Subscriptions (community monthly memberships)

- Bachs has **no create-subscription endpoint**. A subscription starts only when a buyer completes
  a checkout for a product with a `billing_cycle` (`day | week | month | year`, plus `frequency`).
  A direct `product_cart` of a recurring `prod_…` is required for subscriptions — inline `pricing`
  sessions become one-time checkouts.
- Subscriptions bill **USD cards only** today. An NGN monthly price cannot be subscribed with
  Bachs. No silent conversion of existing naira prices.
- **Bachs Elements (the embedded checkout Kith is adopting) is one-time payments only.** When
  subscriptions move to Bachs they start from a normal **hosted checkout** (`checkout_url`) for the
  recurring product, not from the embedded one-time flow. Existing NGN monthly memberships stay on
  Paystack meanwhile (D6).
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
  - Who pays: **the connected account** — D4 resolved as creator-bears-fee; accounts are created
    with `fees.collector` omitted (Bachs default `bachs`). The choice is fixed at account creation,
    so do not open live connected accounts with `platform`.
  - If a platform-paid fee were ever configured and Kith's balance could not cover it:
    `PLATFORM_FEE_UNFUNDED`; a failed payout returns the fee.
  - Implemented estimate for UI/cap purposes: `bachsPayoutFeeCents` = ₦50 (5,000 minor) for NGN;
    USD 1% of the amount with a $1.00 minimum and $15.00 maximum. The ledger reserves this estimate
    with the payout and reverses it on failure; Studio's withdrawal max is `available − fee` and
    history shows `fee_cents`.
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

Requirement: **Kith wants a custom embedded checkout** — its own checkout page and design, with
Bachs Elements providing the secure payment inputs. One-time payments only (subscriptions stay on
the hosted flow when they move; see §3.3). Hosted redirect and overlay are no longer the primary
plan.

### 5.1 Surfaces and who owns what

| Surface | Route (existing / new) | What Kith owns | What Bachs owns |
| - | - | - | - |
| Checkout options | `POST /api/payments/checkout-options` | Prices the order; returns currency, amount, `providers: ['bachs']`, enabled method families for that currency | — |
| Checkout create | `POST /api/payments/checkout` | Creates order row (`pending`), creates embedded session (`ui_mode: "embedded"`), stores `checkout_id`/`client_secret` against the attempt; returns `{ provider: 'bachs', orderId, checkoutId, clientSecret, checkoutOrigin, expiresAt }` | Locks amount and currency on the session |
| Checkout page (new, Kith domain) | Kith route (e.g. `/checkout/:orderId`) | Page layout, order summary, email/name fields, currency display, Pay button, loading/error/retry states; method chooser and bank-transfer / OPay instruction screens on the composable path (the drop-in Payment Element renders its own picker) | Card inputs, PIN/OTP/address/3DS verification, card network tokenisation, method availability (`paymentMethods`, `currencies`, `networks`, `cryptoAssets`) |
| Bachs checkout script | loaded by the checkout page | Chooses sandbox vs live script origin from server config; sets CSP | `https://checkout.bachs.io/v1/bachs.js` (live) / `https://sandbox-checkout.bachs.io/v1/bachs.js` (sandbox) |
| Return page | `/library` and order/product pages | Reads `?checkout_id=…&redirect_status=…` (OPay / 3DS returns), resolves the order via `checkout_id`, fetches the stored `client_secret` from Kith's server, shows "Confirming…" and polls the Kith order | `retrieveCheckout(clientSecret)` status summary |
| Hosted checkout | Bachs-hosted (`checkout.bachs.io`) | Fallback only: subscriptions (recurring products) and emergency/unsupported browsers | Entire page |
| Creator payouts | `/studio/payouts` | "Set up payouts" → payout-destination link; withdraw → Bachs payout; statuses from ledger | Hosted bank page (account link) |
| Billing / memberships | `/billing`, BillingSection | Receipts/invoices; "Manage billing" → customer portal session (when subscriptions move) | Hosted customer portal |
| Admin / ops | (new) | Webhook log, refund/dispute queue, reconciliation | — |

### 5.2 Checkout flow (embedded, v1)

1. User taps Buy on a product / ticket / boost / one-time membership. Kith calls `checkout-options`;
   the server prices the order and returns currency, amount and the method families available.
2. Kith opens its **own checkout page/panel**: order summary (server-priced), seller, email field
   (prefilled when signed in), currency, method options (Card / Bank transfer / OPay for NGN; Card
   for USD), fee/terms and the Pay button. Nothing is charged yet.
3. On mount or first Pay click, the page calls `POST /api/payments/checkout`. The server:
   - inserts the order (`provider = 'bachs'`, status `pending`),
   - creates the session with `ui_mode: "embedded"` (§3.2 step 2) — `pricing`, `customer` (or omit
     and let the page call `updateEmail`), `reference: <orderId>-<attempt>`, `metadata`,
     `success_url`, optional `payment_method_types`,
   - stores `checkout_id`, `client_secret`, `reference` against the attempt and returns only
     `checkoutId`, `clientSecret`, `checkoutOrigin`, `expiresAt` to the browser. The API key never
     reaches the browser.
4. **Implemented v1:** the page loads `/v1/bachs.js` from `checkoutOrigin` as a plain `<script>`,
   calls `bachs.elements({ clientSecret, appearance, fonts })` →
   `elements.create("payment", …)` → `elements.mount(container)` and confirms with
   `bachs.confirmPayment({ elements })` (the drop-in **Payment Element**; see §5.3). `clientSecret`
   is fetched from the owner-authorized GET route, never embedded in the page URL.
5. Buyer picks a method and clicks Pay → `bachs.confirmPayment({ elements })`. `confirmPayment`
   redirects to `success_url` for redirect-based methods (OPay / some 3DS cards) or resolves in
   place; the page reacts to `change` / `succeeded` / `failed` / `error` events, shows inline errors,
   and handles processing states.
6. **Never fulfil from `confirm()`, `succeeded`, or `redirect_status`.** The page shows
   "Confirming your payment…" and polls the **Kith order** (updated by the webhook). Success, receipt
   and entitlement only after the order is `paid`. On expiry or failure the page offers **Try
   again**, which calls `POST /api/payments/checkout-session` (`restartBachsCheckout`): it reuses an
   open, unexpired session, otherwise starts a new attempt suffix (`<orderId>-<attempt+1>`, unique
   per org forever) on the same order; 409 if the order is already completed. The same
   webhook/reconciliation rules as §3.2 step 5 apply unchanged.
7. Orders removed from the primary flow redirect with `checkoutUrlFor` to the Kith-owned
   `/checkout/:orderId` route (existing `/checkout/...` page chrome is suppressed on that route); no
   hosted redirect/overlay is used for the one-time path.

### 5.3 Two ways to use Elements on Kith's page

| Level | API | Kith builds | Bachs builds | Recommendation |
| - | - | - | - | - |
| **Drop-in Payment Element** (embedded widget) | `bachs.elements({ clientSecret, appearance, fonts })` → `elements.create("payment", { layout: "accordion" \| "tabs", branding: "auto" \| "never", defaultValues })` → `elements.mount("#payment-element")` → `bachs.confirmPayment({ elements })` | The page, order summary, email/name, currency display, Pay button, loading/error states | Method picker, fields, verification, bank-transfer / OPay / mobile-money / crypto instructions inside the widget | **v1 default** — fastest custom embedded checkout; Kith's page and brand, Bachs' method flows |
| **Composable Elements** (full custom layout) | `checkout = await bachs.initCheckout({ clientSecret, appearance, fonts })`; `checkout.create("payment" \| "card" \| "cardNumber" \| "cardExpiry" \| "cardCvc" \| "verification")`; `updateCurrency`, `updatePaymentMethod`, `updateNetwork`, `updatePhoneNumber`, `updateCryptoAsset`, `confirm`, `resendVerification`, `cancelPayment`, `markTransferSent`, `switchBankAccount` | Everything outside the iframes, incl. method tabs, card box/split fields, `verification` box, and its own bank-transfer / OPay / mobile-money / crypto screens rendered from `checkout.instructions` | Only the mounted secure boxes and the confirmation/status API | Phase 2 if the Kith design must own every control |

Rules that apply to both:

- One checkout session per attempt; reuse it while the buyer switches methods/currency. Do not
  create a new session with the same `reference` while the current one is open.
- Only one of `payment` (Payment Element), `card`, or split fields (`cardNumber`/`cardExpiry`/
  `cardCvc`) may be mounted in a session. A `verification` box must be mounted alongside `card`,
  split fields, OPay, or custom mobile money before `confirm()`.
- Split card fields work **only for NGN cards** (currency must be `NGN`). For USD (or any non-NGN)
  cards use the single `card` box. The drop-in Payment Element handles both.
- Keep Kith's checkout layout single-column on mobile; the Bachs boxes are transparent by default
  so they sit on Kith's card surface.

### 5.4 Elements integration contract

**Script loading and CSP**

- Load the script as a plain `<script src="…/v1/bachs.js">` — **no `type="module"`** (the SDK reads
  `document.currentScript.src` to locate its iframe origin).
- Never load the old overlay script (`/bachs.js`) on the same page as `/v1/bachs.js`; both define
  `window.Bachs` and overwrite each other.
- Sandbox: `https://sandbox-checkout.bachs.io/v1/bachs.js`; live: `https://checkout.bachs.io/v1/bachs.js`.
  The server picks the origin from the key mode (`BACHS_API_KEY` prefix / `BACHS_API_BASE`, with
  `BACHS_CHECKOUT_ORIGIN` override) and returns it as `checkoutOrigin` on every checkout/session
  response; the frontend never hardcodes a Bachs host. **CSP requirement:** the chosen checkout
  host must be allowed in **both** `script-src` and `frame-src` (e.g.
  `script-src 'self' https://sandbox-checkout.bachs.io https://checkout.bachs.io; frame-src 'self' https://sandbox-checkout.bachs.io https://checkout.bachs.io`).
  This repo currently ships no site-wide CSP (`index.html`/`vercel.json`), so configure it in the
  deployment edge/config before enforcing a policy; do not add a broad meta CSP that breaks the
  existing app. If `BACHS_CHECKOUT_ORIGIN` is overridden, allow that host instead.
- No publishable key. `client_secret` is the only browser credential: scoped to this one session and
  valid until `expires_at`; treat it as sensitive (do not log it in analytics, do not put it in
  shareable URLs). Kith's server returns it only via the owner-authorized checkout-session route
  (signed-in buyer or guest via the short-lived order token; the guest Send Love token is appended
  to `success_url` as `?token=<loveToken>` and mirrored in `sessionStorage` under
  `kith-checkout-token:<orderId>`).
- `success_url` is still **required** for embedded sessions because OPay/3DS redirect back to it.
  Bachs refuses localhost even in sandbox, so local checkout testing needs a tunnel or public
  `APP_URL`; `createCheckout` returns 503 with a clear message if `APP_URL` is localhost.

**Session snapshot and events**

- `initCheckout` returns the `checkout` object; it emits `change` on every movement (also
  `succeeded`, `failed`, `error`, `processing` on composable checkout). Render from the snapshot:
  `amount`, `amountCurrency`, `currency`, `currencies`, `expiresAt`, `quoteExpiresAt`, `email`,
  `name`, `paymentMethods` (families: `card`, `bank_transfer`, `opay`, `mobile_money`, `crypto`),
  `paymentMethod` (active family), `method` (corridor, e.g. `NGN_CARD`), `status`, `chargeId`,
  `verification`, `instructions`, `cryptoDeposit`, `networks`, `cryptoAssets`.
- `amount` can be `null` briefly while a fresh quote loads — show a skeleton, do not render `NaN`.
- Errors from `checkout.on("error", ({ code, message }) => …)` are shown inline; `payment_being_confirmed`
  means the buyer may have paid — hide buttons and wait for `succeeded`; `payment_check_failed` means
  retry shortly.

**`confirm()` outcomes and UI**

| Result | Meaning | Kith UI |
| - | - | - |
| `{ paymentIntent: { status: "succeeded", id } }` | Paid immediately | Confirmation/pending screen; wait for webhook/order `paid` |
| `{ paymentIntent: { status: "requires_action", action } }` | PIN, OTP, billing address, phone approval or 3DS needed | Keep the Pay button active; label it **Submit PIN** / **Verify code** / **Verify address** from `verification.type`; show **Resend** when `verification.canResend` (`checkout.resendVerification()`) |
| `{ status: "processing", instructions? }` | Bank transfer, crypto, phone approval, issuer settlement, or OPay redirect pending | Render `instructions` (bank details / deposit address + QR) or a waiting state; listen for `succeeded` / `failed` |
| `{ status: "requires_payment_method" }` | Provider card form still needs input | Let the buyer complete the mounted card form and submit again |
| `{ error: { message, code?, field?, decline_code? } }` | Validation, price change or decline | Show `error.message` inline; field errors highlight the Kith field (`error.field`) |

**Method switching, locking and cancellation**

- Before `confirm()`: switch freely with `updatePaymentMethod` / `updateCurrency` (destroy a mounted
  `card` box before leaving card, create a fresh one if coming back).
- After `confirm()` starts an attempt the session locks; calling `updatePaymentMethod`,
  `updateCurrency`, `updateNetwork`, `updatePhoneNumber` or `updateCryptoAsset` throws
  `"A payment is already under way."` Call `await checkout.cancelPayment()` first.
- `cancelPayment()` returns `undefined` on success, `false` when refused or when no attempt is
  active, and throws on network failure. Compare with `=== false`. On `false`, stay on the screen and
  show the `error` message. Refusal reasons: `payment_being_confirmed` (provider has or may have the
  money → hide buttons, wait for `succeeded`; after ~8 s re-show with the message) and
  `payment_check_failed` (provider did not answer → retry shortly). No code means the payment can no
  longer be cancelled (money arrived or the bank already has it).
- Warn once next to the Pay button: "Already approved it? Wait here so you don't pay twice." If a
  second payment arrives for an order that is already paid, do not grant twice (order claim is
  idempotent); flag it for refund.

**Email, name, currency**

- `checkout.updateEmail(email)` only if Kith omitted `customer` at session creation; once an email
  is attached it cannot be changed (`updateName` is separate). Email validation errors surface from
  `confirm()`/`updateEmail` as `error.message`.
- Kith displays the listing currency; no silent conversion. For v1 lock one currency per listing
  (NGN listings → `NGN_CARD`, `NGN_BANK_TRANSFER`, `NGN_OPAY`; USD listings → `USD_CARD`). A future
  currency switcher drives `checkout.currencies` + `updateCurrency()` and must be priced
  server-side with `pricing.currency_options` — never client-converted.

**Verification box**

- Mount `verification` before `confirm()` for card box, split fields, OPay and custom mobile money.
- `checkout.create("verification", { actions: "never" })` hides Bachs' built-in Resend/Cancel so
  Kith renders its own (call `resendVerification()` / `cancelPayment()`).
- `checkout.create("verification", { address: "never" })` + `checkout.confirm({ billingAddress })`
  keeps billing-address fields in Kith's design; only send fields listed in `verification.fields`
  (`line1`, `line2`, `city`, `state`, `postalCode`, `country` — camelCase; `country` is a 2-letter
  ISO code).
- Limits per attempt: 3 PIN submissions, 5 OTP submissions, 3 OTP resends. On the limit, cancel or
  start a new attempt (new session/attempt on the still-open session).

**Method-specific UI (v1: cards, NGN bank transfer, OPay)**

- **Card (NGN or USD)**: composable path uses one `card` box (all currencies) — USD cards never use
  split fields. Payment Element path needs no card work.
- **Bank transfer (NGN, `NGN_BANK_TRANSFER`)**: `confirm()` returns
  `instructions: { type: "bank_transfer", bank, accountNumber, accountName, amount, currency, expiresAt }`.
  Kith renders the transfer screen (copy account number, expiry countdown, "I have sent the money" →
  `checkout.markTransferSent()`, "Try another bank" → `checkout.switchBankAccount()`, "Pay another
  way" → `cancelPayment()` then `updatePaymentMethod()`). A transfer for less than the amount is
  refused by the provider; keep waiting for `succeeded`/webhook.
- **OPay (`NGN_OPAY`)**: mount `verification`, select `opay`, `confirm()` sends the browser to OPay
  and back to `success_url`. On return the `verification` box offers "Continue to OPay" / "Use
  another method" (unless `actions: "never"`). Sandbox skips the OPay page and completes
  automatically. **OPay payments cannot be refunded** — decide whether to offer OPay in v1 (gap #6).
- **Mobile money / crypto**: out of scope for v1; the same composable API applies later
  (`updateNetwork`, `updatePhoneNumber`, `updateCryptoAsset`, crypto deposit `instructions` + QR,
  `cryptoDeposit.status` / `amountReceived` / `amountRemaining`; `collection.underpaid` for partial
  crypto).

**Appearance / design system**

- `appearance: { theme: "bachs" | "night" | "flat", labels: "above" | "floating", inputs: "spaced" | "condensed", variables: { colorPrimary, colorText, fontFamily, borderRadius }, rules: { ".Input": { … }, ".Input:focus": { … } } }`,
  plus `fonts: [{ cssSrc }]` for Kith's web font. Map Kith's design tokens (primary colour, radius,
  font, light/dark) to these variables; `checkout.updateAppearance({ theme: "night" })` toggles dark
  mode at runtime.
- `branding: "never"` hides the "Secured by Bachs" footer in the Payment Element if Kith wants no
  co-brand line; default keeps it.
- Kith owns all surrounding UI: checkout shell, order summary, currency, method selector, Pay
  button (with its loading/disabled states), inline errors, skeletons, "Already approved it? Wait
  here…" note, and the transfer/OPay screens when using composable Elements.

### 5.5 Return page, resume and state mapping

- **Card payments stay on Kith's page** — no redirect; `succeeded` / `failed` events drive UI, then
  poll the Kith order.
- **OPay / 3DS returns** land on `success_url?checkout_id=chk_…&redirect_status=succeeded|processing|failed`.
  The return page resolves the Kith order by `checkout_id`, asks Kith's server for the attempt's
  stored `client_secret`, and calls `window.Bachs().retrieveCheckout(clientSecret)` (or re-runs
  `initCheckout({ clientSecret })`). `redirect_status` is a display hint only; `"processing"` can
  also mean the buyer came back without finishing.
- **Resume after reload / leaving mid-payment**: `GET /api/payments/checkout-session?orderId=…`
  returns the stored `clientSecret`, `checkoutId`, `checkoutOrigin`, `expiresAt` and normalized
  status; the page mounts the Payment Element again with the same `clientSecret` (or shows the
  paid/expired/failed state). `POST /api/payments/checkout-session` restarts a new attempt when the
  old one has expired or failed.
- **Expiry**: sessions last 60 minutes by default (`expires_in_minutes` accepts 1–1440). After
  `expiresAt` the session takes no new payments: **Try again** creates a new session (new
  `reference` attempt suffix) for the same order. A bank transfer sent just before expiry may still
  arrive — the normalized session status maps expired/cancelled to `pending` (not terminal) so the
  webhook can still fulfil.
- **Return page never fulfils.** The `/checkout/:orderId` page only renders and polls the Kith
  order.
- Legacy `?order=<id>&provider=paystack` returns keep working during the drain. For Bachs, the
  `success_url` is `${APP_URL}/checkout/<orderId>` (plus `?token=` for guest Love); the page loads
  the order by id and resolves `checkout_id` server-side from the attempt row — browser query
  params/`redirect_status` are never trusted. Guest access relies on the token, signed-in access on
  the auth header.

| Bachs / Kith state | What the UI shows |
| - | - |
| In-progress session (`open`, no attempt) | Kith checkout form; method selector active |
| `confirm()` → `requires_action` (PIN / OTP / address / 3DS) | Verification box active; button label changes to Submit PIN / Verify code / Verify address; inline errors |
| `confirm()` → `processing` (bank transfer / OPay / issuer) | Transfer instructions or "Approve in OPay / waiting for your bank"; countdown; no double-pay |
| `confirm()` → `requires_payment_method` | Retry/correct the mounted card form |
| `error` | Inline message under the form; field highlighted; retry allowed |
| `succeeded` before webhook | "Confirming your payment…" → poll Kith order |
| Kith order `paid` | Success screen + receipt; creator balance pending until Bachs settles |
| `collection.failed` | Attempt failed, session still open → retry on same session |
| `checkout.expired` / `expiresAt` passed | "Payment session expired" → Pay again (new attempt/new session) |
| OPay/3DS return with `redirect_status` | Return page reads real status via `retrieveCheckout(clientSecret)`; never shows paid on `redirect_status` alone |
| Paid, Bachs not settled (USD card up to 2 days) | Receipt visible; creator balance shows pending settlement |
| Refund `processing` → `paid`/`failed` | Buyer: "Refund on its way" → "Refunded"; failure returns to available |
| Payout `pending`/`processing` → `paid`/`failed` | Creator: "Withdrawal requested" → "Paid"; failed → amount back in wallet |

### 5.6 Creator Studio payout UI (replacing Paystack bank resolve) — implemented

`PayoutSetupCard` (reused on Studio overview and `/studio/payouts`) no longer collects a raw
account number; it runs Bachs hosted onboarding via `startConnectOnboarding('NG')` and redirects
the browser to the returned `payout_destination` link.

States:

1. **Not set up** — "Set up payouts" → server creates/ensures the connected account and a fresh
   `payout_destination` link (`refresh_url` = `/studio/payouts?connect=refresh`, `return_url` =
   `/studio/payouts?connect=return`) and redirects immediately. Legacy non-Bachs `creator_accounts`
   rows transition to Bachs on this upsert.
2. **Pending approval** — Bachs account exists but `payouts` capability is not active yet (or
   status is empty/`pending`/`unrequested`): "Finish payout setup", "Resume payout setup" and
   **Check status** (`getConnectStatus()`). Returning via `?connect=return|refresh` shows
   "Checking your payout setup with Bachs…", calls `getConnectStatus()`, invalidates
   `['creator-balance']`, toasts the result and strips the query param; returning does not by itself
   mean success.
3. **Ready** — `account.ready` true: shows account name, bank name and last 4, "Change payout
   account" / "Switch to Bachs payouts", and "Bank details are verified by Bachs". Balances:
   available, on-hold (Kith hold), pending settlement, lifetime.
4. **Withdraw** — amount input with min ₦1,000, fee disclosure (`balance.payoutFeeCents`, only
   charged/disclosed when `account.provider === 'bachs'`; legacy Paystack accounts show fee 0).
   Max = `available − fee`; "Use full balance" sets `withdrawableCents / 100`; shows payout fee and
   total debit; provider label is `NGN · Bachs` (or the account's provider). Confirm →
   `POST /api/payments/withdraw` → ledger reserves amount + fee → manual `POST /v1/payouts` with
   `X-Account-Id`. History shows `fee_cents`; earnings rows label the provider from
   `earning.provider`; Paystack copy removed.
5. **Restricted/action needed** — `payoutsStatus` is `restricted`/`rejected`/`unsupported`: shows
   the Bachs reason (`payoutsStatusReason`, stored from `account.updated` / `capability.updated` /
   payout-destination status webhooks) and an "Update bank details" button that opens a fresh
   account link.
6. Only the account name, bank name/code and last 4 digits are stored/displayed; raw bank details
   stay inside Bachs. Payouts remain behind the 7-day Kith ledger hold (application-level gate on
   manual payouts) and `PAYOUTS_COMING_SOON`.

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

## 6. Code/module structure (v1 implemented)

Implemented on `feat/bachs-payment-replacement` (uncommitted when this note was written):

| Area | Files |
| - | - |
| Bachs client | `api/_lib/bachs.ts` — config from `BACHS_API_KEY` (sandbox/live origins, no `BACHS_MODE`), minor-unit ↔ decimal-string conversion (no floats), typed checkout/account/account-link/payout/transfer/refund APIs, V2 + legacy webhook signature verification |
| Provider adapter | `api/_lib/paymentProviders.ts` — `bachs` provider, `checkoutOrigin` per key mode, `providersForCurrency` prefers Bachs only when enabled for the currency and otherwise falls back to other active providers; `bachsResultFromSession` normalization |
| Engine | `api/_lib/payments.ts` — embedded checkout (`createCheckout`, `getBachsCheckoutSession`, `restartBachsCheckout`), webhook handler (`handleBachsWebhook`; verify raw body, dedupe `bachs:<event id>`, re-fetch session from Bachs before fulfilment, 5xx on processing error), connected accounts (`ensureBachsSellerAccount`, `startConnectOnboarding`, `getConnectStatus`), payouts (`requestWithdrawal`, `bachsPayoutFeeCents`), refunds (`createRefund` supports Paystack + Bachs), `getCreatorBalance` (fee + status reason). `isPaystackOnlyKind` keeps monthly memberships/platform subscriptions on Paystack. |
| API routes | `api/_lib/apiApp.ts` — raw-body `POST /api/payments/bachs-webhook`, `GET/POST /api/payments/checkout-session` (owner/guest-token authorized) |
| Schema | `supabase/migrations/20261231000000_bachs_payments.sql` — **unapplied**: `bachs_checkout_sessions`, `payment_events` Bachs columns, `orders.provider_charge_id`/`processing_fee_minor`, `creator_accounts` Bachs columns + `payouts_status_reason`, `creator_payouts.fee_cents`/`provider_payout_id`, 4-arg `request_creator_payout(p_amount_cents, p_currency, p_fee_cents)`, 8-arg `request_creator_refund` |
| Frontend checkout | `src/features/checkout/BachsCheckout.tsx` (route `/checkout/:orderId` in `src/App.tsx`), `useBachsCheckout.ts`, `bachsElements.ts` (plain-script loader, `window.Bachs` types), `bachsAppearance.ts`; redirect callers use `checkoutUrlFor` from `src/lib/payments.ts` |
| Payout UI | `src/features/studio/PayoutSetupCard.tsx` (Bachs hosted onboarding + statuses), `src/pages/studio/StudioPayouts.tsx` (fee-aware withdrawal, `?connect=return|refresh` refresh, provider labels, history fee), `src/lib/payments.ts` (`PaymentProviderId` includes `bachs`, session APIs, `payoutFeeCents`, `payoutsStatusReason`, `fee_cents`) |
| Copy | User-facing Paystack copy replaced with Bachs/generic provider wording in marketplace/refund/settings/love/community/studio UI; recurring-billing Paystack copy stays (D6) |
| Tests | `tests/bachs.test.ts` (config, money, payloads incl. `platform_fee` vs `transfer_data.amount`, no `X-Account-Id` on checkout, payouts/refunds/transfers, webhook signatures), `tests/paymentProviders.test.ts` (resolution/fallback/session normalization), `tests/paymentsEngine.test.ts` (embedded destination checkout, localhost refusal, signed V2 webhook fulfilment + replay dedupe, unpaid-session non-fulfilment, bad signature) |

Design-time suggested shape (kept for reference; v1 keeps the Bachs client in one module rather
than `api/_lib/bachs/*`):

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

Environment (added to `.env.example`; `PAYSTACK_*` stays for recurring memberships, fallback and
in-flight orders):

| Variable | Required | Meaning |
| - | - | - |
| `BACHS_API_KEY` | yes | `sk_sandbox_…` or `sk_live_…`. Server only — never exposed to the browser. |
| `BACHS_API_BASE` | no | `https://sandbox-api.bachs.io` (default when the key starts `sk_sandbox_`) or `https://api.bachs.io` (when `sk_live_`). Must match the key or requests fail auth. |
| `BACHS_WEBHOOK_SECRET` | yes | Signing secret of Kith's webhook endpoint (used for `X-Bachs-Signature-V2`); during rotation the old secret stays valid for 24 h. |
| `BACHS_CURRENCIES` | no | Comma-separated collection currencies Kith offers; default `NGN,USD`. |
| `BACHS_CHECKOUT_ORIGIN` | no | Browser Elements script/CSP host. Defaults from mode: `https://sandbox-checkout.bachs.io` (sandbox) or `https://checkout.bachs.io` (live). Returned to the checkout page as `checkoutOrigin` so the frontend needs no build-time Bachs env. |
| `PAYMENT_PROVIDER` | no | `bachs` default; `paystack`/`stripe` only while in-flight orders drain. |

- Shared existing variables stay: `PLATFORM_FEE_BPS`, `PAYOUT_HOLD_DAYS`, `PAYOUTS_COMING_SOON`,
  `APP_URL` (used to build `success_url`; must be a public origin — localhost is refused, use a
  tunnel).
- **No publishable key** and no `VITE_*` Bachs key: embedded Elements authenticates with the
  per-session `client_secret` minted server-side, and the script origin is chosen per session from
  the key mode.
- There is no separate `BACHS_MODE` variable: the environment follows `BACHS_API_KEY`'s prefix
  (`sk_sandbox_` / `sk_live_`) and `BACHS_API_BASE`.

Frontend structure (implemented v1):

```
src/features/checkout/
  BachsCheckout.tsx        # Kith-owned checkout page: summary, loading/paid/expired/failed/active states, auto-redirect, Try again
  useBachsCheckout.ts      # loads /v1/bachs.js for checkoutOrigin; elements/create("payment")/mount/confirmPayment; polls Kith order; restart
  bachsElements.ts         # window.Bachs types + plain-script loader (no type="module")
  bachsAppearance.ts       # Kith design tokens -> Elements appearance (theme, variables, rules, fonts)
```

Composable Elements (custom method chooser, card/split fields, verification box,
`BankTransferPanel`) is Phase 2 and not built.

Database migration actually shipped (`supabase/migrations/20261231000000_bachs_payments.sql`):

- `bachs_checkout_sessions` — one row per checkout attempt (`order_id`, `attempt`, `reference`,
  `checkout_id`, `client_secret`, `status`, `currency`, `amount_minor`, `expires_at`, timestamps).
- `orders`: `provider = 'bachs'`, `provider_checkout_id`, `provider_charge_id`,
  `provider_reference` (reference = `<orderId>-<attempt>`), `processing_fee_minor`.
- `payment_events`: provider-generic audit rows keyed `bachs:<event id>`.
- `creator_accounts`: Bachs columns (`provider_account_id`, `payout_destination_id`,
  `payouts_status`, `payouts_status_reason`, `requirements_outstanding`, …). The separate
  `payment_accounts`/`wallet_*` tables from the design are not created in v1.
- `creator_payouts`: `fee_cents`, `provider_payout_id`; `request_creator_payout` gains `p_fee_cents`
  (reserves `amount + fee`, failed payout restores both); `request_creator_refund` 8-arg variant.
- Not yet in schema: `platform_fee_records`, `transfers`, `payouts.destination_id/total_debited`,
  `refunds`/`disputes` Bachs tables, subscription Bachs columns (Phase 2/3).

`paystack-webhook` and verification stay live while `provider = 'paystack'` orders drain; both
providers share `fulfilOrder` and the ledger.

---

## 7. Gaps, risks and open questions to verify in sandbox first

| # | Item | Impact | Action |
| - | - | - | - |
| 1 | Subscription checkout + `transfer_data`/`platform_fee` is undocumented | Creator split on monthly memberships may not be automatic | Sandbox test; if unsupported, platform collects subscription invoices and pays creators via `POST /v1/transfers` after settlement |
| 2 | NGN recurring subscriptions unsupported (USD cards only) | Monthly naira community memberships cannot move to Bachs | Keep Paystack for those, or explicit USD repricing decision (D6) |
| 3 | USD card cost (5% + $0.40 + 1.5% + $0.03) vs 10% fee | Loss on small USD sales | Pricing floor, NGN pricing, or customer-pays-fee setting |
| 4 | `fees.collector = platform` is irreversible per account | ₦50 payout fee bearer cannot be changed later | **Resolved (D4): creator bears it** — omit `fees.collector`; never open live accounts with `platform` |
| 5 | Refund/dispute comes out of platform balance; refund fails if balance is short | Treasury/negative platform balance risk | Keep a buffer; don't sweep platform balance; alert on low balance |
| 6 | OPay and virtual-account deposits are not refundable via API | Buyer-protection/support policy | Either keep OPay off in v1 or document the policy |
| 7 | `success_url` cannot be localhost (even sandbox) and is still required for embedded sessions (OPay / some 3DS cards redirect to it) | Local dev returns and the hosted fallback break | Use a public tunnel even for embedded checkout testing; there is no localhost exception |
| 8 | Checkout `reference` is unique per org forever (even after expiry) | Reusing a Kith order id or an expired session's reference on retry is rejected | Use `<orderId>-<attempt>` (attempt increments per session); store `provider_reference`; `metadata.orderId` is the canonical link |
| 9 | Disputes/dispute fees are new (Paystack disputes were not implemented) | New ops workflow needed | Plan evidence upload + deadline tracking in Phase 2/3 |
| 10 | Connected-account events need `event_source: "all"`/`connect` | Missing it means silence on seller accounts | Set explicitly on the webhook endpoint; test with a connected-account event |
| 11 | Whether direct charges (`X-Account-Id`, seller is merchant of record) are ever needed | Current model is Kith merchant of record | Keep marketplace (D1); revisit only if Kith wants sellers as merchant of record |
| 12 | Legal: holding creator funds on their connected balance before Kith's 7-day hold | Regulatory/accounting review | Review Option A (platform holds + delayed transfer) vs Option B (destination charge) before Phase 1 |
| 13 | Bachs Elements is one-time payments only | No embedded recurring checkout; subscriptions cannot use the v1 checkout page | Keep NGN monthly memberships on Paystack (D6); when subscriptions move, start them from a **hosted checkout** (`checkout_url`) for the recurring product |
| 14 | Elements script constraints: plain `<script>` (no `type="module"`), checkout host in `script-src` and `frame-src`, and `/bachs.js` (overlay) must not load alongside `/v1/bachs.js` | Checkout fails to mount or iframes are blocked if CSP/loading is wrong | Server returns `checkoutOrigin` per key mode; extend Kith CSP for that host; load only `/v1/bachs.js` on the checkout page |
| 15 | Split card fields (`cardNumber`/`cardExpiry`/`cardCvc`) work for NGN cards only | USD card checkout breaks if built with split fields | v1 uses the drop-in Payment Element (handles NGN and USD); only use a `card` box if moving to composable Elements |

---

## 8. Suggested phases

1. **Phase 0 — sandbox validation (no user impact).** Sandbox account, `BACHS_API_KEY`, webhook
   endpoint on a tunnel, probe items in §7, especially subscription split behavior, corridor
   availability for NGN/USD, connected-account creation with payout-only + `dashboard: none`,
   payout-destination link flow, refund flow, payout fee behavior; and an embedded Elements spike:
   `ui_mode: "embedded"` session, drop-in Payment Element with NGN card + bank transfer + OPay and
   USD card, `success_url` through the tunnel for OPay/3DS return, CSP for the checkout host.
2. **Phase 1 — one-time payments on Bachs in sandbox → live, embedded checkout.** *(Code written
   on `feat/bachs-payment-replacement`; migration unapplied and sandbox/live verification still
   pending. Remaining Phase 1 steps: apply `20261231000000_bachs_payments.sql`, configure
   `BACHS_API_KEY` / `BACHS_WEBHOOK_SECRET` / tunnel `APP_URL`, subscribe the webhook with
   `event_source: "all"`, allow the checkout host in CSP `script-src` + `frame-src`, run a sandbox
   payment + payout + refund, then swap to live keys.)* Bachs client +
   webhook receiver + Kith-owned checkout page with **embedded Bachs Elements** (v1: drop-in Payment
   Element) for `product`, `event_ticket`, `event_boost`, `product_boost`, one-time
   `community_membership`; destination split; creator connected accounts + payout-destination links;
   payouts via `X-Account-Id`; refund clawback; ledger + reconciliation; provider feature flag
   (`PAYMENT_PROVIDER=bachs`) with Paystack draining in-flight orders. Hosted checkout is wired only
   for the subscription fallback, not as a one-time path.
3. **Phase 2 — full custom UI + parity.** Composable Elements (Kith-owned method chooser, card box /
   split NGN fields, verification box, bank-transfer and OPay screens) if the v1 drop-in widget does
   not give Kith enough control; Studio payout UI polish; admin webhook/refund/dispute queues;
   receipts with Bachs refs; decide and implement subscriptions path (USD cards via Bachs products /
   hosted subscription checkout + customer portal, or keep Paystack for NGN monthly).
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
