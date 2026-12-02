/**
 * Send Love pages: creation, public page reads and owner management.
 *
 * Money never lives here. A contribution is priced and fulfilled by the payment engine so the fee,
 * ledger credit and provider verification rules stay in one place. This module only shapes pages
 * and contributions for the browser, and never exposes contributor contact details publicly.
 */
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from './supabaseAdmin.js';
import { uidFromAuthHeader } from './firebaseApp.js';

export interface LoveResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string): LoveResult => ({ status, body: { error } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_TYPES = ['item', 'goal', 'celebration', 'occasion', 'open'] as const;
const STATUSES = ['draft', 'active', 'archived'] as const;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type PageType = (typeof PAGE_TYPES)[number];
type PageStatus = (typeof STATUSES)[number];

interface LovePageRow {
  id: string;
  owner_id: string;
  title: string;
  story: string;
  page_type: PageType;
  occasion: string | null;
  recipient_name: string | null;
  cover_url: string | null;
  target_cents: number | null;
  currency: string;
  deadline: string | null;
  status: PageStatus;
  visibility: string;
  fee_payer: 'seller' | 'buyer';
  allow_anonymous: boolean;
  show_contributor_names: boolean;
  allow_messages: boolean;
  allow_overfunding: boolean;
  created_at: string;
  updated_at: string;
}

interface ContributionRow {
  id: string;
  contributor_name: string;
  contributor_email: string;
  contributor_phone: string | null;
  amount_cents: number;
  fee_cents: number;
  net_cents: number;
  currency: string;
  message: string | null;
  anonymous: boolean;
  hidden: boolean;
  created_at: string;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function optionalText(value: unknown, max: number): string | null {
  const cleaned = text(value, max);
  return cleaned || null;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function integerOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = typeof value === 'string' ? Number(value) : value;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return null;
  return amount;
}

function parseDeadline(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function isMissingTable(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const { code, message } = e as { code?: string; message?: string };
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    /Could not find the table|relation .* does not exist/i.test(message ?? '')
  );
}

function missingSchema(): LoveResult {
  return fail(
    503,
    'Send Love is not available yet because its database migration is missing. ' +
      'Ask the platform operator to apply supabase/migrations/20261201000002_send_love.sql.',
  );
}

/** Mirrors the payment engine's default and bounds so the client preview matches the charge. */
function configuredFeeBps(): number {
  const configured = Number(process.env.PLATFORM_FEE_BPS ?? 1000);
  if (!Number.isFinite(configured)) return 1000;
  return Math.min(9_999, Math.max(0, configured));
}

async function pageRow(id: string): Promise<LovePageRow | null> {
  const { data, error } = await supabaseAdmin().from('love_pages').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as LovePageRow | null) ?? null;
}

async function contributionsFor(pageId: string): Promise<ContributionRow[]> {
  const { data, error } = await supabaseAdmin()
    .from('love_contributions')
    .select('id, contributor_name, contributor_email, contributor_phone, amount_cents, fee_cents, net_cents, currency, message, anonymous, hidden, created_at')
    .eq('page_id', pageId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as ContributionRow[];
}

async function ownerProfile(ownerId: string): Promise<{ name: string; username: string | null; photoUrl: string | null }> {
  const { data, error } = await supabaseAdmin()
    .from('users')
    .select('display_name, username, photo_url')
    .eq('id', ownerId)
    .maybeSingle();
  if (error) throw error;
  return {
    name: data?.display_name || data?.username || 'A Kith member',
    username: data?.username ?? null,
    photoUrl: data?.photo_url ?? null,
  };
}

function totals(contributions: ContributionRow[]): { raisedCents: number; contributorCount: number } {
  return {
    raisedCents: contributions.reduce((sum, row) => sum + Math.max(0, Number(row.net_cents) || 0), 0),
    contributorCount: contributions.length,
  };
}

function pageShape(page: LovePageRow, contributions: ContributionRow[], isOwner: boolean) {
  const { raisedCents, contributorCount } = totals(contributions);
  const target = page.target_cents === null ? null : Math.max(0, page.target_cents);
  const remainingCents = target === null ? null : Math.max(0, target - raisedCents);

  const recent = contributions
    .filter(row => isOwner || !row.hidden)
    .slice(0, 60)
    .map(row => ({
      id: row.id,
      name:
        row.anonymous || !page.show_contributor_names
          ? 'Someone'
          : row.contributor_name || 'A friend',
      amountCents: row.amount_cents,
      message: page.allow_messages && !row.hidden ? row.message : null,
      anonymous: row.anonymous,
      hidden: isOwner ? row.hidden : undefined,
      email: isOwner ? row.contributor_email : undefined,
      createdAt: row.created_at,
    }));

  return {
    id: page.id,
    title: page.title,
    story: page.story,
    pageType: page.page_type,
    occasion: page.occasion,
    recipientName: page.recipient_name,
    coverUrl: page.cover_url,
    targetCents: target,
    currency: page.currency,
    deadline: page.deadline,
    status: page.status,
    visibility: page.visibility,
    feePayer: page.fee_payer,
    allowAnonymous: page.allow_anonymous,
    showContributorNames: page.show_contributor_names,
    allowMessages: page.allow_messages,
    allowOverfunding: page.allow_overfunding,
    createdAt: page.created_at,
    updatedAt: page.updated_at,
    raisedCents,
    remainingCents,
    contributorCount,
    progressPercent:
      target && target > 0 ? Math.min(100, Math.round((raisedCents / target) * 100)) : null,
    isOwner,
    contributions: recent,
  };
}

/** Public page read. Drafts are visible only to their owner; unlisted active pages work by link. */
export async function getLovePage(id: string, authorization?: string): Promise<LoveResult> {
  if (!UUID_RE.test(id)) return fail(400, 'Invalid page');
  const viewer = await uidFromAuthHeader(authorization);

  try {
    const page = await pageRow(id);
    if (!page) return fail(404, 'Page not found');
    if (page.status === 'draft' && page.owner_id !== viewer) return fail(404, 'Page not found');

    const [owner, contributions] = await Promise.all([ownerProfile(page.owner_id), contributionsFor(page.id)]);
    return {
      status: 200,
      body: {
        page: pageShape(page, contributions, page.owner_id === viewer),
        owner,
        viewerId: viewer,
        canContribute: page.status === 'active' && page.owner_id !== viewer,
        feeBps: configuredFeeBps(),
      },
    };
  } catch (e) {
    if (isMissingTable(e)) return missingSchema();
    console.error('Love page read failed:', e);
    return fail(500, 'Could not load this page');
  }
}

/** The signed-in member's pages, with progress. */
export async function getMyLovePages(authorization?: string): Promise<LoveResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  try {
    const { data, error } = await supabaseAdmin()
      .from('love_pages')
      .select('*')
      .eq('owner_id', uid)
      .order('updated_at', { ascending: false });
    if (error) throw error;

    const pages = await Promise.all(
      ((data ?? []) as LovePageRow[]).map(async page => {
        const contributions = await contributionsFor(page.id);
        const shaped = pageShape(page, contributions, true);
        // The list only needs the headline progress, not every contribution.
        return { ...shaped, contributions: [] };
      }),
    );

    return { status: 200, body: { pages } };
  } catch (e) {
    if (isMissingTable(e)) return missingSchema();
    console.error('Love pages list failed:', e);
    return fail(500, 'Could not load your pages');
  }
}

/** Creates or updates a page owned by the caller. */
export async function saveLovePage(body: any, authorization?: string): Promise<LoveResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');

  const requestedId = typeof body?.id === 'string' && body.id.trim() ? body.id.trim() : randomUUID();
  if (!UUID_RE.test(requestedId)) return fail(400, 'Invalid page id');

  try {
    const existing = await pageRow(requestedId);
    if (existing && existing.owner_id !== uid) return fail(403, 'This page belongs to someone else');

    const title = text(body?.title, 120);
    const story = text(body?.story, 5000);
    const pageType = PAGE_TYPES.includes(body?.pageType) ? (body.pageType as PageType) : 'goal';
    const status = STATUSES.includes(body?.status) ? (body.status as PageStatus) : 'draft';
    const coverUrl = optionalText(body?.coverUrl, 800);
    const targetCents = integerOrNull(body?.targetCents);
    const deadline = parseDeadline(body?.deadline);
    const feePayer = body?.feePayer === 'seller' ? 'seller' : 'buyer';
    const visibility = body?.visibility === 'public' ? 'public' : 'unlisted';

    if (body?.targetCents !== null && body?.targetCents !== undefined && targetCents === null) {
      return fail(400, 'Enter a valid target amount');
    }
    if (coverUrl && !/^https:\/\//i.test(coverUrl)) return fail(400, 'Upload a cover image before saving');
    if (status === 'active') {
      if (!title) return fail(400, 'Add a title before publishing');
      if (!coverUrl) return fail(400, 'Add a cover image before publishing');
      if (pageType !== 'open' && !(targetCents && targetCents > 0)) {
        return fail(400, 'Add a target amount before publishing');
      }
    }

    if (existing) {
      const contributions = await contributionsFor(existing.id);
      if (contributions.length > 0 && body?.currency && body.currency !== existing.currency) {
        return fail(409, 'Currency is locked once money has been contributed');
      }
    }

    const row = {
      owner_id: uid,
      title,
      story,
      page_type: pageType,
      occasion: optionalText(body?.occasion, 80),
      recipient_name: optionalText(body?.recipientName, 100),
      cover_url: coverUrl,
      target_cents: pageType === 'open' ? null : targetCents,
      // NGN is the only launch currency; the schema keeps a currency column for later.
      currency: 'NGN',
      deadline,
      status,
      visibility,
      fee_payer: feePayer,
      allow_anonymous: booleanOr(body?.allowAnonymous, true),
      show_contributor_names: booleanOr(body?.showContributorNames, true),
      allow_messages: booleanOr(body?.allowMessages, true),
      allow_overfunding: booleanOr(body?.allowOverfunding, true),
      updated_at: new Date().toISOString(),
    };

    if (existing) {
      const { error } = await supabaseAdmin().from('love_pages').update(row).eq('id', existing.id);
      if (error) throw error;
    } else {
      const { error } = await supabaseAdmin().from('love_pages').insert({ id: requestedId, ...row });
      if (error) throw error;
    }

    const saved = await pageRow(requestedId);
    if (!saved) throw new Error('Page disappeared after save');
    const contributions = await contributionsFor(saved.id);
    return { status: 200, body: { page: pageShape(saved, contributions, true) } };
  } catch (e) {
    if (isMissingTable(e)) return missingSchema();
    console.error('Love page save failed:', e);
    return fail(500, 'Could not save this page');
  }
}

/** Owner moderation: hide or restore a contribution message without touching the money. */
export async function hideLoveContribution(body: any, authorization?: string): Promise<LoveResult> {
  const uid = await uidFromAuthHeader(authorization);
  if (!uid) return fail(401, 'Sign in required');
  const contributionId = typeof body?.contributionId === 'string' ? body.contributionId : '';
  if (!UUID_RE.test(contributionId)) return fail(400, 'Invalid contribution');

  try {
    const { data: contribution, error } = await supabaseAdmin()
      .from('love_contributions')
      .select('id, page_id')
      .eq('id', contributionId)
      .maybeSingle();
    if (error) throw error;
    if (!contribution) return fail(404, 'Contribution not found');

    const page = await pageRow(contribution.page_id);
    if (!page || page.owner_id !== uid) return fail(403, 'This page belongs to someone else');

    const { error: updateError } = await supabaseAdmin()
      .from('love_contributions')
      .update({ hidden: body?.hidden !== false })
      .eq('id', contributionId);
    if (updateError) throw updateError;

    return { status: 200, body: { hidden: body?.hidden !== false } };
  } catch (e) {
    if (isMissingTable(e)) return missingSchema();
    console.error('Love contribution hide failed:', e);
    return fail(500, 'Could not update this contribution');
  }
}

export function isLovePageType(value: unknown): value is PageType {
  return PAGE_TYPES.includes(value as PageType);
}

export function isLovePageStatus(value: unknown): value is PageStatus {
  return STATUSES.includes(value as PageStatus);
}

export function isValidLoveEmail(value: unknown): value is string {
  return typeof value === 'string' && EMAIL_RE.test(value.trim());
}
