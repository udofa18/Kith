# Deployment

## Vercel function layout

All API routes are defined in one Express app, but Vercel needs one function file per directory
depth (its `[...route]` syntax matches a single segment, not a catch-all):

- `api/[...route].ts` — single-segment paths such as `/api/health`.
- `api/<dir>/[action].ts` — nested paths such as `/api/media/feed/process`,
  `/api/payments/community/reconcile` and `/api/email/welcome` (handled by `api/email/[action].ts`).
- `api/_lib/apiApp.ts` — the Express app with every route. These files only export it.

Vercel's Hobby plan allows at most **12 Serverless Functions per deployment**. A file per endpoint
(32 at the time of the limit being hit) failed with:

> No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan.

Everything under `api/_lib` is a shared module, not an endpoint, because Vercel ignores
underscore-prefixed files and directories. Adding an endpoint means adding a route in
`api/_lib/apiApp.ts` and reusing an existing entrypoint for that path depth, **not** creating a
file per endpoint. `tests/apiRouting.test.ts` enforces both the path coverage and the limit.

`api/[...route].ts` sets `bodyParser: false`; Express parses bodies itself. This is required by the
Paystack, LiveKit and Notix webhooks, whose signatures cover the raw request bytes. The Notix
webhook (`POST /api/email/webhook`) is registered in `apiApp.ts` before `express.json()`.

Local development uses the same app: `server.ts` calls `createApiApp()` and then mounts Vite.

## Required environment variables

| Variable | Purpose |
| --- | --- |
| `PAYSTACK_SECRET_KEY` | `sk_test_...` or `sk_live_...`; enables Paystack checkout. |
| `PAYSTACK_PUBLIC_KEY` | Browser key used by checkout. |
| `PAYSTACK_WEBHOOK_SECRET` | `whsec_...` signing secret(s), comma-separated during rotation. |
| `CRON_SECRET` | Vercel Cron calls `/api/payments/community/reconcile` and `/api/media/feed/cleanup` with this bearer token. Also guards `/api/email/digest` and `/api/email/reminders` for an external scheduler. |
| `MEMBERSHIP_GRACE_DAYS` | Optional; defaults to 3. |
| `FIREBASE_SERVICE_ACCOUNT` | Service-account JSON on one line for server-side Firebase Admin. |
| `NOTIX_API_KEY` | Server-only Notix API key (Bearer token). Never expose it to the browser. |
| `NOTIX_FROM_EMAIL` | Verified sender address on the Notix-verified domain, e.g. `Kith <hello@your-domain>`. Email sends are skipped when unset. |
| `NOTIX_WEBHOOK_SECRET` | Notix webhook signing secret for `POST /api/email/webhook`. Required for delivery/bounce/complaint handling. |
| `NOTIX_REPLY_TO` | Optional default Reply-To address. |
| `NOTIX_DRY_RUN` | Optional; `true` sends `Notix-Dry-Run: true` to validate without delivering. |
| `EMAIL_UNSUBSCRIBE_SECRET` | Optional HMAC secret for one-click unsubscribe links in digests/activity email and email-verification link tokens. Falls back to `NOTIX_WEBHOOK_SECRET`, then `NOTIX_API_KEY`. |
| `OPS_EMAIL` | Internal inbox for phase 3 ops alerts (failed payouts/refunds, webhook failures, disputes, deliverability bounces/complaints, new reports, data-export requests, daily revenue/payout summary). |
| `EMAIL_OPS_RECIPIENTS` | Optional comma-separated extra ops alert recipients. |
| `SUPPORT_EMAIL` | Support inbox for forwarded Help page messages. Falls back to `OPS_EMAIL`, then `NOTIX_REPLY_TO`. |
| `APP_URL` | Recommended; public origin used for links in emails and password-reset continue URLs. |

Set the Paystack webhook URL to `https://<your-domain>/api/payments/paystack-webhook`. See
`docs/PAYSTACK.md` for signature handling and the subscription lifecycle.

Set the Notix webhook URL to `https://<your-domain>/api/email/webhook` and subscribe to at least
`email.delivered`, `email.bounced`, `email.complained`, `email.failed` and `email.rejected`. Verify
the sending domain (SPF/DKIM/DMARC) in Notix before going live. See `docs/EMAIL_SERVICES.md` for the
full touchpoint inventory, templates, suppression handling and rollout phases.

## Cron

`vercel.json` schedules `/api/payments/community/reconcile` daily at 03:00 UTC and
`/api/media/feed/cleanup` daily at 04:30 UTC. In production both endpoints return 503 when
`CRON_SECRET` is missing rather than running unauthenticated.

The nightly reconcile cron also runs the Phase 2/3 email jobs (`processEmailJobs`):
daily/weekly activity digests, quiet-hours queue delivery, server-side event reminders,
boost/product-promotion expiry notices, lifecycle onboarding/re-engagement emails, post-purchase
review requests and the internal ops daily revenue/payout summary. Its response includes an `email`
summary. This keeps the deployment within the Vercel Hobby limit of two cron jobs.

For timely quiet-hours delivery and `10m` / `1h` event reminders, call the guarded endpoints from an
external scheduler (for example every 10–15 minutes) with `Authorization: Bearer $CRON_SECRET`:

- `GET` or `POST /api/email/digest` — drains `email_digest_queue` (quiet-hours deliveries and
  due daily/weekly digests).
- `GET` or `POST /api/email/reminders` — sends due event reminders and boost/product-promotion
  expiry notices.

All jobs are idempotent (dedupe via `email_logs` keys and `email_digest_state`), so running them
from both the nightly cron and an external scheduler never double-sends. Without an external
scheduler, these only run once a day at 03:00 UTC.

`GET`/`POST /api/email/unsubscribe?token=...` is public and verifies an HMAC-signed token before
turning off all activity email categories and digests for that member.

## Email verification and Phase 3 routes

Email/password and GitHub accounts confirm a Notix 6-digit code or signed link stored hashed in
`email_verifications/{uid}`. Only Google accounts are trusted automatically by their provider.
`POST /api/auth/verify-email` with no body sends a code/link; `{ code }` or `{ token }` confirms;
`GET /api/auth/verify-email?token=...` confirms a link publicly. Members land on `/verify-email`.

All other Phase 3 endpoints reuse existing entrypoints (no new serverless functions):

- `/api/email/support` — Help page support request: stores `support_messages/{id}`, emails the
  member an acknowledgement and forwards to `SUPPORT_EMAIL`.
- `/api/email/event` — host/admin event updated/rescheduled/cancelled notices to registrations.
- `/api/email/product` — creator/admin price-drop and back-in-stock notices to prior buyers.
- `/api/email/article` — author first-publish notice to followers.
- `/api/email/campaign` — admin-only lifecycle/newsletter/re-engagement sends.
- `/api/email/account` — member data-export requests and admin-triggered export-ready/deletion-completed notices.
- `/api/email/report` — new moderation report ops alert.

Ops alerts and dispute notices go to `OPS_EMAIL` / `EMAIL_OPS_RECIPIENTS`. If neither is set, ops
alerts are skipped without affecting the user action.

## Feed images

Feed image uploads use Sharp for validation and responsive WebP variants. Before deploying the
media routes:

1. Apply `supabase/migrations/20261119000000_feed_media.sql` (`supabase db push`). Without it,
   `/api/media/feed/process` returns 500.
2. Keep `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) server-only; variant uploads and
   `feed_media` writes use the service role.
3. Optionally set `VITE_SUPABASE_IMAGE_TRANSFORMATIONS=true` only if the Supabase project has
   Image Transformations. Pre-generated variants are used regardless.

Images are stored in the existing public `posts` bucket under `<uid>/feed-media/<mediaId>/`;
no bucket or CORS change is needed. See `docs/MEDIA_PIPELINE.md` for the full pipeline,
limits, retry and cleanup behaviour.
