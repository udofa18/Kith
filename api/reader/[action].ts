import { createApiApp } from '../_lib/apiApp.js';

/**
 * `/api/reader/*` entrypoint (`/api/reader/validate`, `/api/reader/prepare`, `/api/reader/info`,
 * `/api/reader/book`, `/api/reader/page`, `/api/reader/progress`, `/api/reader/search` and
 * `/api/reader/annotations` for GET/POST/PATCH/DELETE).
 *
 * See `api/_lib/apiApp.ts` and `api/_lib/reader/handlers.ts`. `bodyParser: false` because Express
 * parses JSON bodies itself, as with the other entrypoints.
 */
export const config = { api: { bodyParser: false } };

export default createApiApp();
