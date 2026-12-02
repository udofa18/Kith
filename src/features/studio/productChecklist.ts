import type { StudioProduct } from '../../lib/studio';
import type { PublishCheckItem } from './PublishChecklist';

/**
 * The listing-level checklist used by the overview and the editor. Everything is derived from the
 * saved row, so it is honest even when the creator has a local draft with more progress.
 */
export function publishChecklistFor(
  product: StudioProduct,
  options: { fixBase?: string } = {},
): PublishCheckItem[] {
  const base = options.fixBase ?? `/studio/products/${product.id}/edit`;
  const publishFix = { label: 'Finish', to: `${base}?step=3` };
  const included = Array.isArray(product.what_included) ? product.what_included.filter(Boolean) : [];

  return [
    {
      key: 'title',
      label: 'Give the listing a clear title',
      hint: 'Buyers see this first in search and on cards.',
      done: !!product.title?.trim(),
      fix: { label: 'Edit', to: `${base}?step=0` },
    },
    {
      key: 'description',
      label: 'Describe what buyers get',
      hint: 'A short, specific description converts better than a vague one.',
      done: !!product.description?.trim(),
      fix: { label: 'Edit', to: `${base}?step=0` },
    },
    {
      key: 'cover',
      label: 'Add a cover image',
      hint: 'Use a 4:3 image with the title readable at card size.',
      done: !!product.cover_url?.trim(),
      fix: { label: 'Add cover', to: `${base}?step=0` },
    },
    {
      key: 'included',
      label: "List what's included",
      hint: 'Break the offer into 3–6 concrete items.',
      done: included.length > 0,
      fix: { label: 'Add items', to: `${base}?step=0` },
      required: false,
    },
    {
      key: 'price',
      label: 'Set a naira price',
      hint: 'New listings are priced in naira. Free listings are fine too.',
      done: product.price_cents === 0 || product.currency === 'NGN',
      fix: { label: 'Set price', to: `${base}?step=3` },
    },
    {
      key: 'refund',
      label: 'Explain your refund policy',
      hint: 'This appears on your shop page and reduces support questions.',
      done: !!product.refund_policy?.trim(),
      fix: { label: 'Add policy', to: `${base}?step=3` },
      required: false,
    },
    {
      key: 'live',
      label: 'Publish the listing',
      hint: 'Only published, public listings appear in the marketplace.',
      done: product.status === 'published',
      fix: publishFix,
    },
  ];
}
