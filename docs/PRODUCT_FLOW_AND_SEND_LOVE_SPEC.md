# Product Creation Flow + Send Love — Spec

Status: product flow shipped; Send Love MVP shipped (see Implementation status)
Scope: digital products and services only. Physical goods are explicitly out of scope.

---

## Part 1 — Product creation flow

### 1.1 Problem

The current editor (`src/pages/ProductEditor.tsx`) is one generic 4-step wizard —
**Details → Delivery → Curriculum → Price & publish** — used by all nine sellable types.
The product type is chosen on step 0 and then mostly ignored:

- Every non-service type gets the same single "Main file" upload.
- The curriculum editor renders for every type, even when it is meaningless.
- Pricing is a single `price_cents`, so variants, license tiers, bundles and service
  deposits have nowhere to go.
- The publish checklist is advisory; `save('publish')` does not enforce it.
- One shared `kith:product-draft:new` slot means an abandoned draft can be restored into
  a different product.

The flow is organised around a generic listing, not around how the product is fulfilled.
That is the root cause of the "unstructured" feeling.

### 1.2 Goals

1. A creator should immediately understand what they are selling and what is required.
2. Each product type should ask only for the fields that type actually needs.
3. Publish readiness should be explicit and enforced.
4. The buyer surface should match the delivery model.
5. New types should be added by configuration, not by new branches in one large component.

### 1.3 Product taxonomy

Group the nine existing types (plus bundles) into six delivery families. The family,
not the individual type, drives the flow.

| Family | Types | Delivery model |
|---|---|---|
| Download | e-book, template, design asset | One or more files, delivered on purchase |
| Knowledge | course, video | Lessons or files, optionally streaming |
| Listening | music / audio | Tracks, preview clips, formats |
| Tool | app | Access method, licence, updates |
| Service | service | Scoped work, manual delivery |
| Bundle | bundle (new) | Two or more existing listings |

`other` remains a fallback with the Download flow.

### 1.4 Type-first entry

Replace the title-first form with a first screen that asks **"What are you selling?"**
using large cards grouped by family. Selecting a card:

- sets the type and therefore the step list;
- pre-fills sensible defaults (free/paid, visibility, required fields);
- updates the editor's step count and labels.

Title, tagline and description move to step 2, after the type is known.

### 1.5 Config-driven steps

Define one config object per type/family that declares:

- `steps` — ordered step ids and labels;
- `requiredFields` — what must be present before publish;
- `deliveryKind` — file, lessons, tracks, access, scope, bundle;
- `attributes` — structured, type-specific fields;
- `cardRenderer` / `previewRenderer` — how it looks as a card;
- `buyerSurface` — what the product page shows after purchase.

The wizard renders from this config. This is the structural fix: no new `isService`-style
branches.

### 1.6 Screen-by-screen flow

1. **Type** — family cards; optional "Start from a previous listing" for bundles.
2. **Basics** — title, tagline, description (with AI assist), tags, cover with a live
   card preview using the real type renderer.
3. **Delivery** — type-specific (see 1.7).
4. **Offer** — what's included, licence or service terms, refund policy.
5. **Price** — free / one-time / variants; service pricing (fixed, deposit or hourly); who
   pays the platform fee.
6. **Review & publish** — live buyer-page preview, enforced checklist with per-step
   fix links, save-draft-and-exit.

Steps 2–4 may collapse for simple types so a template is a three-step flow, not six.

### 1.7 Per-type delivery requirements

| Type | Delivery step captures | Minimum to publish |
|---|---|---|
| E-book | File, format(s), page count, preview chapter | File + cover |
| Course | Curriculum, preview lesson, resources | ≥ 1 lesson or file |
| Template / asset | File(s), compatible tools, formats, licence tier | File |
| Music | Tracklist, per-track preview, formats, usage licence | ≥ 1 track + preview |
| Video | File or streaming URL, runtime, resolution | File or URL |
| App / tool | Access URL, licence-key handling, platforms, update policy | Access method |
| Service | Scope, deliverables, turnaround, revisions, intake questions, capacity | Scope + turnaround |
| Bundle | Member listings, contents list | ≥ 2 listings |
| Other | File(s) + short description | File |

### 1.8 Pricing model

Today there is a single `price_cents`. Minimum viable extension:

- **Free** or **one-time** price (existing behaviour).
- **Variants** — e.g. personal vs commercial licence, basic vs bundle, each with its own
  price and delivery set.
- **Service pricing — all three modes, selectable per listing:**
  - **Fixed** — one price for the whole scope.
  - **Deposit** — a percentage or fixed amount up front, remainder invoiced on delivery.
  - **Hourly** — an hourly rate with a minimum number of hours.
- **Compare-at price** — optional, for promotions.

Do not model subscriptions in this flow; subscriptions belong to a separate product type
if/when they ship.

### 1.8.1 Who pays the platform fee

Every **paid** product creation flow — all six families, digital or service — gets a
**fee responsibility** choice on the Price step. Free listings show no fee choice because no
fee applies. For a service sold on a deposit, the fee applies to the amount collected now.

- **Seller absorbs the fee** (default, current behaviour) — the buyer pays the listed price
  and the platform fee is deducted from the seller's payout.
- **Buyer covers the fee** — the listed price is the seller's amount and the platform fee is
  added at checkout as a separate, clearly labelled line.

Requirements:

- The choice is stored per listing and shown in the editor summary.
- The buyer always sees the fee as its own line, never hidden inside the price.
- Checkout computes the total server-side from the listing's setting; the browser does not
  send fee responsibility or totals.
- Ledger entries record seller amount and platform fee separately, as they do today.
- Changing the setting on a published listing applies to future sales only; existing orders
  keep their recorded amounts.
- For Send Love, the same option exists on the page (see 2.7), and the giver can also cover
  the fee on a one-off contribution.

### 1.8.2 Price display rules (addendum)

The fee choice means a listing has two prices. They must never be confused:

| Term | Meaning |
|---|---|
| **List price** | The seller's amount. What the seller is asking for. |
| **Platform fee** | Percentage of the list price, rounded to the nearest minor unit. |
| **Buyer total** | What the buyer actually pays: list price + fee if the buyer covers it, otherwise list price. |
| **Seller net** | List price minus fee if the seller absorbs it, otherwise list price. |

**Rule 1 — Buyers only ever see the buyer total.**
Every buyer-facing surface shows the amount that will leave the buyer's account:
marketplace cards, search results, the product page, share cards, related products, the
checkout button, and the payment confirmation. If the buyer covers the fee, the card shows
the inflated total, not the seller's list price. Never show a lower number and surprise the
buyer at checkout.

**Rule 2 — Sellers see both, clearly labelled.**
The editor and studio show the list price, the fee, the buyer total and the seller net as
separate rows. The editor's Price step previews the buyer total live as the seller types.

**Rule 3 — Checkout always itemises.**
The payment sheet shows: item price, platform fee, total. When the seller absorbs the fee,
the fee line is absent (the buyer pays the list price) and the fee appears only in the
seller's payout breakdown.

**Rule 4 — Receipts and ledgers keep all three numbers.**
Every order stores list price, fee and buyer total separately. Creator dashboards and
payouts report seller net and platform fee; never derive one from the other at read time.

**Rule 5 — Variants show the lowest buyer total.**
A listing with variants shows "From ₦X", where X is the cheapest variant's buyer total.
The product page lists each variant's buyer total.

**Rule 6 — Services show what is due now.**
For a deposit listing, the card and product page show the deposit's buyer total, labelled
"Deposit". For hourly listings, show the hourly buyer total with "per hour" and the
minimum, labelled. The full scope total is shown on the product page, not the card.

**Rule 7 — Free listings show "Free".**
No fee line, no total. A free listing never displays a fee.

**Rule 8 — Formatting.**
Format with the existing `formatPrice` helper so currency and minor units stay consistent.
The fee is computed by `computeFee` and rounded to the nearest minor unit (half up), matching the
server exactly; never round a fee differently on the client. Display whole naira without decimals.

**Rule 9 — Changing the fee setting updates the buyer total, not the list price.**
After a published listing switches fee responsibility, cards and pages show the new buyer
total immediately. Existing orders keep the numbers recorded at purchase.

**Rule 10 — Send Love targets are net.**
A page's target is the amount the beneficiary wants to receive (net). Progress counts net
credited to the ledger. The contribution sheet shows the giver's gross total including any
fee; the public page shows net raised against the target. The two are labelled "you pay"
and "goes to the page".

### 1.9 Publish rules (enforced, not advisory)

Publish is blocked unless:

- every `requiredField` for the type is present;
- delivery minimums in 1.7 are met;
- price is valid and in NGN (USD checkout remains paused);
- the creator has an active payout destination if the listing is paid and withdrawals are
  enabled.

The checklist becomes the source of truth for these checks. Remove the decorative
`required: false` labels or make the checklist reflect the real rules.

### 1.10 Edge cases and guardrails

- **Type change on a published listing** — warn and require confirmation, because it
  changes what existing buyers see and may invalidate delivery.
- **Drafts** — key drafts per product id, and for new products either a generated draft id
  or a "Resume draft / Start fresh" prompt. Remove the single shared `new` slot.
- **Partial edits** — keep the existing autosave-unsaved-changes behaviour, but scope it to
  the current draft id.
- **Cover aspect ratio** — decide one ratio (cards render 4:3) and use it everywhere;
  update the conflicting 16:9 hint.
- **Labels** — align editor type labels with marketplace labels ("Audio" vs "Music",
  "Design assets" vs "Asset").
- **Currency** — keep NGN-only at launch; do not offer a USD option that cannot check out.
- **Legacy rows** — keep the existing fallback to `other` for unknown types.

### 1.11 Data implications (for later, not this doc)

- `products.product_type` already has a CHECK constraint covering the nine types; add
  `bundle` if bundles ship.
- Variants need a child table (e.g. `product_variants`) with price, delivery refs and
  licence.
- Structured attributes need either a JSONB column or a per-family attribute table.
- `product_files` currently holds one row per product because the sync helper replaces it;
  multi-file delivery needs position-aware storage and upload UI.

### 1.12 Success measures

- Time to publish a first listing.
- Publish-without-required-fields rate (should approach zero).
- Draft abandonment rate.
- Edit-after-publish rate (type changes and delivery changes).
- Support questions about "what do I upload / why is this step here".

---

## Part 2 — Send Love

### 2.1 Concept

**Send Love** is a shareable gift page. A creator or member creates a page for anything —
a specific item, a goal, a celebration or a special occasion — adds an image, sets a total
amount, and shares a link. Anyone can gift the full amount or contribute any amount they
choose. Inspired by Lauren.

It is a lightweight, viral, social-money surface. It is **not** a product listing and should
not borrow the product wizard. A page should be creatable in under a minute.

### 2.2 Positioning

- **For the owner:** turn a moment into a fundable page — birthday, wedding, baby shower,
  graduation, memorial, team gift, new studio equipment, a course fund.
- **For the giver:** give money without awkward bank transfers, with a message and an
  optional public thank-you.
- **For the platform:** a low-friction acquisition loop that brings new people into the
  market and the payout system.

Naming note: the codebase already has an **XP gift** feature in messaging. Money gifting must
be named and modelled separately ("Send Love" / love pages / contributions) to avoid
confusion in code, UI and analytics.

### 2.3 Page types

| Page type | Use | Notes |
|---|---|---|
| Item | Fund a specific product or purchase | Can link to a marketplace listing |
| Goal | Fund an amount toward an outcome | Progress bar, optional deadline |
| Celebration | Birthday, wedding, baby shower, graduation | Occasion theme, optional date |
| Occasion / memorial | Sympathy, farewell, milestone | Softer visual treatment |
| Open | No target, just "send love" | Optional target; acts as a tip jar |

The page type changes copy and visuals, not the money mechanics.

### 2.4 Creation flow (five short steps)

1. **What is it for?** — pick page type / occasion, title.
2. **Image and story** — cover image, short description, optional recipient name.
3. **Amount** — target amount (optional for Open), currency (NGN), optional deadline.
4. **Settings** — visibility (unlisted by default), allow anonymous gifts, show/hide
   contributor names, allow messages, allow overfunding.
5. **Share** — link, QR code, and share card preview.

Required: title, image, currency. Everything else optional. Auto-save as a draft page.

### 2.5 Public page layout

- Cover image, title, occasion badge, short story.
- Progress: raised / target, contributor count, days left (if any).
- Primary CTA: **Send love**.
- Suggested amounts (e.g. ₦2,000 / ₦5,000 / ₦10,000 / custom) and "Gift the full amount"
  when the remaining balance is known.
- Recent contributions with optional messages and names.
- Share controls.
- Trust footer: how money is handled, payout timing, support link.

The page must render well as an Open Graph / social card, since most traffic arrives from
a shared link.

### 2.6 Contribution flow

1. Choose amount — full remaining, a suggestion, or any amount within min/max.
2. Giver details — **name and email are required; phone number is optional.**
3. Optional public name (or give anonymously) and optional message. Anonymous mode hides the
   name publicly but still records a contact for receipts and refunds.
4. Pay via Paystack (NGN).
5. Confirmation and share prompt.

Guest checkout is supported in MVP: a contributor does not need an account. Collect name,
email and optional phone at contribution time, store them against the contribution, and send
the receipt to the email. Signed-in contributors reuse their profile details.

Design decisions to confirm:

- **Guest giving.** Supported in MVP. The current checkout requires a signed-in user and
  `orders.buyer_id` is `NOT NULL`, so guest contributions need an explicit guest path:
  an optional contributor id plus stored name/email/phone. Do not weaken this for any other
  order kind.
- **Who receives the money.** For an item page linked to a listing, pay the listing's
  creator. For a goal/celebration owned by a member, pay the page owner. Do not auto-buy
  products in MVP; the owner fulfils or withdraws.
- **Fees.** Send Love uses the same fee-responsibility model as products (1.8.1): the page
  owner chooses whether the page absorbs the platform fee or givers cover it. In addition,
  a giver can override and cover the fee for a single contribution. The page shows both
  amounts before payment.
- **Overfunding.** Recommended: allow it, show it clearly, and let the owner keep the
  surplus or disable further contributions once the target is met. Make it a page setting.

### 2.7 Money and settlement

- Launch NGN-only, consistent with the current checkout.
- Model a contribution as a new order kind (e.g. `love_contribution`) with a server-side
  validated amount.
- The existing checkout is deliberately server-authoritative: the browser never supplies
  price. Send Love is the one place the giver chooses the amount, so the server must accept
  an amount **only for this kind**, clamp it to min/max and the remaining balance (if
  capped), recompute fees, and reject mismatches. Do not relax this for other kinds.
- `order_items` cannot represent a contribution: it requires `product_id` and is unique per
  `(order_id, product_id)`. Use a dedicated `love_contributions` table keyed to the order,
  and credit the beneficiary through the existing `creator_ledger` with the same
  `available_at` hold window as sales.
- Refunds, chargebacks and failed payments use the existing refund and webhook paths.
- Payouts use the existing payout destination and ledger balance.

### 2.8 Permissions and moderation

- Pages are unlisted by default; only the link grants access.
- Optional public discovery is a later, moderated surface.
- Contributor names and messages are opt-in; anonymous mode always available.
- Report and hide tools for messages; owner can hide a contribution message without
  affecting the money.
- Images are moderated for public pages using the existing media pipeline.
- Rate-limit page creation and contributions per account/IP.

### 2.9 Edge cases

- Page deleted or expired with money raised — keep funds withdrawable, archive the page,
  explain in the UI.
- Target reached mid-checkout — either accept the extra (overfunding on) or fail gracefully
  with a clear message (overfunding off).
- Currency locked once the first contribution lands.
- Owner changes payout destination mid-campaign — allowed, but show the change to
  contributors in the activity feed.
- Recipient is not a platform user — MVP pays the page owner, who delivers.
- Duplicate webhooks — rely on the existing idempotent order fulfilment.

### 2.10 MVP vs later

**MVP**
- Create page (image, title, target, occasion, deadline).
- Share link + social card.
- Contribute full or custom amount, signed in or as a guest (name + email required, phone
  optional).
- Fee responsibility set on the page, with per-contribution override.
- NGN via Paystack.
- Progress, contributor list, messages.
- Ledger credit and existing payouts.
- Unlisted pages, anonymous gifts, basic reporting.

**Later**
- Public discovery of pages.
- Recurring contributions.
- Team/collaborative pages and co-funding.
- Physical item registry with merchant links.
- Multi-currency.
- Automated thank-you messages and receipts.

### 2.11 Success measures

- Page creation → first share rate.
- Share → visit rate.
- Visit → contribution conversion.
- Average contribution and full-funding rate.
- New-signup attribution from contribution links.
- Refund and chargeback rate.

---

## Build order

1. **Product flow quick wins:** type-first entry, hide curriculum for non-course types,
   enforced checklist, per-product draft keys, cover/label consistency.
2. **Fee responsibility:** add the seller-absorbs / buyer-covers choice to every product
   flow, surfaced as a separate line at checkout.
3. **Product flow structure:** type config, type-specific delivery fields, multi-file
   storage, live card preview.
4. **Pricing:** variants and the three service pricing modes.
5. **Send Love MVP:** page creation, public page, guest contribution checkout, ledger credit.
6. **Send Love growth:** discovery, sharing, recurring and team pages.

## Implementation status

Low-risk product-flow set — implemented:

- [x] Type-first entry with a family-grouped picker (`PRODUCT_FAMILIES`).
- [x] Type shown as a summary on Details with a Change action.
- [x] Curriculum step only for courses/video, or when lessons exist.
- [x] Publish blocked until required checklist items are done; missing items open the right step.
- [x] Description and cover treated as required and labelled consistently.
- [x] Per-listing drafts for new products, keyed and preserved in the URL; legacy draft kept.
- [x] Cover guidance aligned to 4:3 in the editor and studio checklist.
- [x] Fee responsibility per listing (`products.fee_payer`), defaulting to the seller. The server
      prices the buyer total and seller net, and cards, product pages and checkout show the
      fee-inclusive amount with the platform fee called out.
- [x] Buyer-fee checkout test covering gross total, fee and seller net.
- [x] Service pricing modes: fixed total, deposit (percentage or fixed amount up front) and
      hourly with a minimum. Checkout collects only the amount due now, and cards/pages label
      the deposit or hourly rate. Non-services stay on the single fixed price.

Send Love MVP — implemented:

- [x] `love_pages` and `love_contributions` with RLS, plus a `love_contribution` order kind.
- [x] Five page types (goal, celebration, occasion, item, open) with a title, story, 4:3 cover,
      optional target and deadline, and unlisted/public visibility.
- [x] Public page at `/love/:id`, reachable by link when unlisted; drafts stay owner-only.
- [x] Owner hub (`/love`) and editor (`/love/new`, `/love/:id/edit`), with publish requirements,
      share/copy link, archive and per-gift message moderation.
- [x] Send Love is offered inside the new-listing type picker (`/studio/products/new`) and from
      the Studio Products header, so it is a creation option rather than only a separate hub.
- [x] Full-amount or custom-amount gifts, with suggestions, "gift the full amount", and a
      server-clamped remainder when overfunding is off.
- [x] Per-contribution fee responsibility: the page sets the default (`buyer` or `seller`) and a
      giver can cover the fee; the dialog shows exactly what the giver pays and what reaches the page.
- [x] Guest checkout with required name and email and optional phone; signed-in members reuse
      their account email for provider verification.
- [x] Progress counts contribution `net_cents`, matching the host's ledger credit. A random
      receipt token lets guests poll payment status without an account.
- [x] Engine tests for buyer-pays, seller-pays, remainder clamping, guest buyer/token creation and
      paid-contribution grant.

Still to build: type-specific delivery fields, multi-file delivery, variants, and the Send Love
growth set (discovery, recurring/team pages). Send Love MVP also leaves QR codes, generated
share-card images, transactional receipt email and a report surface for later. The Send Love
migrations must be applied before deploy.

## Resolved decisions

1. **Service pricing:** all three modes — fixed, deposit and hourly — selectable per listing.
2. **Fee responsibility:** a "who pays the platform fee" option exists in every product
   creation flow, not only Send Love. The buyer always sees the fee as a separate line.
3. **Send Love checkout:** guest checkout is supported, collecting name and email (both
   required) and phone (optional).
