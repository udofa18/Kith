import { Badge, type BadgeVariant } from '../../components/ui';
import type { StudioOrderStatus, StudioProductStatus } from '../../lib/studio';

const ORDER_LABELS: Record<StudioOrderStatus, string> = {
  pending: 'Pending',
  paid: 'Paid',
  failed: 'Failed',
  refunded: 'Refunded',
  partially_refunded: 'Partly refunded',
};

const ORDER_VARIANTS: Record<StudioOrderStatus, BadgeVariant> = {
  pending: 'warning',
  paid: 'success',
  failed: 'danger',
  refunded: 'neutral',
  partially_refunded: 'info',
};

export function OrderStatusPill({ status }: { status: StudioOrderStatus }) {
  return (
    <Badge variant={ORDER_VARIANTS[status] ?? 'neutral'} dot>
      {ORDER_LABELS[status] ?? status}
    </Badge>
  );
}

const PRODUCT_LABELS: Record<StudioProductStatus, string> = {
  draft: 'Draft',
  published: 'Live',
  paused: 'Paused',
  archived: 'Archived',
};

const PRODUCT_VARIANTS: Record<StudioProductStatus, BadgeVariant> = {
  draft: 'warning',
  published: 'success',
  paused: 'neutral',
  archived: 'neutral',
};

export function ProductStatusPill({ status }: { status: string }) {
  const key = (status in PRODUCT_LABELS ? status : 'draft') as StudioProductStatus;
  return (
    <Badge variant={PRODUCT_VARIANTS[key]} dot>
      {PRODUCT_LABELS[key]}
    </Badge>
  );
}

export const REFUND_REASON_LABELS: Record<string, string> = {
  damaged: 'Damaged or unusable',
  not_as_described: 'Not as described',
  not_received: 'Never received',
  duplicate: 'Duplicate purchase',
  changed_mind: 'Changed their mind',
  other: 'Something else',
};
