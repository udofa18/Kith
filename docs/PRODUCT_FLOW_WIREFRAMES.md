# Product Creation Flow + Send Love — Wireframes

Companion to `PRODUCT_FLOW_AND_SEND_LOVE_SPEC.md`.
Text wireframes only; no source changes. Layout is structural, not visual design.
Desktop content width matches the current editor (~880px); every frame stacks on mobile.

Legend: `[ Button ]` action · `( )` radio · `[x]` checked · `▾` dropdown · `…` truncation

---

## Part A — Product creation

### A1. Type picker (new first step)

```
┌──────────────────────────────────────────────────────────────────────┐
│  ← Back                                              Autosave is on   │
│  New listing                                                          │
│  Step 1 of 6                                                          │
│                                                                       │
│  What are you selling?                                                │
│  This decides what we ask for next.                                   │
│                                                                       │
│  DOWNLOAD                                                             │
│  ┌────────────────┐ ┌────────────────┐ ┌────────────────┐            │
│  │  E-book        │ │  Template      │ │  Design asset  │            │
│  │  PDF, EPUB     │ │  Notion, Figma │ │  Icons, packs  │            │
│  └────────────────┘ └────────────────┘ └────────────────┘            │
│                                                                       │
│  KNOWLEDGE                    LISTENING              TOOL             │
│  ┌────────────────┐ ┌────────────────┐ ┌────────────────┐            │
│  │  Course        │ │  Music/Audio   │ │  App / tool    │            │
│  │  Lessons       │ │  Tracks        │ │  Access + key  │            │
│  └────────────────┘ └────────────────┘ └────────────────┘            │
│  ┌────────────────┐                                                   │
│  │  Video         │           SERVICE                               │
│  │  File or link  │           ┌────────────────┐                     │
│  └────────────────┘           │  Service       │                     │
│                               │  Scoped work   │                     │
│                               └────────────────┘                     │
│                                                                       │
│  BUNDLE                                                               │
│  ┌──────────────────────┐                                             │
│  │  Bundle two listings │                                             │
│  └──────────────────────┘                                             │
│                                                                       │
│  Other ▸                                                              │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

Selecting a card highlights it and enables Continue. No title field yet.

---

### A2. Basics

```
┌──────────────────────────────────────────────────────────────────────┐
│  ← Back                    New listing · E-book        Autosave on   │
│  Step 2 of 6 — Basics                                                 │
│                                                                       │
│  ┌────────────────────────────────────────┐  ┌────────────────────┐  │
│  │ Title                                  │  │ LIVE CARD PREVIEW  │  │
│  │ [ The Quiet Launch                  ]  │  │ ┌────────────────┐ │  │
│  │                                        │  │ │                │ │  │
│  │ Tagline                     optional   │  │ │    cover       │ │  │
│  │ [ A 30-day guide to shipping softly ]  │  │ │                │ │  │
│  │                                        │  │ ├────────────────┤ │  │
│  │ Description                optional    │  │ │ E-book         │ │  │
│  │ ┌────────────────────────────────────┐ │  │ │ The Quiet...   │ │  │
│  │ │                                    │ │  │ │ ₦7,500         │ │  │
│  │ │                          [Sparkles]│ │  │ │ buyer total    │ │  │
│  │ └────────────────────────────────────┘ │  │ └────────────────┘ │  │
│  │ [ Write it for me ]                    │  │ 4:3 · updates live │  │
│  │                                        │  └────────────────────┘  │
│  │ Tags                       optional    │                          │
│  │ [ design, notion, beginner          ]  │                          │
│  └────────────────────────────────────────┘                          │
│                                                                       │
│  Cover image                                                          │
│  ┌──────────┐                                                         │
│  │  image   │   [ Upload cover ]   JPG/PNG · 4:3                       │
│  └──────────┘                                                         │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

---

### A3a. Delivery — Download (e-book, template, asset)

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 3 of 6 — Delivery                                               │
│                                                                       │
│  Files                                                                │
│  Buyers get these after purchase.                                   │
│                                                                       │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │  ⬆  Drop files or browse                                        ││
│  │     PDF, EPUB, ZIP, Figma, Notion link…                          ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│  Uploaded                                                             │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │ ≡  quiet-launch.pdf      2.4 MB        [ Replace ] [ Remove ]    ││
│  │ ≡  bonus-worksheets.zip  8.1 MB        [ Replace ] [ Remove ]    ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│  Formats            [ PDF ] [ EPUB ] [ ZIP ] [ Audio ] [+ Add ]      │
│                                                                       │
│  Preview chapter    optional                                          │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │  ⬆  Upload a free sample                                         ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

### A3b. Delivery — Knowledge (course, video)

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 3 of 6 — Curriculum                                             │
│                                                                       │
│  ┌ Section: Introduction                              [ ↑ ↓ ] [ ✕ ] ┐│
│  │  Lesson 1  [ Welcome                         ]  [ 5 ] min  [x]  ││
│  │            Free preview                                          ││
│  │  Lesson 2  [ What you need                   ]  [ 12 ] min [ ]  ││
│  └──────────────────────────────────────────────────────────────────┘│
│  ┌ Section: Build                                      [ ↑ ↓ ] [ ✕ ] ┐│
│  │  Lesson 3  [ Your first draft                ]  [ 18 ] min [ ]  ││
│  └──────────────────────────────────────────────────────────────────┘│
│  [ + Add lesson ]   [ + Add section ]                                │
│                                                                       │
│  Attachments         optional                                         │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │  ⬆  Add downloadable resources                                   ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

### A3c. Delivery — Service

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 3 of 6 — What you deliver                                       │
│                                                                       │
│  Scope                                                                │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │ What the buyer gets, in plain language.                  (0/600) ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│  Deliverables                                                         │
│  • [ Brand audit document                                       ] ✕  │
│  • [ 30-minute strategy call                                    ] ✕  │
│  [ + Add deliverable ]                                                │
│                                                                       │
│  Turnaround   [ 7 ] business days     Revisions  [ 2 ]              │
│                                                                       │
│  Intake questions (asked after checkout)                              │
│  • [ What is your brand name?                                   ] ✕  │
│  [ + Add question ]                                                   │
│                                                                       │
│  Capacity     ( ) Unlimited   (•) [ 4 ] open slots                │
│                                                                       │
│  Optional attachment  [ ⬆ Upload brief / proposal template ]         │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

### A3d. Delivery — other families (field summary)

| Family | Fields shown instead of the above |
|---|---|
| Listening | Tracklist (title, duration, preview clip, file), formats, usage licence |
| Tool | Access URL, licence-key delivery, platforms, update policy, demo link |
| Bundle | Pick 2+ existing listings, ordering, bundle description |

---

### A4a. Price — one-time + fee responsibility

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 5 of 6 — Price                                                  │
│                                                                       │
│  ( ) Free      (•) Paid                                               │
│                                                                       │
│  Price (₦)             [ 7500 ]        Compare-at  optional [ 9000 ] │
│  Variants              [ + Add variant ]                              │
│                                                                       │
│  Who pays the platform fee?                                           │
│  ( ) Seller absorbs it — buyer pays ₦7,500                            │
│  (•) Buyer covers it — buyer pays ₦8,250                              │
│      ┌────────────────────────────────────────┐                       │
│      │ Price to buyer        ₦8,250           │                       │
│      │ Platform fee (10%)    ₦750  (separate) │                       │
│      │ You receive           ₦7,500           │                       │
│      └────────────────────────────────────────┘                       │
│                                                                       │
│  Visibility   (•) Public   ( ) Unlisted                               │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

### A4b. Price — service (all three modes)

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 5 of 6 — Price                                                  │
│                                                                       │
│  How do you charge?                                                   │
│  (•) Fixed   ( ) Deposit   ( ) Hourly                                 │
│                                                                       │
│  ── Fixed ─────────────────────────────────────────────────────────  │
│  Total (₦) [ 120000 ]                                                 │
│                                                                       │
│  ── Deposit ───────────────────────────────────────────────────────  │
│  Total scope (₦) [ 120000 ]   Collect now  (•) 50%  ( ) Amount [   ] │
│  Due now: ₦60,000                                                     │
│                                                                       │
│  ── Hourly ────────────────────────────────────────────────────────  │
│  Rate (₦/hr) [ 15000 ]   Minimum hours [ 4 ]   Estimate: ₦60,000+     │
│                                                                       │
│  Who pays the platform fee?                                           │
│  ( ) Seller absorbs   (•) Buyer covers                                │
│  Buyer pays now ₦66,000 · fee ₦6,000 · you receive ₦60,000            │
│                                                                       │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘
```

---

### A5. Review & publish

```
┌──────────────────────────────────────────────────────────────────────┐
│  Step 6 of 6 — Review                                                 │
│                                                                       │
│  ┌ Publish checklist ──────────────────────── 4/5 done ───────────┐  │
│  │ ✓ Title and description                                        │  │
│  │ ✓ Cover image                                                  │  │
│  │ ✓ Delivery file                                                │  │
│  │ ✓ Price set                                                    │  │
│  │ ○ Refund policy            [ Fix ] ──────────── optional        │  │
│  └────────────────────────────────────────────────────────────────┘  │
│                                                                       │
│  ┌─────────────────────────┐   ┌─────────────────────────────────┐    │
│  │ BUYER PAGE PREVIEW      │   │ Summary                         │    │
│  │                         │   │ Type        E-book              │    │
│  │  [ cover ]              │   │ Delivery    2 files             │    │
│  │  The Quiet Launch       │   │ Buyer pays  ₦8,250              │    │
│  │  ₦8,250                 │   │ Fee (10%)   ₦750                │    │
│  │  [ Buy now ]            │   │ You receive ₦7,500              │    │
│  │                         │   │ Visibility  Public              │    │
│  └─────────────────────────┘   │ Link /products/quiet-launch-…    │    │
│                                └─────────────────────────────────┘    │
│                                                                       │
│  [ Save draft ]                              [ Publish ]              │
└──────────────────────────────────────────────────────────────────────┘
```

Publish is disabled while any required check is unmet; the tooltip names the missing item.

---

## Part B — Send Love

### B1. Create a page (five steps, under a minute)

```
┌──────────────────────────────────────────────────────────────────────┐
│  ← Back                                              Send Love       │
│  Create a page                                                        │
│                                                                       │
│  ●─○─○─○─○   Purpose · Image · Amount · Settings · Share             │
│                                                                       │
│  What is this for?                                                    │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐ ┌──────────┐   │
│  │  Item    │ │  Goal    │ │Celebrate │ │ Occasion │ │  Open    │   │
│  └──────────┘ └──────────┘ └──────────┘ └──────────┘ └──────────┘   │
│                                                                       │
│  Title                                                                │
│  [ Ada's 30th birthday fund                                       ]   │
│                                                                       │
│  Occasion   [ Birthday ▾ ]                                            │
│                                                                       │
│                                                    [ Continue → ]     │
└──────────────────────────────────────────────────────────────────────┘

STEP 2 — Image and story
┌──────────────────────────────────────────────────────────────────────┐
│  Cover image                                                          │
│  ┌──────────────────────────────────────────────┐                     │
│  │  [ 16:9 image ]                    [ Upload ]│                     │
│  └──────────────────────────────────────────────┘                     │
│  Story (optional)                                                     │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │ Turning 30 and moving to a new city. Help me furnish the place.  ││
│  └──────────────────────────────────────────────────────────────────┘│
│  For (optional) [ Ada ]                                              │
└──────────────────────────────────────────────────────────────────────┘

STEP 3 — Amount
┌──────────────────────────────────────────────────────────────────────┐
│  (•) Set a target      ( ) Open — any amount                          │
│  Target (₦) [ 250000 ]                                                │
│  Deadline   optional [ 2026-12-31 ]                                   │
│  Note: the target is what you receive.                                │
└──────────────────────────────────────────────────────────────────────┘

STEP 4 — Settings
┌──────────────────────────────────────────────────────────────────────┐
│  Visibility          (•) Unlisted (link only)   ( ) Public            │
│  Allow anonymous     [x]                                              │
│  Show giver names    [x]                                              │
│  Allow messages      [x]                                              │
│  If target is reached  (•) Keep accepting  ( ) Stop accepting         │
│  Who pays the fee    (•) Givers cover  ( ) I absorb                    │
└──────────────────────────────────────────────────────────────────────┘
```

### B2. Public page (desktop)

```
┌──────────────────────────────────────────────────────────────────────┐
│  KITH                                                  [ Share ]     │
│                                                                       │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │                        16:9 cover                                 ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│  🎂 BIRTHDAY                                                          │
│  Ada's 30th birthday fund                                             │
│  Turning 30 and moving to a new city. Help me furnish the place.      │
│                                                                       │
│  ₦87,500 raised of ₦250,000                                           │
│  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░░░  35%                          │
│  14 people have sent love · 23 days left                              │
│                                                                       │
│  ┌──────────────────────────────┐  ┌───────────────────────────────┐ │
│  │  [ ♥ Send love ]             │  │ Recent love                   │ │
│  └──────────────────────────────┘  │ Tunde    ₦5,000  "Happy bday!"│ │
│  Suggested: ₦2k  ₦5k  ₦10k  Custom │ Bisi     ₦2,000               │ │
│  Gift the full remaining ₦162,500  │ Anonymous ₦10,000             │ │
│                                    │ ...                           │ │
│                                    └───────────────────────────────┘ │
│                                                                       │
│  How money works · Payouts · Report this page                         │
└──────────────────────────────────────────────────────────────────────┘
```

### B3. Public page (mobile)

```
┌────────────────────────────┐
│ KITH            [ Share ]  │
│ ┌────────────────────────┐ │
│ │        16:9            │ │
│ └────────────────────────┘ │
│ 🎂 BIRTHDAY                │
│ Ada's 30th birthday fund   │
│ Turning 30 and moving...   │
│                            │
│ ₦87,500 of ₦250,000        │
│ ███████░░░░░░░░░  35%      │
│ 14 givers · 23 days left   │
│                            │
│ ┌────────────────────────┐ │
│ │     ♥ Send love        │ │
│ └────────────────────────┘ │
│ ₦2k  ₦5k  ₦10k  Custom     │
│                            │
│ Recent love ▾              │
│ · Tunde ₦5,000             │
│ · Anonymous ₦10,000        │
│                            │
│ How money works · Report   │
└────────────────────────────┘
```

Sticky CTA on mobile once the user scrolls past the progress bar.

### B4. Contribution sheet (signed in or guest)

```
┌────────────────────────────────────────────────────────┐
│  Send love to Ada's 30th birthday fund           [ ✕ ] │
│                                                        │
│  Amount                                                │
│  ( ) Full remaining  ₦162,500                           │
│  ( ) ₦2,000   ( ) ₦5,000   (•) ₦10,000                 │
│  ( ) Custom  [ ₦            ]                          │
│  Min ₦500 · Max ₦250,000                               │
│                                                        │
│  ── Your details ────────────────────────────────────  │
│  Name *      [ Chidi Okeke                          ]  │
│  Email *     [ chidi@example.com                    ]  │
│  Phone       [ +234                                ]  │
│  ( ) Give anonymously                                  │
│  Message     [ Happy birthday, Ada!                 ]  │
│                                                        │
│  ( ) Hide my name publicly                             │
│                                                        │
│  ── Payment ─────────────────────────────────────────  │
│  Your gift                    ₦10,000                  │
│  Platform fee (giver covers)  ₦1,000                   │
│  ─────────────────────────────────────────             │
│  You pay                      ₦11,000                  │
│  Goes to the page             ₦10,000                  │
│                                                        │
│  [        Pay ₦11,000 securely        ]                │
│  Powered by Paystack · NGN only                        │
└────────────────────────────────────────────────────────┘
```

Guest checkout requires name and email; phone is optional. Anonymous hides the public name
but still records contact details for the receipt and refunds.

### B5. Owner view — activity

```
┌──────────────────────────────────────────────────────────────────────┐
│  Send Love · Ada's 30th birthday fund              [ Edit ] [ Share ] │
│                                                                       │
│  ₦87,500 raised of ₦250,000         35%     ███████░░░░░░░░░░░       │
│  Net credited · 14 givers · 23 days left                              │
│                                                                       │
│  ┌──────────────────────────────────────────────────────────────────┐│
│  │ Date      Giver        Amount    Fee      Net      Message       ││
│  │ Dec 1     Tunde        ₦5,000    —        ₦5,000   Happy bday!   ││
│  │ Dec 1     Anonymous    ₦10,000   ₦1,000   ₦9,000   —             ││
│  │ Nov 30    Bisi         ₦2,000    —        ₦2,000   —             ││
│  └──────────────────────────────────────────────────────────────────┘│
│                                                                       │
│  [ Copy link ]  [ Download QR ]  [ Withdraw earnings ]               │
│  Unlisted · Only people with the link can see this page              │
└──────────────────────────────────────────────────────────────────────┘
```

---

## Key states

| State | Behaviour |
|---|---|
| Publish blocked | Publish disabled; missing required checks listed with Fix links |
| Upload in progress | Publish disabled until upload finishes |
| Guest contributes | Name + email required; phone optional; receipt emailed |
| Fee buyer-covered | Cards/pages show buyer total; checkout itemises fee |
| Fee seller-absorbed | Cards/pages show list price; fee only in payout breakdown |
| Target reached, keep accepting | Progress shows over 100%; "Funded" badge; contributions continue |
| Target reached, stop accepting | Send love disabled; page shows "Fully funded — thank you" |
| Deadline passed | Page archived; funds stay withdrawable; link shows closed message |
| Page unlisted | Reachable by link only; excluded from discovery and search |
| Variants | Card shows "From ₦X"; product page lists each buyer total |
| Service deposit | Card/page show deposit buyer total labelled "Deposit" |
| Hourly service | Shows hourly buyer total, minimum hours and estimate |

## Responsive notes

- Product editor: two-column basics collapses to one; live preview moves below the form on
  mobile, or becomes a collapsible panel.
- Type picker: 3-column grid becomes 2 on tablet, 1 on phone, grouped by family.
- Send Love public page: sticky bottom CTA on mobile after the progress bar.
- Contribution sheet becomes a full-screen sheet on mobile with a pinned pay button.
