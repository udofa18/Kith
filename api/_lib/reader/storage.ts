/**
 * Storage adapters for the PDF reader.
 *
 * Originals stay untouched in `private_products` (with legacy Firebase Storage fallback); rendered
 * page images are cached in the private `reader_assets` bucket. Both use the service role, so no
 * browser ever receives storage credentials or direct object URLs.
 */
import { firebaseApp } from '../firebaseApp.js';
import { supabaseAdmin } from '../supabaseAdmin.js';
import { ReaderError } from './errors.js';
import { parsePrivateStoragePath } from './paths.js';
import type { ReaderStorage } from './types.js';

export const READER_ASSET_BUCKET = 'reader_assets';

export { isPrivatePathOwnedBy, parsePrivateStoragePath } from './paths.js';
export type { PrivateStorageLocation } from './paths.js';

function isNotFoundError(error: unknown): boolean {
  const candidate = error as { statusCode?: string | number; code?: string | number; message?: string } | null;
  if (!candidate) return false;
  const status = candidate.statusCode ?? candidate.code;
  if (status === 404 || status === '404') return true;
  return /not found|does not exist/i.test(candidate.message ?? '');
}

export function createSupabaseReaderStorage(): ReaderStorage {
  return {
    async downloadSource(storagePath) {
      const location = parsePrivateStoragePath(storagePath);
      if (!location) {
        throw new ReaderError(403, 'FILE_UNAVAILABLE', 'This file cannot be opened in the reader.');
      }
      try {
        if (location.backend === 'supabase') {
          const { data, error } = await supabaseAdmin()
            .storage.from(location.bucket)
            .download(location.key);
          if (error) {
            if (isNotFoundError(error)) {
              throw new ReaderError(404, 'FILE_NOT_FOUND', 'The uploaded PDF could not be found.');
            }
            throw error;
          }
          if (!data) {
            throw new ReaderError(404, 'FILE_NOT_FOUND', 'The uploaded PDF could not be found.');
          }
          return Buffer.from(await data.arrayBuffer());
        }

        // Files uploaded before the Supabase migration still live in Firebase Storage.
        const [buffer] = await firebaseApp().storage().bucket().file(location.path).download();
        return buffer;
      } catch (error) {
        if (error instanceof ReaderError) throw error;
        if (isNotFoundError(error)) {
          throw new ReaderError(404, 'FILE_NOT_FOUND', 'The uploaded PDF could not be found.');
        }
        throw error;
      }
    },

    async downloadAsset(path) {
      const { data, error } = await supabaseAdmin()
        .storage.from(READER_ASSET_BUCKET)
        .download(path);
      if (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
      if (!data) return null;
      return Buffer.from(await data.arrayBuffer());
    },

    async uploadAsset(path, data, contentType) {
      const { error } = await supabaseAdmin()
        .storage.from(READER_ASSET_BUCKET)
        .upload(path, data, {
          contentType,
          cacheControl: '31536000, immutable',
          upsert: true,
        });
      if (error) throw error;
    },
  };
}
