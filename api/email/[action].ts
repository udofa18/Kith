import { createApiApp } from '../_lib/apiApp.js';

/**
 * `/api/email/*` entrypoint (`/api/email/welcome`, `/api/email/security`, `/api/email/notify`,
 * `/api/email/webhook`). See `api/_lib/apiApp.ts` and `docs/EMAIL_SERVICES.md`.
 *
 * The webhook route is registered before `express.json()` so its signature is verified over the
 * raw body.
 */
export const config = { api: { bodyParser: false } };

export default createApiApp();
