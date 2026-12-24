import { createApiApp } from '../_lib/apiApp.js';

/**
 * `/api/github/*` — member GitHub stats (sync, refresh, disconnect).
 *
 * Vercel expands one dynamic segment per directory, so this sibling entrypoint is what lets
 * `/api/github/sync`, `/api/github/refresh` and `/api/github/disconnect` reach the single Express app.
 */
export const config = { api: { bodyParser: false } };

export default createApiApp();
