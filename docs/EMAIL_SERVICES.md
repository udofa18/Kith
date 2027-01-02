# Email Services & Notification Touchpoints

Kith uses [Notix](https://usenotix.dev/docs) for transactional and notification email. This document
is the single inventory of every product flow that needs email, how each flow maps to Notix and the
member's notification preferences, and what is implemented in each phase.

## Current state

- **Email provider:** Notix REST API (`https://app.usenotix.dev/api/v1/emails`) with a server-only
  `NOTIX_API_KEY`. The integration uses `fetch` and Node `crypto`; no extra dependency is required.
- **Before Phase 1:** the only email was Firebase Auth verification (auto-verified at signup/login
  in `src/features/auth/verification.ts`). There were no transactional emails, password reset,
  security alerts, receipts, payout notices or digests.
- **Notifications:** `src/lib/notifications.ts` writes in-app notifications to Firestore. The
  settings model (`src/features/settings/types.ts`) already has an eight-category
  `inApp / push / email` matrix plus `quietHours`, `digest` (`realtime | daily | weekly | off`) and
  `pauseUntil`, mirrored to Supabase `users.settings`. Email defaults to on for `messages`,
  `marketplace` and `platform`, and off for the other activity categories (mirrored in
  `DEFAULT_EMAIL_MATRIX` in `api/_lib/emails.ts` and `src/features/settings/defaults.ts`).
- **Email security alerts are always on.** The settings UI already says so; transactional and
  security emails ignore the notification matrix but still respect Notix suppression/bounces.
- **Phases 1–3 are implemented** in the working tree: transactional/security email, payment and
  payout notices, activity notifications with per-category copy, quiet-hours queueing, daily/weekly
  digests with one-click unsubscribe, server-side event reminders, boost expiry notices, membership
  renewal reminders, payment-failed retry notices, real Notix email verification (6-digit code +
  signed link), lifecycle/re-engagement campaigns, admin/ops alerts, support auto-ack/forward,
  dispute notices, suspicious sign-in detection, event update/cancel notices, price-drop and
  back-in-stock alerts, review requests, new-article follower notices, data-export and
  deletion-completed notices, and transactional community acceptance emails (join request
  approved, with a payment-required variant for real-money communities).

## Notix setup

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `NOTIX_API_KEY` | yes | Server-only Bearer token. Never expose it to the browser. |
| `NOTIX_FROM_EMAIL` | yes | Verified sender, e.g. `Kith <hello@your-verified-domain>`. Sending is skipped when missing. |
| `NOTIX_WEBHOOK_SECRET` | yes for webhooks | Signing secret used to verify `X-Notix-Signature`. |
| `NOTIX_REPLY_TO` | optional | Default reply-to address (e.g. support inbox). |
| `NOTIX_DRY_RUN` | optional | `true` sends `Notix-Dry-Run: true` so Notix validates/previews without delivering. |
| `EMAIL_UNSUBSCRIBE_SECRET` | optional | HMAC secret for one-click unsubscribe tokens and email-verification link tokens. Falls back to `NOTIX_WEBHOOK_SECRET`, then `NOTIX_API_KEY`. |
| `OPS_EMAIL` | optional (recommended) | Internal inbox for ops alerts, disputes, reports, deliverability alerts, data-export requests and the daily ops summary. Ops alerts are skipped when unset. |
| `EMAIL_OPS_RECIPIENTS` | optional | Comma-separated extra ops recipients in addition to `OPS_EMAIL`. |
| `SUPPORT_EMAIL` | optional | Support inbox for forwarded Help page messages. Falls back to `OPS_EMAIL`, then `NOTIX_REPLY_TO`. |
| `APP_URL` | recommended | Public origin used for links in emails and password-reset/verification continue URLs. |

Add these to `.env.example` and to the Vercel project environment.

### Domain and webhook

1. Add and verify the sending domain in Notix (DKIM, SPF and DMARC records). Sending from an
   unverified domain is rejected by Notix.
2. Set `NOTIX_FROM_EMAIL` to an address on that verified domain.
3. Point the Notix webhook at `https://<your-domain>/api/email/webhook` and subscribe to at least
   `email.delivered`, `email.bounced`, `email.complained`, `email.failed` and `email.rejected`.
4. Put the webhook signing secret in `NOTIX_WEBHOOK_SECRET`.

The webhook route is registered **before** `express.json()` in `api/_lib/apiApp.ts` and verifies
`v1=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>` against `X-Notix-Signature` and
`X-Notix-Timestamp`. Signatures older than five minutes are rejected. Bounces, complaints and
suppression events write to the Firestore `email_suppressions` collection and later sends to that
address are skipped.

### Notix features used

- `POST /v1/emails` with both `html` and `text`, `replyTo` and custom `headers`.
- `Idempotency-Key` per logical send (`order:<id>:buyer-receipt`, `payout:<id>:paid`,
  `welcome:<uid>`, …). Notix replays the original `emailId` for the same key + body within 24h;
  Kith also records a durable marker in Firestore `email_logs` so retried webhooks never double-send.
- `Notix-Dry-Run: true` for safe previews.
- Webhook signature verification and suppression handling.
- Retries only for network errors, timeouts, `429` and `5xx`. `409 NOT_UNIQUE` is treated as a
  non-retryable error.

## Architecture

| Module | Responsibility |
| --- | --- |
| `api/_lib/notix.ts` | Low-level Notix client: send, retries, idempotency header, dry-run header, webhook signature verification, suppression check. |
| `api/_lib/emailTemplates.ts` | Typed templates returning `{ subject, html, text }` with HTML escaping and a shared Kith layout. |
| `api/_lib/emails.ts` | High-level email service: recipient lookup, suppression check, idempotent logging, preference checks, payment/security/notification helpers. |
| `api/_lib/emailWebhook.ts` | Raw-body Notix webhook handler: signature check, event log, delivery status, bounce/complaint suppression. |
| `api/_lib/emailVerification.ts` | Real email verification: Notix 6-digit code + signed link, hashed challenge in `email_verifications/{uid}`, resend cooldown/attempt limit, Google trust backfill. |
| `api/_lib/emailJobs.ts` | Scheduled jobs: quiet-hours queue delivery, daily/weekly digests, event reminders, boost expiry notices, lifecycle/re-engagement sends, review requests, daily ops summary, and `processEmailJobs`. |
| `api/_lib/emailRoutes.ts` | HTTP handlers for welcome, security alerts/sign-in risk (self or admin-targeted), notification email, one-click unsubscribe, password reset, support, event/product/article/community acceptance notices, admin campaigns, account export/deletion notices and report alerts. |
| `api/_lib/apiApp.ts` | Registers all routes (webhook before JSON parsing), verification GET/POST and folds email jobs into the nightly reconcile cron. |
| `api/email/[action].ts` | Vercel entrypoint for `/api/email/*` (the 12th function, within the Hobby limit). |
| `src/lib/emailClient.ts` | Browser helpers that call the email endpoints with the Firebase ID token. |
| `src/pages/VerifyEmailPage.tsx` | `/verify-email` code entry and signed-link landing page. |

Email failures never fail a payment webhook or a user action: hooks catch and log errors, and the
underlying operation still completes.

### Firestore collections used for email state

- `email_logs/{sha256(idempotencyKey)}` — dedupe and status (`sending`, `sent`, `failed`, `skipped`).
- `email_delivery/{providerEmailId}` — delivery status updated by webhooks.
- `email_events/{sha256(rawBody)}` — webhook event audit trail (summary fields only).
- `email_suppressions/{sha256(email)}` — permanently suppressed addresses from bounces/complaints.
- `email_digest_queue/{sha256("queue:" + uid + ":" + eventId)}` — activity notifications held for
  quiet-hours delivery or a daily/weekly digest (`reason`, optional `deliverAfter`).
- `email_digest_state/{uid}` — last digest period/cadence sent per member, so a digest is sent at
  most once per UTC day (daily) or per ISO week starting Monday (weekly).
- `email_verifications/{uid}` — pending verification challenge: hashed code/token, target email,
  expiry, resend timestamp and attempt counter. Deleted on successful verification.
- `support_messages/{id}` — Help page support requests (`open`, subject, message, member details).
- `data_export_requests/{id}` — member export requests and admin-ready state (`pending | ready`).
- `security_sign_in_contexts/{uid}` — known sign-in time zones/locales/platforms for suspicious
  activity detection.

## Scheduled email jobs

`api/_lib/emailJobs.ts` runs six idempotent jobs:

1. `processEmailDigests` — drains `email_digest_queue`. Drops items whose category email toggle was
   turned off, keeps items while `pauseUntil` is active, delivers realtime/quiet-hours items once
   `deliverAfter` has passed and the quiet-hours window is over, and batches digest-mode items into
   one email per member per period keyed `digest:<uid>:<periodKey>`. Digest emails include a
   signed one-click unsubscribe link.
2. `processEventReminderEmails` — scans upcoming events within 25 hours for the host and
   registrations, honors `settings.events.reminders` (`10m | 1h | 1d | none`, default `1h`), and
   sends one event reminder keyed `event-reminder:<eventId>:<uid>:<lead>`.
3. `processBoostExpiryEmails` — warns event boost owners (Firestore `boosts`/`events.promotion`) and
   product-promotion owners (Supabase `products.promoted_until`) once when the promotion is within
   its final 24 hours, keyed `boost-expiry:<orderId-or-productId>:24h`.
4. `processLifecycleEmails` — sends onboarding tips (days 1–6 and 7–13) and monthly re-engagement
   email to inactive members (`>= 30` days) through `sendLifecycleEmail`, which requires the platform
   email toggle, respects pause/quiet hours and includes a signed unsubscribe link.
5. `processReviewRequestEmails` — scans paid product orders 7–14 days old, skips products the buyer
   already reviewed, and sends one review request per order/product.
6. `processOpsDailySummary` — aggregates the previous UTC day's paid orders, succeeded refunds and
   creator payouts and emails the summary to `OPS_EMAIL` / `EMAIL_OPS_RECIPIENTS`.

`processEmailJobs` runs all six and is invoked by the daily reconcile cron
(`/api/payments/community/reconcile`, 03:00 UTC). The individual endpoints
`/api/email/digest` and `/api/email/reminders` are guarded by `CRON_SECRET` and exist so an
external scheduler can run them more frequently (see `docs/DEPLOYMENT.md`). Because the Vercel
Hobby plan allows only two cron jobs, no third cron is added; without an external scheduler,
quiet-hours deliveries and short-lead event reminders are delayed until the nightly run.

## Touchpoint inventory

Status legend: **Done (Phase 1)**, **Done (Phase 2)**, **Done (Phase 3)**.

### 1. Account & authentication — transactional, always send

| Flow | Trigger | Recipient | Status |
| --- | --- | --- | --- |
| Welcome email | Signup or first social login (`auth-service.ts` → `/api/email/welcome`) | New member | Done (Phase 1) |
| Password reset | “Forgot password?” on `AuthPage.tsx` → `/api/auth/password-reset` → Notix link | Member | Done (Phase 1) |
| Password changed | `SecuritySection.tsx` → `/api/email/security` | Member | Done (Phase 1) |
| Sign-in email added | `addEmailToAccount` → `/api/email/security` | Member | Done (Phase 1) |
| Payout bank account changed | `createPayoutAccount` server hook | Creator | Done (Phase 1) |
| Email verification | Signup/login or Settings → Account → `POST /api/auth/verify-email` → Notix 6-digit code + signed link; `/verify-email` confirms | Member | Done (Phase 3); only Google accounts are trusted automatically |
| New sign-in / new device | Login from an unseen browser (`auth-service.ts` device marker) | Member | Done (Phase 2) |
| Account deletion requested | Settings → Danger zone → `/api/email/security` | Member | Done (Phase 2); deletion-completed notice via admin `/api/email/account` Done (Phase 3) |
| Data export ready | Settings → Data → `/api/email/account` request alerts ops; admin sends ready notice with optional link | Member | Done (Phase 3) |

### 2. Security & account-critical alerts

Always sent regardless of the notification matrix, quiet hours or pause; still respect
suppression/bounces.

- Password changed — **Done (Phase 1)**.
- Sign-in email added — **Done (Phase 1)**.
- Payout bank account updated — **Done (Phase 1)**.
- Account deletion requested — **Done (Phase 2)**.
- Account restricted / reinstated (admin moderation actions; admin-gated `recipientId` on
  `/api/email/security`) — **Done (Phase 2)**.
- New device sign-in — **Done (Phase 2)**.
- Suspicious activity — **Done (Phase 3)**: `auth-service.ts` reports coarse sign-in context
  (`reportSignInContext`); `registerSignInContext` stores known time zones in
  `security_sign_in_contexts/{uid}` and flags a new time zone with a `suspicious_activity` alert.

### 3. Payments, commerce & creator earnings — transactional receipts

| Flow | Trigger | Recipient | Status |
| --- | --- | --- | --- |
| Order confirmation / receipt | `grantOrder` → `notifyOrderPaid` | Buyer | Done (Phase 1) |
| New sale alert | `grantOrder` → `notifyOrderPaid` | Seller / creator | Done (Phase 1) |
| Send Love contribution receipt | `grantLoveContribution` | Contributor | Done (Phase 1) |
| Send Love host alert | `grantLoveContribution` | Page owner | Done (Phase 1) |
| Payout requested / pending / paid / failed | `requestWithdrawal`, `handlePaystackTransferEvent` | Creator | Done (Phase 1) |
| Refund completed / failed | `createRefund`, `handlePaystackRefundEvent` | Buyer + seller | Done (Phase 1) |
| Subscription confirmation / renewal receipt | `grantOrder` (subscription order kinds) | Buyer | Done (Phase 1) |
| Subscription cancelled | `cancelCommunityMembership`, `cancelPlatformSubscription` | Member | Done (Phase 1) |
| Subscription payment failed | `handlePaystackSubscriptionFailed` | Member | Done (Phase 1) |
| Subscription grace retry reminder | `reconcilePlatformSubscriptions` / `reconcileCommunityMemberships` | Member | Done (Phase 2) |
| Digital download ready | `notifyOrderPaid` for product orders | Buyer | Done (Phase 2) |
| Payment failed / retry needed | Paystack `charge.failed`, Stripe `checkout.session.async_payment_failed` / `payment_intent.payment_failed` | Buyer | Done (Phase 2) |
| Boost receipt / expiry | `grantBoost` / `grantProductPromotion` receipt; `processBoostExpiryEmails` 24h reminder | Buyer / creator | Done (Phase 2) |
| Send Love milestone reached | `notifyLoveContributionPaid` (25/50/75/100% of target and contributor milestones) | Host | Done (Phase 2) |
| Dispute / chargeback opened/updated/closed | Stripe `charge.dispute.*` and Paystack dispute webhooks (`notifyDisputeUpdate`) | Buyer + seller + ops | Done (Phase 3) |

### 4. Social activity — preference-controlled (`social`)

- New follower / follow request, comment / reply, mention / tag, repost / quote, new post from a
  followed creator (digest-friendly), like/reaction milestones.
- **Status:** delivery pipeline done in Phase 1; dedicated per-type copy (like, comment, mention,
  repost, quote, new post) and digest batching done in Phase 2.

### 5. Messages & calls — preference-controlled (`messages`)

- New direct message (respect `mutedBy` and unread state), message request, group mention, missed
  call, XP gift received.
- **Status:** hooked through `createNotification` in Phase 1; dedicated message/message-request
  copy and digest handling done in Phase 2. Deeper per-thread throttling refinements remain.

### 6. Communities

**Transactional — always send** (bypass the notification matrix, pause and quiet hours; still
respect Notix suppression/bounces):

- Join request approved / accepted into a community — `communityAcceptedEmail` keyed
  `community-accepted:<communityId>:<uid>:<cycle>:<mode>`. Approving in
  `CommunitySettingsCenter` calls `POST /api/email/community`; the server verifies the caller
  moderates the community and the request is approved. Free/XP approvals send the "you're in"
  copy; real-money approvals send "approved — pay to finish joining" with the fee. Paid
  memberships granted by `grantCommunityMembership` (after payment) also get the "you're in"
  copy keyed by order id. Opening an approved free community from `CommunityDetailsModal`
  re-checks idempotently so older approvals still receive their email. — **Done (Phase 3)**.

**Preference-controlled (`communities`):**

- Invite, join request received (admins), rejected (applicant), role change, removal/ban,
  announcement / channel mention, paid membership lifecycle, moderation action.
- **Status:** notification email pipeline done in Phase 1; dedicated community/channel copy and
  membership renewal reminder emails (`7d`, `3d`, `1d`, `expired`, `grace_end`, plus a `retry`
  notice near the end of grace) done in Phase 2.

### 7. Events & live — preference-controlled (`events`)

- Event invite, registration/ticket confirmation, reminders honoring
  `settings.events.reminders` (`10m | 1h | 1d | none`), event updated/cancelled/rescheduled,
  instant session / live now, live room invite, paid live extension receipt, replay ready.
- **Status:** notification pipeline done in Phase 1; server-side event reminder job honoring
  `settings.events.reminders` done in Phase 2 (`processEventReminderEmails`, `/api/email/reminders`
  and nightly reconcile). Event updated/rescheduled/cancelled email copy and host/admin triggers
  (`CreateEventModal`, `EventDetails`, `AdminPage` → `/api/email/event`) done in Phase 3.

### 8. Challenges & rewards — preference-controlled (`challenges`, `rewards`)

- New challenge / invite, deadline reminder, submission received, feedback/results/winner, level up,
  badge earned, streak milestone.
- **Status:** notification pipeline done in Phase 1; dedicated challenge and rewards copy done in
  Phase 2.

### 9. Marketplace, content & support — preference-controlled (`marketplace`, `social`)

- Price drop / back in stock, review request, new article from followed creator, storefront/support
  auto-acknowledgement and forwarding, reports/moderation outcomes.
- **Status:** moderation outcomes (account restricted/reinstated) done in Phase 2. Price drop and
  back-in-stock alerts to prior buyers (`ProductEditor`/admin → `/api/email/product`), post-purchase
  review requests (`processReviewRequestEmails`), new-article follower notices (`ArticleWrite` →
  `/api/email/article`), Help page support auto-acknowledgement/forwarding (`/api/email/support`)
  and new-report ops alerts (`ReportModal` → `/api/email/report`) done in Phase 3.

### 10. Digests & lifecycle — opt-in, must include unsubscribe

- Daily/weekly notification digest honoring `settings.notifications.digest`.
- Onboarding tips, product updates, newsletter, re-engagement (respect `pauseUntil` and quiet hours).
- **Status:** quiet-hours queueing and the daily/weekly digest job (with signed one-click
  unsubscribe) are done in Phase 2. Onboarding tips and monthly re-engagement (`processLifecycleEmails`)
  plus admin-only product-update/newsletter sends (`POST /api/email/campaign`, requires platform email
  toggle, respects pause/quiet hours and includes unsubscribe) are done in Phase 3.

### 11. Internal ops alerts (not user-facing)

- Refund failure, payout failure, payment webhook failure, new report/moderation queue, deliverability
  alerts, daily revenue/payout summary.
- **Status:** Done (Phase 3). Redeliverability alerts fire on Notix bounce/complaint/fail/reject
  webhooks; failed payout/refund hooks, payment webhook errors, disputes, reports, data-export
  requests and the nightly daily summary all send to `OPS_EMAIL` / `EMAIL_OPS_RECIPIENTS` (skipped
  silently when no ops inbox is configured).

## Preferences and compliance rules

1. **Transactional and security** emails bypass `matrix`, `pauseUntil` and `quietHours`, but still
   check suppression/bounces and Notix's own suppression list.
2. **Activity notifications** (`/api/email/notify`) require `matrix[category].email === true`.
3. **Pause everything** (`pauseUntil` in the future) suppresses all non-security email.
4. **Quiet hours** suppress realtime activity email during the window; the notification is queued
   in `email_digest_queue` with `deliverAfter` set to the end of the window and delivered by
   `processEmailDigests`.
5. **Digest** `daily` / `weekly` suppresses realtime activity email and queues activity into the
   batched digest job (one email per member per UTC day / ISO week). `off` and `realtime` keep
   realtime activity email.
6. **Suppression:** hard bounces and complaints permanently suppress the address; webhook events
   update local suppression state. Security-critical email to a suppressed address is skipped to
   avoid repeated provider errors.
7. **Idempotency:** every logical send has a key; payment webhooks and retries are safe.
8. **Unsubscribe:** digests include a signed one-click link (`/api/email/unsubscribe?token=...`)
   which turns off all activity email categories and the digest for that member. Receipts and
   security alerts remain transactional.

## Testing and dry runs

- Unit tests: `tests/notixEmail.test.ts` covers webhook signature verification, Notix request
  headers/body, retries, dry-run, template escaping and notification preference evaluation.
  `tests/emailEngagement.test.ts` covers dedicated activity copy, digests, quiet-hours queueing,
  unsubscribe tokens, event reminders, boost expiry notices, payment failure/membership retry
  emails, boost/download/Send Love milestone emails, admin-gated security alerts and Phase 3
  verification/support/event/product/article/account/report routes, lifecycle/review/ops-summary
  jobs, disputes, suspicious sign-in and ops alerts. `tests/authIdentity.test.ts` covers trusted
  email providers (Google only; email/password and GitHub must verify).
- Use `NOTIX_DRY_RUN=true` with a real API key to validate sender/domain/template rendering without
  delivering mail.
- Verify the webhook with a signed test payload or Notix's dashboard test event.

## Rollout phases

1. **Phase 1 — foundation + critical (implemented):** Notix client, templates, email service,
   webhook/suppression handling, env documentation; welcome, password reset, security alerts, order
   and sale receipts, Send Love receipts/host alerts, payout and refund notices, subscription
   cancellation/payment-failed notices, and the preference-aware notification email pipeline.
2. **Phase 2 — engagement (implemented):** dedicated social/messages/communities/events/challenges/
   rewards activity copy, server-side event reminders, quiet-hours queueing and delivery,
   daily/weekly digest job with signed one-click unsubscribe, membership renewal reminders by
   email (including grace-period retry), payment-failed retry notices for one-off orders and
   subscriptions, digital download-ready email, boost receipt/expiry notices, Send Love milestone
   emails, new-device/deletion/moderation security alerts.
3. **Phase 3 — growth + ops (implemented):** lifecycle/marketing campaigns, admin/ops alerts,
   support auto-acknowledgement and forwarding, Notix 6-digit code + signed-link email verification,
   dispute/chargeback notifications, suspicious sign-in detection, event updated/cancelled/
   rescheduled notices, price-drop/back-in-stock alerts, review requests, new-article follower
   notices, data-export request/ready and account-deletion-completed notices, report alerts.
