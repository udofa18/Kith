/**
 * Delivery + reader policy shared by the browser and the API.
 *
 * Keep this file free of server or browser-only imports: `api/_lib/*` imports it directly so the
 * download endpoint, the reader endpoints and the UI always agree on who can download or read.
 */

export type DeliveryMode = 'download' | 'read_only';

export interface DeliveryPolicyProduct {
  creator_uid?: string | null;
  delivery_mode?: string | null;
  read_only_since?: string | null;
}

export interface DeliveryPolicyPurchase {
  created_at?: string | null;
}

/** True when a file name ends in `.pdf` (case-insensitive). */
export function isPdfFileName(fileName?: string | null): boolean {
  return !!fileName && /\.pdf$/i.test(fileName.trim());
}

/** True when a MIME type is `application/pdf` (parameters such as `; charset=...` ignored). */
export function isPdfMimeType(mimeType?: string | null): boolean {
  return !!mimeType && mimeType.split(';')[0].trim().toLowerCase() === 'application/pdf';
}

/** PDFs are detected by extension or MIME type; some mobile pickers leave the MIME blank. */
export function isPdfFile(fileName?: string | null, mimeType?: string | null): boolean {
  return isPdfFileName(fileName) || isPdfMimeType(mimeType);
}

/** PDFs bought or uploaded as a listing file default to reading in Kith; everything else downloads. */
export function defaultDeliveryModeForUpload(
  fileName?: string | null,
  mimeType?: string | null,
): DeliveryMode {
  return isPdfFile(fileName, mimeType) ? 'read_only' : 'download';
}

/** Only an explicit `read_only` opts out of downloads; legacy / missing values behave as download. */
export function deliveryModeOf(product?: { delivery_mode?: string | null } | null): DeliveryMode {
  return product?.delivery_mode === 'read_only' ? 'read_only' : 'download';
}

export function isReadOnlyProduct(product?: { delivery_mode?: string | null } | null): boolean {
  return deliveryModeOf(product) === 'read_only';
}

/**
 * When a listing is saved in `nextMode`, what should `read_only_since` become?
 *
 * - Entering read-only starts a new cutoff at `now`, so every earlier purchase stays grandfathered.
 * - Staying read-only keeps the original cutoff, so buyers of the read-only edition never gain
 *   download rights retroactively.
 * - Switching back to download clears it; a later switch to read-only starts a fresh cutoff so
 *   buyers from the download period keep their download access.
 */
export function nextReadOnlySince(
  previous: { delivery_mode?: string | null; read_only_since?: string | null } | null | undefined,
  nextMode: DeliveryMode,
  now: string = new Date().toISOString(),
): string | null {
  if (nextMode !== 'read_only') return null;
  if (previous?.delivery_mode === 'read_only' && previous.read_only_since) {
    return previous.read_only_since;
  }
  return now;
}

/**
 * Whether `uid` may download the product's original file.
 *
 * - Owners can always download their own upload.
 * - A completed purchase may download unless the listing is read-only.
 * - Read-only listings still allow download for purchases made strictly before `read_only_since`
 *   (the listing promised downloads when they bought). Missing or invalid timestamps fail closed.
 */
export function canDownloadPurchasedFile(
  product: DeliveryPolicyProduct | null | undefined,
  purchase: DeliveryPolicyPurchase | null | undefined,
  uid?: string | null,
): boolean {
  if (!product) return false;
  if (uid && product.creator_uid && uid === product.creator_uid) return true;
  if (!purchase) return false;
  if (deliveryModeOf(product) === 'download') return true;

  const changedAt = Date.parse(product.read_only_since ?? '');
  const purchasedAt = Date.parse(purchase.created_at ?? '');
  if (!Number.isFinite(changedAt) || !Number.isFinite(purchasedAt)) return false;
  return purchasedAt < changedAt;
}

/** Owners and completed purchasers can open the in-app reader (when the file is a PDF). */
export function canAccessReader(
  product: DeliveryPolicyProduct | null | undefined,
  purchase: DeliveryPolicyPurchase | null | undefined,
  uid?: string | null,
): boolean {
  if (!product || !uid) return false;
  if (product.creator_uid && uid === product.creator_uid) return true;
  return !!purchase;
}
