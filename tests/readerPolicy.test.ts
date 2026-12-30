import { describe, expect, it } from 'vitest';
import { checkDownloadAccess } from '../api/_lib/downloads';
import {
  canAccessReader,
  canDownloadPurchasedFile,
  defaultDeliveryModeForUpload,
  deliveryModeOf,
  isPdfFile,
  isPdfFileName,
  isPdfMimeType,
  isReadOnlyProduct,
  nextReadOnlySince,
} from '../src/lib/readerPolicy';

const OWNER = 'seller-1';
const BUYER = 'buyer-1';
const CUTOFF = '2026-12-29T10:00:00.000Z';
const BEFORE = '2026-12-29T09:59:59.000Z';
const AFTER = '2026-12-29T10:00:01.000Z';

describe('PDF detection', () => {
  it('detects PDFs by extension, case-insensitively and with surrounding whitespace', () => {
    expect(isPdfFileName('guide.pdf')).toBe(true);
    expect(isPdfFileName('GUIDE.PDF')).toBe(true);
    expect(isPdfFileName('  ebook.Pdf  ')).toBe(true);
    expect(isPdfFileName('guide.pdf.zip')).toBe(false);
    expect(isPdfFileName('guide.txt')).toBe(false);
    expect(isPdfFileName('')).toBe(false);
    expect(isPdfFileName(null)).toBe(false);
    expect(isPdfFileName(undefined)).toBe(false);
  });

  it('detects PDFs by MIME type, ignoring parameters', () => {
    expect(isPdfMimeType('application/pdf')).toBe(true);
    expect(isPdfMimeType('Application/PDF; charset=utf-8')).toBe(true);
    expect(isPdfMimeType('application/pdf;charset=binary')).toBe(true);
    expect(isPdfMimeType('application/octet-stream')).toBe(false);
    expect(isPdfMimeType('text/plain')).toBe(false);
    expect(isPdfMimeType(null)).toBe(false);
  });

  it('treats a file as a PDF when either the name or the MIME type says so', () => {
    expect(isPdfFile('guide.pdf', 'application/octet-stream')).toBe(true);
    expect(isPdfFile('download', 'application/pdf')).toBe(true);
    expect(isPdfFile('guide.pdf', null)).toBe(true);
    expect(isPdfFile('archive.zip', 'application/zip')).toBe(false);
  });
});

describe('delivery modes', () => {
  it('defaults new PDF uploads to read_only and everything else to download', () => {
    expect(defaultDeliveryModeForUpload('guide.pdf', 'application/pdf')).toBe('read_only');
    expect(defaultDeliveryModeForUpload('guide', 'application/pdf')).toBe('read_only');
    expect(defaultDeliveryModeForUpload('guide.pdf', '')).toBe('read_only');
    expect(defaultDeliveryModeForUpload('pack.zip', 'application/zip')).toBe('download');
    expect(defaultDeliveryModeForUpload('', '')).toBe('download');
  });

  it('treats missing or unknown modes as download (legacy listings keep downloads)', () => {
    expect(deliveryModeOf({ delivery_mode: 'read_only' })).toBe('read_only');
    expect(deliveryModeOf({ delivery_mode: 'download' })).toBe('download');
    expect(deliveryModeOf({ delivery_mode: null })).toBe('download');
    expect(deliveryModeOf({})).toBe('download');
    expect(deliveryModeOf(null)).toBe('download');
    expect(isReadOnlyProduct({ delivery_mode: 'read_only' })).toBe(true);
    expect(isReadOnlyProduct({ delivery_mode: 'download' })).toBe(false);
    expect(isReadOnlyProduct(undefined)).toBe(false);
  });
});

describe('nextReadOnlySince', () => {
  it('starts the cutoff when entering read-only', () => {
    expect(nextReadOnlySince(null, 'read_only', CUTOFF)).toBe(CUTOFF);
    expect(nextReadOnlySince({ delivery_mode: 'download', read_only_since: null }, 'read_only', CUTOFF)).toBe(CUTOFF);
    expect(
      nextReadOnlySince({ delivery_mode: 'download', read_only_since: BEFORE }, 'read_only', CUTOFF),
    ).toBe(CUTOFF);
  });

  it('preserves the cutoff while staying read-only', () => {
    expect(
      nextReadOnlySince({ delivery_mode: 'read_only', read_only_since: BEFORE }, 'read_only', CUTOFF),
    ).toBe(BEFORE);
  });

  it('re-starts the cutoff if a read-only row lost its timestamp', () => {
    expect(
      nextReadOnlySince({ delivery_mode: 'read_only', read_only_since: null }, 'read_only', CUTOFF),
    ).toBe(CUTOFF);
  });

  it('clears the cutoff when switching back to download', () => {
    expect(
      nextReadOnlySince({ delivery_mode: 'read_only', read_only_since: BEFORE }, 'download', CUTOFF),
    ).toBeNull();
    expect(nextReadOnlySince(null, 'download', CUTOFF)).toBeNull();
  });
});

describe('canDownloadPurchasedFile', () => {
  it('always lets the owner download, even in read-only mode', () => {
    const product = { creator_uid: OWNER, delivery_mode: 'read_only', read_only_since: CUTOFF };
    expect(canDownloadPurchasedFile(product, null, OWNER)).toBe(true);
    expect(canDownloadPurchasedFile(product, { created_at: AFTER }, OWNER)).toBe(true);
  });

  it('allows any completed purchase while the listing is downloadable', () => {
    expect(
      canDownloadPurchasedFile(
        { creator_uid: OWNER, delivery_mode: 'download', read_only_since: null },
        { created_at: AFTER },
        BUYER,
      ),
    ).toBe(true);
    expect(canDownloadPurchasedFile({ creator_uid: OWNER }, { created_at: AFTER }, BUYER)).toBe(true);
  });

  it('grandfathers purchases made strictly before the read-only cutoff', () => {
    const product = { creator_uid: OWNER, delivery_mode: 'read_only', read_only_since: CUTOFF };
    expect(canDownloadPurchasedFile(product, { created_at: BEFORE }, BUYER)).toBe(true);
  });

  it('denies buyers of the read-only edition', () => {
    const product = { creator_uid: OWNER, delivery_mode: 'read_only', read_only_since: CUTOFF };
    expect(canDownloadPurchasedFile(product, { created_at: AFTER }, BUYER)).toBe(false);
    // Equal timestamps are not "before" the switch.
    expect(canDownloadPurchasedFile(product, { created_at: CUTOFF }, BUYER)).toBe(false);
  });

  it('fails closed when either timestamp is missing or invalid', () => {
    const base = { creator_uid: OWNER, delivery_mode: 'read_only' };
    expect(canDownloadPurchasedFile({ ...base, read_only_since: null }, { created_at: BEFORE }, BUYER)).toBe(false);
    expect(canDownloadPurchasedFile({ ...base, read_only_since: 'not-a-date' }, { created_at: BEFORE }, BUYER)).toBe(false);
    expect(canDownloadPurchasedFile({ ...base, read_only_since: CUTOFF }, { created_at: null }, BUYER)).toBe(false);
    expect(canDownloadPurchasedFile({ ...base, read_only_since: CUTOFF }, { created_at: '' }, BUYER)).toBe(false);
    expect(canDownloadPurchasedFile({ ...base, read_only_since: CUTOFF }, { created_at: 'garbage' }, BUYER)).toBe(false);
  });

  it('denies when there is no purchase or no product', () => {
    const product = { creator_uid: OWNER, delivery_mode: 'download' };
    expect(canDownloadPurchasedFile(product, null, BUYER)).toBe(false);
    expect(canDownloadPurchasedFile(null, { created_at: BEFORE }, BUYER)).toBe(false);
  });
});

describe('canAccessReader', () => {
  const product = { creator_uid: OWNER, delivery_mode: 'read_only', read_only_since: CUTOFF };

  it('allows the owner and any completed purchaser, even without download rights', () => {
    expect(canAccessReader(product, null, OWNER)).toBe(true);
    expect(canAccessReader(product, { created_at: AFTER }, BUYER)).toBe(true);
    expect(canAccessReader(product, { created_at: BEFORE }, BUYER)).toBe(true);
  });

  it('denies guests, signed-out owners and non-buyers', () => {
    expect(canAccessReader(product, null, null)).toBe(false);
    expect(canAccessReader(product, null, undefined)).toBe(false);
    expect(canAccessReader(product, { created_at: AFTER }, null)).toBe(false);
    expect(canAccessReader(product, null, BUYER)).toBe(false);
    expect(canAccessReader(null, { created_at: AFTER }, BUYER)).toBe(false);
  });
});

describe('checkDownloadAccess (download endpoint guard)', () => {
  const readOnly = { creator_uid: OWNER, delivery_mode: 'read_only', read_only_since: CUTOFF };

  it('lets the owner through', () => {
    expect(checkDownloadAccess(readOnly, null, OWNER)).toBeNull();
  });

  it('asks non-buyers to buy', () => {
    expect(checkDownloadAccess(readOnly, null, BUYER)).toEqual({
      status: 403,
      body: { error: 'Buy this product to download it' },
    });
  });

  it('allows a grandfathered buyer of a read-only listing', () => {
    expect(checkDownloadAccess(readOnly, { created_at: BEFORE }, BUYER)).toBeNull();
  });

  it('rejects a buyer of the read-only edition with READER_ONLY', () => {
    expect(checkDownloadAccess(readOnly, { created_at: AFTER }, BUYER)).toEqual({
      status: 403,
      body: {
        error: 'This PDF is read-only in Kith. Open it in the reader instead.',
        code: 'READER_ONLY',
      },
    });
  });

  it('allows buyers when the listing still permits downloads', () => {
    expect(
      checkDownloadAccess({ creator_uid: OWNER, delivery_mode: 'download', read_only_since: null }, { created_at: AFTER }, BUYER),
    ).toBeNull();
  });
});
