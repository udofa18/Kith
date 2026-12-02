import { createApiApp } from '../_lib/apiApp.js';

/**
 * `/api/love/*` — Send Love page reads, owner saves and guest contribution status.
 *
 * Vercel expands one dynamic segment per directory, so this sibling entrypoint is what lets
 * `/api/love/page` and `/api/love/status` reach the single Express app.
 */
export const config = { api: { bodyParser: false } };

export default createApiApp();
