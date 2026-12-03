/**
 * Send Love client API.
 *
 * Pages and contributions are read/written through the server so unlisted links work, draft access
 * is checked against the owner, and contributor emails never reach the browser. Contribution
 * pricing and payment still live in the payment engine; this module only carries the request.
 */
import { auth } from '../firebase';
import type { CheckoutCurrency, CheckoutProvider, ComingSoonProvider, PaymentProviderId } from './payments';

export type LovePageType = 'item' | 'goal' | 'celebration' | 'occasion' | 'open';
export type LovePageStatus = 'draft' | 'active' | 'archived';
export type LoveFeePayer = 'seller' | 'buyer';

export interface LoveContribution {
  id: string;
  name: string;
  amountCents: number;
  message: string | null;
  anonymous: boolean;
  hidden?: boolean;
  email?: string;
  createdAt: string;
}

export interface LovePage {
  id: string;
  title: string;
  story: string;
  pageType: LovePageType;
  occasion: string | null;
  recipientName: string | null;
  coverUrl: string | null;
  targetCents: number | null;
  currency: CheckoutCurrency;
  deadline: string | null;
  status: LovePageStatus;
  visibility: 'unlisted' | 'public';
  feePayer: LoveFeePayer;
  allowAnonymous: boolean;
  showContributorNames: boolean;
  allowMessages: boolean;
  allowOverfunding: boolean;
  createdAt: string;
  updatedAt: string;
  raisedCents: number;
  remainingCents: number | null;
  contributorCount: number;
  progressPercent: number | null;
  isOwner: boolean;
  contributions: LoveContribution[];
}

export interface LoveOwner {
  name: string;
  username: string | null;
  photoUrl: string | null;
}

export interface LovePageView {
  page: LovePage;
  owner: LoveOwner;
  viewerId: string | null;
  canContribute: boolean;
  feeBps: number;
}

export interface LovePageInput {
  id?: string;
  title: string;
  story: string;
  pageType: LovePageType;
  occasion?: string;
  recipientName?: string;
  coverUrl?: string;
  targetCents: number | null;
  deadline?: string | null;
  status: LovePageStatus;
  visibility: 'unlisted' | 'public';
  feePayer: LoveFeePayer;
  allowAnonymous: boolean;
  showContributorNames: boolean;
  allowMessages: boolean;
  allowOverfunding: boolean;
}

export interface LoveCheckoutOptions {
  kind: 'love_contribution';
  targetId: string;
  title: string;
  currency: CheckoutCurrency;
  amountMinor: number;
  listAmountMinor: number;
  feeMinor: number;
  feePayer: LoveFeePayer;
  free: boolean;
  provider: PaymentProviderId;
  providers: CheckoutProvider[];
  comingSoonProviders: ComingSoonProvider[];
  sellerReady: boolean;
  minAmountMinor?: number;
  maxAmountMinor?: number;
  coverFee?: boolean;
}

export interface LoveContributionInput {
  pageId: string;
  amountMinor: number;
  coverFee: boolean;
  contributorName: string;
  contributorEmail: string;
  contributorPhone?: string;
  message?: string;
  anonymous?: boolean;
  provider?: PaymentProviderId;
}

export interface LoveContributionStatus {
  orderId: string;
  pageId: string | null;
  status: 'pending' | 'paid' | 'failed' | 'refunded' | 'partially_refunded';
  paidAt: string | null;
  currency: CheckoutCurrency;
  amountMinor: number;
}

export class LoveError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function request<T>(
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown } = {},
): Promise<T> {
  const user = auth.currentUser;
  const headers: Record<string, string> = {};
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new LoveError(data.error || 'Something went wrong', res.status);
  return data as T;
}

export async function fetchLovePage(id: string): Promise<LovePageView> {
  const data = await request<LovePageView>(`/api/love/page?id=${encodeURIComponent(id)}`);
  return data;
}

export async function fetchMyLovePages(): Promise<LovePage[]> {
  const data = await request<{ pages: LovePage[] }>('/api/love/mine');
  return data.pages;
}

export async function saveLovePage(input: LovePageInput): Promise<LovePage> {
  const data = await request<{ page: LovePage }>('/api/love/save', { method: 'POST', body: input });
  return data.page;
}

export function hideLoveContribution(contributionId: string, hidden = true): Promise<{ hidden: boolean }> {
  return request<{ hidden: boolean }>('/api/love/hide-contribution', {
    method: 'POST',
    body: { contributionId, hidden },
  });
}

export function getLoveCheckoutOptions(
  pageId: string,
  amountMinor: number,
  coverFee: boolean,
): Promise<LoveCheckoutOptions> {
  return request<LoveCheckoutOptions>('/api/payments/checkout-options', {
    method: 'POST',
    body: { kind: 'love_contribution', targetId: pageId, amountMinor, coverFee },
  });
}

export async function startLoveContribution(
  input: LoveContributionInput,
): Promise<{ authorizationUrl?: string; orderId: string; amountMinor: number; provider?: PaymentProviderId }> {
  return request('/api/payments/checkout', {
    method: 'POST',
    body: {
      kind: 'love_contribution',
      targetId: input.pageId,
      amountMinor: input.amountMinor,
      coverFee: input.coverFee,
      contributorName: input.contributorName,
      contributorEmail: input.contributorEmail,
      contributorPhone: input.contributorPhone,
      message: input.message,
      anonymous: input.anonymous,
      provider: input.provider,
    },
  });
}

export function getLoveContributionStatus(orderId: string, token: string): Promise<LoveContributionStatus> {
  return request<LoveContributionStatus>(
    `/api/love/status?order=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}`,
  );
}

/** Mirrors the server's half-up fee, for the amount preview before checkout is contacted. */
export function loveFeeCents(amountMinor: number, feeBps: number): number {
  if (!Number.isFinite(amountMinor) || amountMinor <= 0) return 0;
  const bps = Math.min(9_999, Math.max(0, Math.round(feeBps)));
  return Math.floor((Math.round(amountMinor) * bps + 5_000) / 10_000);
}

export function loveBuyerTotalCents(amountMinor: number, feeBps: number, coverFee: boolean): number {
  return coverFee ? amountMinor + loveFeeCents(amountMinor, feeBps) : amountMinor;
}

export function loveShareUrl(pageId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/love/${pageId}`;
}

/** The page type's copy, kept in one place so the editor and public page agree. */
export const LOVE_PAGE_TYPES: Array<{
  id: LovePageType;
  label: string;
  hint: string;
  occasionPlaceholder: string;
  emoji: string;
  /** Brand accent used for the type card's tint and border. */
  accent: string;
}> = [
  {
    id: 'goal',
    label: 'Goal',
    hint: 'Fund an amount toward something',
    occasionPlaceholder: 'New studio equipment',
    emoji: '🎯',
    accent: 'var(--ds-brand-mint)',
  },
  {
    id: 'celebration',
    label: 'Celebration',
    hint: 'Birthday, wedding, baby shower',
    occasionPlaceholder: 'Birthday',
    emoji: '🎉',
    accent: 'var(--ds-brand-amber)',
  },
  {
    id: 'occasion',
    label: 'Occasion',
    hint: 'Farewell, memorial, milestone',
    occasionPlaceholder: 'Farewell',
    emoji: '💐',
    accent: 'var(--ds-brand-lilac)',
  },
  {
    id: 'item',
    label: 'Item',
    hint: 'Fund a specific purchase',
    occasionPlaceholder: 'A new laptop',
    emoji: '🎁',
    accent: 'var(--ds-brand-coral)',
  },
  {
    id: 'open',
    label: 'Open',
    hint: 'No target — just send love',
    occasionPlaceholder: 'Just because',
    emoji: '💌',
    accent: 'var(--ds-brand-blush)',
  },
];
