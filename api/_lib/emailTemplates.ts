/**
 * Transactional email templates. Every template returns both `html` and `text` because Notix sends
 * both parts and plain-text fallbacks improve deliverability.
 *
 * Keep all interpolated values escaped through `escapeHtml`; the text version is plain text.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface EmailLineItem {
  name: string;
  amountCents: number;
  quantity?: number;
}

// Mirrors the Kith design-system tokens (src/design-system/tokens.css): warm ink shell, cream
// card, ragged ink type and coral accents. Keep these as hex values for broad email-client support.
const BRAND = {
  background: '#0e0b13',
  card: '#f7f2e8',
  text: '#211a28',
  muted: '#6f6674',
  border: '#e2d8c8',
  accent: '#c9452a',
  accentBright: '#ff6b4a',
  accentDark: '#171120',
  soft: '#fffaf2',
  footer: '#f1e9dc',
};

const FONT_SANS = "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const FONT_DISPLAY = "'Space Grotesk','Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function emailLogoUrl(): string {
  const base = (process.env.APP_URL || 'https://kithhq.app').replace(/\/+$/, '');
  return `${base}/logo.jpg`;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatMoney(minor: number, currency: string): string {
  const amount = (Number.isFinite(minor) ? minor : 0) / 100;
  const code = (currency || 'NGN').toUpperCase();
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    return `${code} ${amount.toFixed(2)}`;
  }
}

function formatDateTime(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(date) + ' UTC';
  } catch {
    return date.toISOString();
  }
}

function firstName(name?: string | null): string {
  const cleaned = (name || '').trim();
  if (!cleaned) return 'there';
  return cleaned.split(/\s+/)[0];
}

interface LayoutInput {
  preheader: string;
  heading: string;
  intro?: string;
  bodyHtml?: string;
  cta?: { label: string; url: string };
  footnote?: string;
  /** Already-escaped HTML for links or extra footer copy. */
  footnoteHtml?: string;
}

function layout({ preheader, heading, intro, bodyHtml, cta, footnote, footnoteHtml }: LayoutInput): string {
  const introHtml = intro ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:${BRAND.text};">${escapeHtml(intro)}</p>` : '';
  const ctaHtml = cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0 8px;"><tr><td style="border-radius:999px;background:${BRAND.accentDark};"><a href="${escapeHtml(cta.url)}" style="display:inline-block;padding:13px 24px;font-family:${FONT_SANS};font-size:14px;font-weight:700;color:${BRAND.card};text-decoration:none;border-radius:999px;">${escapeHtml(cta.label)}</a></td></tr></table>`
    : '';
  const footnoteHtmlBlock = footnote
    ? `<p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:${BRAND.muted};">${escapeHtml(footnote)}</p>`
    : '';
  const extraFooterHtml = footnoteHtml
    ? `<p style="margin:10px 0 0;font-size:12px;line-height:1.6;color:${BRAND.muted};">${footnoteHtml}</p>`
    : '';
  const logoUrl = escapeHtml(emailLogoUrl());

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<title>${escapeHtml(heading)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${BRAND.background};font-family:${FONT_SANS};color:${BRAND.text};-webkit-font-smoothing:antialiased;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.background};padding:32px 14px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${BRAND.card};border-radius:26px;overflow:hidden;">
<tr><td style="padding:22px 30px;background:${BRAND.accentDark};">
<table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td width="38" height="38" align="center" valign="middle" style="width:38px;height:38px;border-radius:11px;background:${BRAND.card};overflow:hidden;">
<img src="${logoUrl}" width="28" height="30" alt="Kith" style="display:block;width:28px;height:30px;border:0;outline:none;text-decoration:none;">
</td>
<td style="padding-left:10px;font-family:${FONT_DISPLAY};font-size:22px;font-weight:600;letter-spacing:-0.05em;color:${BRAND.card};">kith</td>
</tr></table>
</td></tr>
<tr><td style="padding:26px 30px 30px;background:${BRAND.card};">
<h1 style="margin:0 0 16px;font-family:${FONT_DISPLAY};font-size:25px;font-weight:600;line-height:1.15;letter-spacing:-0.04em;color:${BRAND.text};">${escapeHtml(heading)}</h1>
${introHtml}
${bodyHtml || ''}
${ctaHtml}
${footnoteHtmlBlock}
${extraFooterHtml}
</td></tr>
<tr><td style="padding:18px 30px;border-top:1px solid ${BRAND.border};background:${BRAND.footer};font-family:${FONT_SANS};font-size:11px;line-height:1.6;color:${BRAND.muted};">
Kith — a home for the people you choose.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function linesToHtml(lines: string[]): string {
  return lines
    .map(
      (line) =>
        `<p style="margin:0 0 10px;font-size:14px;line-height:1.65;color:${BRAND.text};">${escapeHtml(line)}</p>`,
    )
    .join('');
}

function summaryTable(rows: Array<{ label: string; value: string; strong?: boolean }>): string {
  const body = rows
    .map(
      (row) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.muted};">${escapeHtml(row.label)}</td><td align="right" style="padding:8px 0;border-bottom:1px solid ${BRAND.border};font-size:13px;color:${BRAND.text};${row.strong ? 'font-weight:700;' : ''}">${escapeHtml(row.value)}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0 4px;border-collapse:collapse;">${body}</table>`;
}

function itemRowsHtml(items: EmailLineItem[], currency: string): string {
  return items
    .map((item) => {
      const qty = item.quantity && item.quantity > 1 ? ` × ${item.quantity}` : '';
      return `<tr><td style="padding:7px 0;font-size:14px;color:${BRAND.text};">${escapeHtml(item.name)}${escapeHtml(qty)}</td><td align="right" style="padding:7px 0;font-size:14px;color:${BRAND.text};">${escapeHtml(formatMoney(item.amountCents, currency))}</td></tr>`;
    })
    .join('');
}

function textFooter(): string {
  return 'Kith — a home for the people you choose.';
}

// ---------------------------------------------------------------------------
// Account & security
// ---------------------------------------------------------------------------

export function welcomeEmail(input: { name?: string | null; appUrl: string }): RenderedEmail {
  const name = firstName(input.name);
  const subject = 'Welcome to Kith';
  const intro = `Hi ${name}, welcome to Kith. Your account is ready — communities, live rooms, events, bounties and creative work are all waiting.`;
  const lines = [
    'A few good places to start:',
    '• Finish your profile so people know who they are following.',
    '• Join or create a community around something you care about.',
    '• Share your first post, product or event.',
  ];
  const bodyHtml = linesToHtml(lines);
  const url = `${input.appUrl}/feed`;
  return {
    subject,
    html: layout({
      preheader: 'Your Kith account is ready.',
      heading: `Welcome to Kith, ${name}`,
      intro,
      bodyHtml,
      cta: { label: 'Open Kith', url },
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      ...lines,
      '',
      `Open Kith: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function passwordResetEmail(input: {
  name?: string | null;
  resetUrl: string;
  expiresInMinutes?: number;
}): RenderedEmail {
  const name = firstName(input.name);
  const minutes = input.expiresInMinutes ?? 60;
  const subject = 'Reset your Kith password';
  const intro = `Hi ${name}, we received a request to reset your Kith password. Use the button below to choose a new one.`;
  const footnote = `This link expires in ${minutes} minutes. If you didn't ask to reset your password, you can ignore this email — your password will stay the same.`;
  return {
    subject,
    html: layout({
      preheader: 'Choose a new password for your Kith account.',
      heading: 'Reset your password',
      intro,
      cta: { label: 'Choose a new password', url: input.resetUrl },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      `Choose a new password: ${input.resetUrl}`,
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function securityAlertEmail(input: {
  name?: string | null;
  title: string;
  detail: string;
  occurredAt?: string;
  appUrl: string;
  actionUrl?: string;
  actionLabel?: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const when = formatDateTime(input.occurredAt || new Date().toISOString());
  const subject = `Security alert: ${input.title}`;
  const rows = summaryTable([
    { label: 'What happened', value: input.title },
    ...(when ? [{ label: 'When', value: when }] : []),
  ]);
  const bodyHtml = `${rows}${linesToHtml([input.detail])}`;
  const url = input.actionUrl || `${input.appUrl}/settings`;
  return {
    subject,
    html: layout({
      preheader: input.title,
      heading: `Security alert: ${input.title}`,
      intro: `Hi ${name}, something important changed on your Kith account.`,
      bodyHtml,
      cta: { label: input.actionLabel || 'Review account security', url },
      footnote: "If this wasn't you, secure your email account and contact Kith support right away.",
    }),
    text: [
      `Hi ${name},`,
      '',
      'Security alert: ' + input.title,
      ...(when ? [`When: ${when}`] : []),
      '',
      input.detail,
      '',
      `${input.actionLabel || 'Review account security'}: ${url}`,
      '',
      "If this wasn't you, secure your email account and contact Kith support right away.",
      '',
      textFooter(),
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Orders, sales, Send Love
// ---------------------------------------------------------------------------

export function orderReceiptEmail(input: {
  name?: string | null;
  orderId: string;
  kindLabel: string;
  items: EmailLineItem[];
  totalCents: number;
  currency: string;
  paidAt?: string | null;
  appUrl: string;
  linkPath: string;
  periodEnd?: string | null;
  isSubscription?: boolean;
}): RenderedEmail {
  const name = firstName(input.name);
  const total = formatMoney(input.totalCents, input.currency);
  const subject = `Your Kith receipt — ${input.kindLabel}`;
  const when = formatDateTime(input.paidAt || new Date().toISOString());
  const itemsHtml = input.items.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 4px;border-collapse:collapse;">${itemRowsHtml(input.items, input.currency)}<tr><td style="padding:10px 0 0;font-size:14px;font-weight:700;color:${BRAND.text};">Total</td><td align="right" style="padding:10px 0 0;font-size:14px;font-weight:700;color:${BRAND.text};">${escapeHtml(total)}</td></tr></table>`
    : '';
  const metaRows = summaryTable([
    { label: 'Order', value: input.orderId },
    ...(when ? [{ label: 'Paid', value: when }] : []),
    ...(input.isSubscription && input.periodEnd ? [{ label: 'Current period ends', value: formatDateTime(input.periodEnd) }] : []),
  ]);
  const url = `${input.appUrl}${input.linkPath}`;
  const lines = input.items.map((item) => `${item.name}${item.quantity && item.quantity > 1 ? ` × ${item.quantity}` : ''}: ${formatMoney(item.amountCents, input.currency)}`);
  return {
    subject,
    html: layout({
      preheader: `${input.kindLabel} receipt — ${total}`,
      heading: input.isSubscription ? `${input.kindLabel} confirmed` : 'Thanks for your order',
      intro: `Hi ${name}, your payment went through. Here are the details for your records.`,
      bodyHtml: `${itemsHtml}${metaRows}`,
      cta: { label: input.isSubscription ? 'Manage billing' : 'View in Kith', url },
      footnote: 'Keep this email as your receipt. Questions? Reply to this message and we will help.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `${input.kindLabel} receipt — ${total}`,
      ...lines,
      `Total: ${total}`,
      `Order: ${input.orderId}`,
      ...(when ? [`Paid: ${when}`] : []),
      ...(input.isSubscription && input.periodEnd ? [`Current period ends: ${formatDateTime(input.periodEnd)}`] : []),
      '',
      `View in Kith: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function newSaleEmail(input: {
  name?: string | null;
  orderId: string;
  items: EmailLineItem[];
  grossCents: number;
  netCents: number;
  currency: string;
  appUrl: string;
  linkPath: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const gross = formatMoney(input.grossCents, input.currency);
  const net = formatMoney(input.netCents, input.currency);
  const subject = `You made a sale — ${gross}`;
  const itemsHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0 4px;border-collapse:collapse;">${itemRowsHtml(input.items, input.currency)}</table>`;
  const rows = summaryTable([
    { label: 'Sale total', value: gross },
    { label: 'Your earnings', value: net, strong: true },
    { label: 'Order', value: input.orderId },
  ]);
  const url = `${input.appUrl}${input.linkPath}`;
  return {
    subject,
    html: layout({
      preheader: `New sale: ${gross} (${net} to you)`,
      heading: 'You made a sale',
      intro: `Hi ${name}, someone just bought from you on Kith.`,
      bodyHtml: `${itemsHtml}${rows}`,
      cta: { label: 'View order', url },
      footnote: 'Payouts become available after the hold period shown in Studio → Payouts.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `You made a sale: ${gross}`,
      ...input.items.map((item) => `${item.name}${item.quantity && item.quantity > 1 ? ` × ${item.quantity}` : ''}: ${formatMoney(item.amountCents, input.currency)}`),
      `Sale total: ${gross}`,
      `Your earnings: ${net}`,
      `Order: ${input.orderId}`,
      '',
      `View order: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function loveContributionReceiptEmail(input: {
  name?: string | null;
  pageTitle: string;
  hostName?: string | null;
  amountCents: number;
  currency: string;
  message?: string | null;
  pageUrl: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const subject = `Your Send Love receipt — ${amount}`;
  const rows = summaryTable([
    { label: 'Page', value: input.pageTitle },
    ...(input.hostName ? [{ label: 'For', value: input.hostName }] : []),
    { label: 'Amount', value: amount, strong: true },
    ...(input.message ? [{ label: 'Your message', value: input.message }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `Thank you for sending ${amount} to ${input.pageTitle}.`,
      heading: 'Thank you for sending love',
      intro: `Hi ${name}, your contribution to “${input.pageTitle}” went through.`,
      bodyHtml: rows,
      cta: { label: 'View page', url: input.pageUrl },
      footnote: 'Keep this email as your receipt.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `Thank you for sending ${amount} to “${input.pageTitle}”.`,
      `Amount: ${amount}`,
      ...(input.message ? [`Message: ${input.message}`] : []),
      '',
      `View page: ${input.pageUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function loveContributionAlertEmail(input: {
  name?: string | null;
  contributorName: string;
  anonymous: boolean;
  pageTitle: string;
  amountCents: number;
  currency: string;
  message?: string | null;
  pageUrl: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const contributor = input.anonymous ? 'Someone' : input.contributorName || 'A friend';
  const subject = `${contributor} sent ${amount} to ${input.pageTitle}`;
  const rows = summaryTable([
    { label: 'From', value: contributor },
    { label: 'Page', value: input.pageTitle },
    { label: 'Amount', value: amount, strong: true },
    ...(input.message ? [{ label: 'Message', value: input.message }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${contributor} sent ${amount}.`,
      heading: 'Someone sent you love',
      intro: `Hi ${name}, ${contributor} just contributed to “${input.pageTitle}”.`,
      bodyHtml: rows,
      cta: { label: 'View contributions', url: input.pageUrl },
    }),
    text: [
      `Hi ${name},`,
      '',
      `${contributor} just contributed ${amount} to “${input.pageTitle}”.`,
      `From: ${contributor}`,
      `Amount: ${amount}`,
      ...(input.message ? [`Message: ${input.message}`] : []),
      '',
      `View contributions: ${input.pageUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Payouts, refunds, subscriptions
// ---------------------------------------------------------------------------

export function payoutUpdateEmail(input: {
  name?: string | null;
  status: 'pending' | 'paid' | 'failed';
  amountCents: number;
  currency: string;
  payoutId: string;
  accountLast4?: string | null;
  accountName?: string | null;
  reason?: string | null;
  appUrl: string;
  linkPath: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const url = `${input.appUrl}${input.linkPath}`;
  const destination = input.accountLast4
    ? `${input.accountName || 'your bank account'} ••••${input.accountLast4}`
    : input.accountName || 'your bank account';

  const copy = {
    pending: {
      subject: `Payout on its way — ${amount}`,
      heading: 'Your payout is on its way',
      intro: `Hi ${name}, we started a payout of ${amount} to ${destination}. It usually arrives within a few minutes.`,
      cta: 'View payouts',
    },
    paid: {
      subject: `Payout paid — ${amount}`,
      heading: 'Your payout has been paid',
      intro: `Hi ${name}, your payout of ${amount} to ${destination} is complete.`,
      cta: 'View payouts',
    },
    failed: {
      subject: `Payout could not be completed — ${amount}`,
      heading: 'Your payout could not be completed',
      intro: `Hi ${name}, your payout of ${amount} to ${destination} did not go through. The amount has been returned to your available balance.`,
      cta: 'Review payout',
    },
  }[input.status];

  const rows = summaryTable([
    { label: 'Amount', value: amount, strong: true },
    { label: 'Status', value: input.status === 'pending' ? 'Pending' : input.status === 'paid' ? 'Paid' : 'Failed' },
    { label: 'Payout', value: input.payoutId },
    ...(input.reason && input.status === 'failed' ? [{ label: 'Reason', value: input.reason }] : []),
  ]);

  return {
    subject: copy.subject,
    html: layout({
      preheader: `${copy.subject}`,
      heading: copy.heading,
      intro: copy.intro,
      bodyHtml: rows,
      cta: { label: copy.cta, url },
      footnote: input.status === 'failed' ? 'You can request a new payout from Studio → Payouts once your bank details are up to date.' : undefined,
    }),
    text: [
      `Hi ${name},`,
      '',
      copy.intro,
      `Amount: ${amount}`,
      `Payout: ${input.payoutId}`,
      ...(input.reason && input.status === 'failed' ? [`Reason: ${input.reason}`] : []),
      '',
      `${copy.cta}: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function refundUpdateEmail(input: {
  name?: string | null;
  role: 'buyer' | 'seller';
  status: 'completed' | 'failed';
  amountCents: number;
  currency: string;
  orderId: string;
  itemName?: string | null;
  reason?: string | null;
  appUrl: string;
  linkPath: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const url = `${input.appUrl}${input.linkPath}`;
  const isBuyer = input.role === 'buyer';
  const subject =
    input.status === 'completed'
      ? isBuyer
        ? `Your refund of ${amount} is complete`
        : `Refund issued — ${amount}`
      : isBuyer
        ? `Refund update for your order`
        : `Refund could not be completed — ${amount}`;
  const heading =
    input.status === 'completed'
      ? isBuyer
        ? 'Your refund is complete'
        : 'A refund was issued'
      : isBuyer
        ? 'We could not complete your refund'
        : 'A refund could not be completed';
  const intro =
    input.status === 'completed'
      ? isBuyer
        ? `Hi ${name}, your refund of ${amount} for order ${input.orderId} has been processed. It may take a few business days to appear on your statement.`
        : `Hi ${name}, a refund of ${amount} for order ${input.orderId} was issued to the buyer and deducted from your balance.`
      : isBuyer
        ? `Hi ${name}, we could not complete the refund of ${amount} for order ${input.orderId}. Our team will follow up, or reply to this email for help.`
        : `Hi ${name}, the refund of ${amount} for order ${input.orderId} did not go through. The reserved amount has been returned to your balance.`;

  const rows = summaryTable([
    { label: 'Amount', value: amount, strong: true },
    { label: 'Order', value: input.orderId },
    ...(input.itemName ? [{ label: 'Item', value: input.itemName }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ]);

  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro,
      bodyHtml: rows,
      cta: { label: isBuyer ? 'View order' : 'View orders', url },
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      `Amount: ${amount}`,
      `Order: ${input.orderId}`,
      ...(input.itemName ? [`Item: ${input.itemName}`] : []),
      ...(input.reason ? [`Reason: ${input.reason}`] : []),
      '',
      `View: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function subscriptionUpdateEmail(input: {
  name?: string | null;
  status: 'cancelled' | 'payment_failed';
  planName: string;
  periodEnd?: string | null;
  accessUntil?: string | null;
  amountCents?: number | null;
  currency?: string | null;
  reason?: string | null;
  appUrl: string;
  linkPath: string;
  /** True for a follow-up reminder after the initial failure notice. */
  retryNotice?: boolean;
  retryStage?: string | null;
}): RenderedEmail {
  const name = firstName(input.name);
  const url = `${input.appUrl}${input.linkPath}`;
  const periodEnd = formatDateTime(input.periodEnd);
  const accessUntil = formatDateTime(input.accessUntil);
  const amount =
    input.amountCents && input.currency ? formatMoney(input.amountCents, input.currency) : '';

  const isCancelled = input.status === 'cancelled';
  const isRetry = !isCancelled && input.retryNotice === true;
  const subject = isCancelled
    ? `${input.planName} cancelled`
    : isRetry
      ? `Action still needed: renew ${input.planName}`
      : `${input.planName} payment failed`;
  const heading = isCancelled
    ? 'Your subscription was cancelled'
    : isRetry
      ? 'Your renewal payment still needs attention'
      : 'We could not renew your subscription';
  const intro = isCancelled
    ? periodEnd
      ? `Hi ${name}, your ${input.planName} renewal has been cancelled. You keep access until ${periodEnd}.`
      : `Hi ${name}, your ${input.planName} subscription has been cancelled.`
    : isRetry
      ? `Hi ${name}, we still could not collect the renewal payment for ${input.planName}${amount ? ` (${amount})` : ''}.${accessUntil ? ` Update your payment method before ${accessUntil} to keep access.` : ' Update your payment method to keep access.'}`
      : `Hi ${name}, the latest payment for ${input.planName}${amount ? ` (${amount})` : ''} did not go through. Renew before your grace period ends to keep access.`;

  const rows = summaryTable([
    { label: 'Plan', value: input.planName },
    ...(amount ? [{ label: 'Amount', value: amount }] : []),
    ...(periodEnd ? [{ label: isCancelled ? 'Access until' : 'Paid through', value: periodEnd }] : []),
    ...(accessUntil && !isCancelled ? [{ label: 'Access until', value: accessUntil, strong: isRetry }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ]);

  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro,
      bodyHtml: rows,
      cta: { label: isCancelled ? 'Manage subscription' : 'Update payment', url },
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      `Plan: ${input.planName}`,
      ...(amount ? [`Amount: ${amount}`] : []),
      ...(periodEnd ? [`${isCancelled ? 'Access until' : 'Paid through'}: ${periodEnd}`] : []),
      ...(accessUntil && !isCancelled ? [`Access until: ${accessUntil}`] : []),
      ...(input.reason ? [`Reason: ${input.reason}`] : []),
      '',
      `Manage subscription: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function paymentFailedEmail(input: {
  name?: string | null;
  itemLabel: string;
  amountCents: number;
  currency: string;
  orderId?: string | null;
  reason?: string | null;
  retryUrl: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const subject = `Payment failed — ${input.itemLabel}`;
  const rows = summaryTable([
    { label: 'Item', value: input.itemLabel },
    { label: 'Amount', value: amount, strong: true },
    ...(input.orderId ? [{ label: 'Order', value: input.orderId }] : []),
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${subject}. You have not been charged.`,
      heading: 'Your payment did not go through',
      intro: `Hi ${name}, we could not complete the payment for your ${input.itemLabel}. You have not been charged — you can try again with the same or another payment method.`,
      bodyHtml: rows,
      cta: { label: 'Try payment again', url: input.retryUrl },
      footnote: 'If this keeps happening, check with your bank or reply to this email for help.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `We could not complete the payment for your ${input.itemLabel}. You have not been charged.`,
      `Amount: ${amount}`,
      ...(input.orderId ? [`Order: ${input.orderId}`] : []),
      ...(input.reason ? [`Reason: ${input.reason}`] : []),
      '',
      `Try payment again: ${input.retryUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function downloadReadyEmail(input: {
  name?: string | null;
  items: string[];
  libraryUrl: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const subject = input.items.length === 1 ? 'Your download is ready' : 'Your downloads are ready';
  const itemLines = input.items.length ? input.items.map((item) => `• ${item}`) : ['• Your purchase'];
  const rows = summaryTable(
    input.items.length
      ? input.items.map((item) => ({ label: 'Item', value: item }))
      : [{ label: 'Item', value: 'Your purchase' }],
  );
  return {
    subject,
    html: layout({
      preheader: 'Your digital purchase is ready in Library.',
      heading: subject,
      intro: `Hi ${name}, your purchase is ready to download from your Kith Library.`,
      bodyHtml: rows,
      cta: { label: 'Open Library', url: input.libraryUrl },
      footnote: 'You can always find your purchases again under Library in Kith.',
    }),
    text: [
      `Hi ${name},`,
      '',
      'Your purchase is ready to download from your Kith Library.',
      ...itemLines,
      '',
      `Open Library: ${input.libraryUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function boostReceiptEmail(input: {
  name?: string | null;
  kind: 'event' | 'product';
  targetName: string;
  tierLabel: string;
  endsAt?: string | null;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const label = input.kind === 'event' ? 'event boost' : 'product promotion';
  const ends = formatDateTime(input.endsAt);
  const subject = input.kind === 'event' ? `Your event boost is live` : `Your product promotion is live`;
  const rows = summaryTable([
    { label: input.kind === 'event' ? 'Event' : 'Product', value: input.targetName },
    { label: 'Boost', value: input.tierLabel },
    ...(ends ? [{ label: 'Runs until', value: ends, strong: true }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.targetName} is being promoted.`,
      heading: input.kind === 'event' ? 'Your event boost is live' : 'Your promotion is live',
      intro: `Hi ${name}, your ${label} for “${input.targetName}” is active and starts appearing in promoted placements right away.`,
      bodyHtml: rows,
      cta: { label: input.kind === 'event' ? 'View event' : 'View product', url: input.url },
      footnote: 'We will email you before the promotion ends so you can extend it if you want.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `Your ${label} for “${input.targetName}” is live.`,
      `Boost: ${input.tierLabel}`,
      ...(ends ? [`Runs until: ${ends}`] : []),
      '',
      `View: ${input.url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function boostExpiryEmail(input: {
  name?: string | null;
  kind: 'event' | 'product';
  targetName: string;
  endsAt?: string | null;
  renewUrl: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const ends = formatDateTime(input.endsAt);
  const label = input.kind === 'event' ? 'event boost' : 'product promotion';
  const subject = input.kind === 'event' ? 'Your event boost ends soon' : 'Your product promotion ends soon';
  const rows = summaryTable([
    { label: input.kind === 'event' ? 'Event' : 'Product', value: input.targetName },
    ...(ends ? [{ label: 'Ends', value: ends, strong: true }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.targetName} stops being promoted soon.`,
      heading: subject,
      intro: `Hi ${name}, your ${label} for “${input.targetName}” ends soon. Extend it to keep the extra reach.`,
      bodyHtml: rows,
      cta: { label: 'Extend promotion', url: input.renewUrl },
    }),
    text: [
      `Hi ${name},`,
      '',
      `Your ${label} for “${input.targetName}” ends soon.`,
      ...(ends ? [`Ends: ${ends}`] : []),
      '',
      `Extend promotion: ${input.renewUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function loveMilestoneEmail(input: {
  name?: string | null;
  pageTitle: string;
  milestoneLabel: string;
  totalRaisedCents: number;
  currency: string;
  targetCents?: number | null;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const total = formatMoney(input.totalRaisedCents, input.currency);
  const target =
    input.targetCents && input.targetCents > 0 ? formatMoney(input.targetCents, input.currency) : '';
  const subject = `Milestone reached: ${input.pageTitle}`;
  const rows = summaryTable([
    { label: 'Page', value: input.pageTitle },
    { label: 'Milestone', value: input.milestoneLabel, strong: true },
    { label: 'Raised so far', value: total },
    ...(target ? [{ label: 'Target', value: target }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.pageTitle} reached ${input.milestoneLabel}.`,
      heading: `Your page hit a milestone 🎉`,
      intro: `Hi ${name}, your Send Love page “${input.pageTitle}” just reached ${input.milestoneLabel}.`,
      bodyHtml: rows,
      cta: { label: 'View Send Love page', url: input.url },
    }),
    text: [
      `Hi ${name},`,
      '',
      `Your Send Love page “${input.pageTitle}” just reached ${input.milestoneLabel}.`,
      `Raised so far: ${total}`,
      ...(target ? [`Target: ${target}`] : []),
      '',
      `View page: ${input.url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Activity notifications — dedicated copy per category (Phase 2)
// ---------------------------------------------------------------------------

export interface ActivityNotificationEmailInput {
  name?: string | null;
  type: string;
  senderName?: string | null;
  content: string;
  appUrl: string;
  linkPath: string;
}

interface ActivityCopy {
  label: string;
  subject: string;
  heading: string;
  cta: string;
}

export function activityNotificationCopy(
  type: string,
  sender: string,
  content: string,
): ActivityCopy {
  switch (type) {
    case 'like':
      return { label: 'New like', subject: `${sender} liked your post`, heading: 'Someone liked your post', cta: 'View post' };
    case 'comment':
      return { label: 'New comment', subject: `${sender} commented`, heading: 'New comment on your post', cta: 'View conversation' };
    case 'mention':
      return { label: 'New mention', subject: `${sender} mentioned you`, heading: 'You were mentioned', cta: 'View mention' };
    case 'repost':
      return { label: 'New repost', subject: `${sender} reposted your post`, heading: 'Your post was reposted', cta: 'View post' };
    case 'quote':
      return { label: 'New quote', subject: `${sender} quoted your post`, heading: 'Your post was quoted', cta: 'View quote' };
    case 'new_post':
      return { label: 'New post', subject: `New post from ${sender}`, heading: 'New post from someone you follow', cta: 'Read post' };
    case 'message':
      return { label: 'New message', subject: `${sender} sent you a message`, heading: 'New message', cta: 'Reply in Kith' };
    case 'message_request':
      return { label: 'New message request', subject: `${sender} sent you a message request`, heading: 'New message request', cta: 'Review request' };
    case 'channel_mention':
      return { label: 'Channel mention', subject: `${sender} mentioned you in a community`, heading: 'You were mentioned in a community channel', cta: 'Open community' };
    case 'community':
      return { label: 'Community update', subject: `${sender} updated your community`, heading: 'Community update', cta: 'Open community' };
    case 'community_post':
      return { label: 'Community post', subject: `New post in your community from ${sender}`, heading: 'New community post', cta: 'Read in community' };
    case 'event_invite':
      return { label: 'Event invite', subject: `${sender} invited you to an event`, heading: 'You have an event invite', cta: 'View event' };
    case 'event_reminder':
      return { label: 'Event reminder', subject: `Event reminder: ${sender}`, heading: 'Event reminder', cta: 'View event' };
    case 'challenge':
      return { label: 'Challenge update', subject: `Challenge update from ${sender}`, heading: 'Challenge update', cta: 'View challenge' };
    case 'xp_gift':
      return { label: 'Gift received', subject: `${sender} sent you a gift`, heading: 'You received a gift', cta: 'Open Kith' };
    case 'wallet':
      return { label: 'Wallet update', subject: 'Your wallet was updated', heading: 'Wallet update', cta: 'View wallet' };
    case 'purchase':
      return { label: 'Purchase update', subject: 'Purchase update from Kith', heading: 'Purchase update', cta: 'View order' };
    case 'payout':
      return { label: 'Payout update', subject: 'Payout update from Kith', heading: 'Payout update', cta: 'View payouts' };
    case 'system':
      return { label: 'Kith update', subject: 'Kith update', heading: 'Kith update', cta: 'Open Kith' };
    default:
      return {
        label: 'New activity',
        subject: `New activity from ${sender}`,
        heading: 'New activity on Kith',
        cta: 'Open Kith',
      };
  }
}

export function activityNotificationEmail(input: ActivityNotificationEmailInput): RenderedEmail {
  const name = firstName(input.name);
  const sender = (input.senderName || 'Someone').trim() || 'Someone';
  const line = `${sender} ${input.content}`.trim();
  const copy = activityNotificationCopy(input.type, sender, input.content);
  const url = `${input.appUrl}${input.linkPath}`;
  const footnote =
    'You are receiving this because you enabled email notifications for this category in Settings → Notifications.';
  return {
    subject: copy.subject,
    html: layout({
      preheader: line,
      heading: copy.heading,
      intro: `Hi ${name}, ${line}.`,
      cta: { label: copy.cta, url },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      line,
      '',
      `${copy.cta}: ${url}`,
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function notificationEmail(input: {
  name?: string | null;
  senderName?: string | null;
  content: string;
  typeLabel?: string | null;
  appUrl: string;
  linkPath: string;
  type?: string | null;
}): RenderedEmail {
  if (input.type) {
    return activityNotificationEmail({
      name: input.name,
      type: input.type,
      senderName: input.senderName,
      content: input.content,
      appUrl: input.appUrl,
      linkPath: input.linkPath,
    });
  }
  const name = firstName(input.name);
  const sender = (input.senderName || 'Someone').trim() || 'Someone';
  const line = `${sender} ${input.content}`.trim();
  const subject = input.typeLabel ? `${input.typeLabel}: ${sender}` : `New activity from ${sender}`;
  const url = `${input.appUrl}${input.linkPath}`;
  return {
    subject,
    html: layout({
      preheader: line,
      heading: input.typeLabel || 'New activity on Kith',
      intro: `Hi ${name}, ${line}.`,
      cta: { label: 'Open Kith', url },
      footnote: 'You are receiving this because you enabled email notifications for this category in Settings → Notifications.',
    }),
    text: [
      `Hi ${name},`,
      '',
      line,
      '',
      `Open Kith: ${url}`,
      '',
      'You are receiving this because you enabled email notifications for this category in Settings → Notifications.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Engagement: digests, event & membership reminders
// ---------------------------------------------------------------------------

export interface DigestEmailItem {
  typeLabel: string;
  senderName?: string | null;
  content: string;
  url: string;
}

export function digestEmail(input: {
  name?: string | null;
  cadence: 'daily' | 'weekly';
  items: DigestEmailItem[];
  appUrl: string;
  unsubscribeUrl: string;
  settingsUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const count = input.items.length;
  const periodLabel = input.cadence === 'daily' ? 'daily' : 'weekly';
  const subject =
    count === 1
      ? `Your ${periodLabel} Kith digest — 1 update`
      : `Your ${periodLabel} Kith digest — ${count} updates`;

  const itemsHtml = input.items
    .map((item) => {
      const line = `${item.senderName ? `${item.senderName} ` : ''}${item.content}`.trim();
      return `<div style="margin:0 0 14px;padding:14px 16px;border:1px solid ${BRAND.border};border-radius:12px;background:${BRAND.soft};">
<p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${BRAND.accent};">${escapeHtml(item.typeLabel)}</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:${BRAND.text};">${escapeHtml(line)}</p>
<a href="${escapeHtml(item.url)}" style="font-size:13px;font-weight:700;color:${BRAND.accentDark};text-decoration:underline;">Open in Kith</a>
</div>`;
    })
    .join('');

  const lines = input.items.map((item) => {
    const line = `${item.senderName ? `${item.senderName} ` : ''}${item.content}`.trim();
    return `• ${item.typeLabel}: ${line}\n  ${item.url}`;
  });

  const unsubscribeFootnote = `You are receiving this ${periodLabel} digest because of your notification settings. <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${BRAND.muted};text-decoration:underline;">Unsubscribe from activity emails</a> · <a href="${escapeHtml(input.settingsUrl)}" style="color:${BRAND.muted};text-decoration:underline;">Manage notification settings</a>`;

  return {
    subject,
    html: layout({
      preheader: `${count} ${count === 1 ? 'update' : 'updates'} from Kith`,
      heading: `Your ${periodLabel} digest`,
      intro: `Hi ${name}, here is what happened on Kith while you were away.`,
      bodyHtml: itemsHtml || linesToHtml(['No new activity this period.']),
      cta: { label: 'Open Kith', url: `${input.appUrl}/feed?view=notifications` },
      footnoteHtml: unsubscribeFootnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      `Your ${periodLabel} Kith digest — ${count} ${count === 1 ? 'update' : 'updates'}:`,
      '',
      ...(lines.length ? lines : ['No new activity this period.']),
      '',
      `Open Kith: ${input.appUrl}/feed?view=notifications`,
      '',
      `Unsubscribe from activity emails: ${input.unsubscribeUrl}`,
      `Manage notification settings: ${input.settingsUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function eventReminderEmail(input: {
  name?: string | null;
  eventTitle: string;
  startsAt: string;
  leadLabel?: string | null;
  locationName?: string | null;
  isOnline?: boolean;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const when = formatDateTime(input.startsAt);
  const lead = input.leadLabel || 'soon';
  const subject = `Starting ${lead}: ${input.eventTitle}`;
  const where = input.locationName || (input.isOnline ? 'Online on Kith' : null);
  const rows = summaryTable([
    { label: 'Event', value: input.eventTitle, strong: true },
    ...(when ? [{ label: 'Starts', value: when }] : []),
    ...(where ? [{ label: 'Where', value: where }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.eventTitle} starts ${lead}.`,
      heading: `${input.eventTitle} starts ${lead}`,
      intro: `Hi ${name}, this is your reminder that your event is coming up.`,
      bodyHtml: rows,
      cta: { label: 'Open event', url: input.url },
      footnote: 'You can change or turn off event reminders in Settings → Events.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `${input.eventTitle} starts ${lead}.`,
      ...(when ? [`Starts: ${when}`] : []),
      ...(where ? [`Where: ${where}`] : []),
      '',
      `Open event: ${input.url}`,
      '',
      'Change event reminders in Settings → Events.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

export type MembershipReminderStage = '7d' | '3d' | '1d' | 'expired' | 'grace_end' | 'retry';

export function membershipReminderEmail(input: {
  name?: string | null;
  communityName: string;
  stage: MembershipReminderStage;
  amountCents: number;
  currency: string;
  periodEnd: string;
  accessUntil: string;
  nonRenewing: boolean;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const periodLabel = formatDateTime(input.periodEnd);
  const accessLabel = formatDateTime(input.accessUntil);

  let subject: string;
  let heading: string;
  let intro: string;
  let cta: string;
  if (input.stage === 'expired' || input.stage === 'retry') {
    subject =
      input.stage === 'retry'
        ? `Still unable to renew your ${input.communityName} membership`
        : `Payment failed for ${input.communityName}`;
    heading =
      input.stage === 'retry'
        ? 'Your membership renewal still needs attention'
        : 'We could not renew your membership';
    intro =
      input.stage === 'retry'
        ? `Hi ${name}, we still could not collect the ${amount} renewal for ${input.communityName}. Update your payment before ${accessLabel} to keep access.`
        : `Hi ${name}, your payment for ${input.communityName} did not go through. Renew before ${accessLabel} to keep access.`;
    cta = 'Update payment';
  } else if (input.stage === 'grace_end') {
    subject = `Your ${input.communityName} membership has ended`;
    heading = 'Your membership has ended';
    intro = `Hi ${name}, your membership to ${input.communityName} has ended. Renew to rejoin the community.`;
    cta = 'Rejoin community';
  } else {
    subject =
      input.nonRenewing
        ? `Your ${input.communityName} access ends soon`
        : `Your ${input.communityName} membership renews soon`;
    heading = input.nonRenewing ? 'Your access ends soon' : 'Your membership renews soon';
    intro = input.nonRenewing
      ? `Hi ${name}, your access to ${input.communityName} ends on ${periodLabel}. Renew your ${amount} membership to keep your channels.`
      : `Hi ${name}, your ${amount} monthly membership for ${input.communityName} renews on ${periodLabel}.`;
    cta = input.nonRenewing ? 'Renew membership' : 'Manage membership';
  }

  const rows = summaryTable([
    { label: 'Community', value: input.communityName },
    { label: 'Plan', value: `${amount} monthly membership` },
    { label: 'Price', value: amount },
    ...(input.stage === 'expired' || input.stage === 'retry'
      ? [{ label: 'Access until', value: accessLabel, strong: true }]
      : [{ label: input.nonRenewing ? 'Access ends' : 'Renews', value: periodLabel }]),
  ]);

  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro,
      bodyHtml: rows,
      cta: { label: cta, url: input.url },
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      `Community: ${input.communityName}`,
      `Price: ${amount}`,
      ...(input.stage === 'expired' || input.stage === 'retry'
        ? [`Access until: ${accessLabel}`]
        : [`${input.nonRenewing ? 'Access ends' : 'Renews'}: ${periodLabel}`]),
      '',
      `${cta}: ${input.url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export type CommunityAcceptedMode = 'accepted' | 'approved_pending_payment';

/**
 * Sent when an admin accepts a join request. Transactional: the applicant asked to join, so this
 * bypasses the activity matrix but still respects suppression. When a real-money joining fee is
 * due, the copy tells the applicant to finish payment before access opens.
 */
export function communityAcceptedEmail(input: {
  name?: string | null;
  communityName: string;
  mode: CommunityAcceptedMode;
  feeLabel?: string | null;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const community = input.communityName.trim() || 'the community';
  const subject = `You're approved to join ${community}`;
  const fee = input.feeLabel || null;

  if (input.mode === 'approved_pending_payment') {
    const intro = `Hi ${name}, your request to join ${community} was accepted.${fee ? ` Pay ${fee} to finish joining.` : ' Complete your joining fee to finish joining.'}`;
    const rows = summaryTable([
      { label: 'Community', value: community },
      ...(fee ? [{ label: 'Joining fee', value: fee, strong: true }] : []),
    ]);
    return {
      subject,
      html: layout({
        preheader: `Your request to join ${community} was accepted.`,
        heading: `You're approved to join ${community}`,
        intro,
        bodyHtml: rows,
        cta: { label: 'Complete payment', url: input.url },
        footnote: 'Your spot is saved. Access opens as soon as your payment is confirmed.',
      }),
      text: [
        `Hi ${name},`,
        '',
        intro,
        `Community: ${community}`,
        ...(fee ? [`Joining fee: ${fee}`] : []),
        '',
        `Complete payment: ${input.url}`,
        '',
        'Your spot is saved. Access opens as soon as your payment is confirmed.',
        '',
        textFooter(),
      ].join('\n'),
    };
  }

  const intro = `Hi ${name}, your request to join ${community} was accepted. You're officially a member — open the community to meet everyone and join the conversation.`;
  const rows = summaryTable([{ label: 'Community', value: community, strong: true }]);
  return {
    subject,
    html: layout({
      preheader: `You're in — welcome to ${community}.`,
      heading: `Welcome to ${community}`,
      intro,
      bodyHtml: rows,
      cta: { label: 'Open community', url: input.url },
      footnote: 'You can manage community notifications any time in Settings.',
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      `Community: ${community}`,
      '',
      `Open community: ${input.url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------
// Phase 3: verification, lifecycle, support, commerce and operations
// ---------------------------------------------------------------------------

export function emailVerificationEmail(input: {
  name?: string | null;
  code: string;
  verifyUrl: string;
  expiresInMinutes?: number;
}): RenderedEmail {
  const name = firstName(input.name);
  const minutes = input.expiresInMinutes ?? 1440;
  const subject = 'Verify your email for Kith';
  const codeHtml = `<div style="margin:18px 0;padding:16px 18px;border:1px solid ${BRAND.border};border-radius:12px;background:${BRAND.soft};text-align:center;">
<p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${BRAND.muted};">Verification code</p>
<p style="margin:0;font-size:30px;font-weight:800;letter-spacing:0.16em;color:${BRAND.accentDark};">${escapeHtml(input.code)}</p>
</div>`;
  const intro = `Hi ${name}, enter the code below or open the secure link to verify your Kith email address.`;
  const footnote = `This code and link expire in ${minutes} minutes. If you didn't create a Kith account, you can ignore this email.`;
  return {
    subject,
    html: layout({
      preheader: 'Confirm your Kith email address.',
      heading: 'Verify your email',
      intro,
      bodyHtml: codeHtml,
      cta: { label: 'Verify email', url: input.verifyUrl },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      `Verification code: ${input.code}`,
      `Verify email: ${input.verifyUrl}`,
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function dataExportReadyEmail(input: {
  name?: string | null;
  downloadUrl?: string | null;
  requestedAt?: string | null;
  expiresAt?: string | null;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const requested = formatDateTime(input.requestedAt);
  const expires = formatDateTime(input.expiresAt);
  const subject = 'Your Kith data export is ready';
  const rows = summaryTable([
    { label: 'Requested', value: requested || 'Recently' },
    ...(expires ? [{ label: 'Download expires', value: expires }] : []),
  ]);
  const url = input.downloadUrl || `${input.appUrl}/settings?tab=data`;
  const footnote = input.downloadUrl
    ? 'Keep this file somewhere safe — it contains your personal account data. The link is time-limited.'
    : 'Sign in to Kith and open Settings → Data to download your archive.';
  return {
    subject,
    html: layout({
      preheader: 'Your personal Kith archive is ready to download.',
      heading: 'Your data export is ready',
      intro: `Hi ${name}, the copy of your Kith account data you requested is ready.`,
      bodyHtml: rows,
      cta: { label: 'Download your export', url },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      'The copy of your Kith account data you requested is ready.',
      ...(requested ? [`Requested: ${requested}`] : []),
      ...(expires ? [`Download expires: ${expires}`] : []),
      '',
      `Download your export: ${url}`,
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function accountDeletionCompletedEmail(input: {
  name?: string | null;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const subject = 'Your Kith account has been deleted';
  const intro = `Hi ${name}, your Kith account and the personal data we hold about it have been deleted as requested.`;
  const footnote =
    'Some transaction and legal records may be retained where required by law or to resolve disputes. If you did not expect this, contact Kith support immediately.';
  return {
    subject,
    html: layout({
      preheader: 'Your account deletion is complete.',
      heading: 'Your account has been deleted',
      intro,
      bodyHtml: linesToHtml([
        'Your profile, posts and memberships are no longer available on Kith.',
        'You can create a new account at any time.',
      ]),
      cta: { label: 'Visit Kith', url: input.appUrl },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      'Your profile, posts and memberships are no longer available on Kith.',
      'You can create a new account at any time.',
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export type DisputeStatus = 'opened' | 'updated' | 'won' | 'lost';

export function disputeEmail(input: {
  name?: string | null;
  role: 'buyer' | 'seller';
  status: DisputeStatus;
  disputeId: string;
  orderId: string;
  amountCents: number;
  currency: string;
  reason?: string | null;
  evidenceDueBy?: string | null;
  linkPath?: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const amount = formatMoney(input.amountCents, input.currency);
  const due = formatDateTime(input.evidenceDueBy);
  const subject =
    input.role === 'buyer'
      ? input.status === 'opened'
        ? 'A payment dispute was opened'
        : input.status === 'won'
          ? 'Your payment dispute was resolved in your favour'
          : input.status === 'lost'
            ? 'Your payment dispute was resolved'
            : 'Your payment dispute was updated'
      : input.status === 'opened'
        ? 'A chargeback was opened on your sale'
        : input.status === 'won'
          ? 'The chargeback on your sale was won'
          : input.status === 'lost'
            ? 'The chargeback on your sale was lost'
            : 'The chargeback on your sale was updated';
  const heading =
    input.status === 'opened'
      ? 'A payment dispute was opened'
      : input.status === 'won'
        ? 'Dispute resolved in your favour'
        : input.status === 'lost'
          ? 'Dispute resolved against the payment'
          : 'Dispute updated';
  const intro =
    input.role === 'buyer'
      ? `Hi ${name}, your payment provider opened a dispute for your ${amount} order. We are reviewing it and will keep you updated.`
      : `Hi ${name}, a buyer disputed a ${amount} payment for your sale. The payment provider is reviewing the case.`;
  const rows = summaryTable([
    { label: 'Order', value: input.orderId },
    { label: 'Dispute', value: input.disputeId },
    { label: 'Amount', value: amount, strong: true },
    { label: 'Status', value: input.status },
    ...(input.reason ? [{ label: 'Reason', value: input.reason }] : []),
    ...(due ? [{ label: 'Evidence due', value: due }] : []),
  ]);
  const url = `${input.appUrl}${input.linkPath || (input.role === 'seller' ? '/studio/orders' : '/library')}`;
  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro,
      bodyHtml: rows,
      cta: { label: input.role === 'seller' ? 'View order' : 'View order', url },
      footnote:
        input.role === 'seller'
          ? 'Keep any delivery, message or fulfilment records that show the buyer received the purchase.'
          : 'Contact Kith support if you need help with this dispute.',
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      `Order: ${input.orderId}`,
      `Dispute: ${input.disputeId}`,
      `Amount: ${amount}`,
      `Status: ${input.status}`,
      ...(input.reason ? [`Reason: ${input.reason}`] : []),
      ...(due ? [`Evidence due: ${due}`] : []),
      '',
      `${input.role === 'seller' ? 'View order' : 'View order'}: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function eventUpdateEmail(input: {
  name?: string | null;
  eventTitle: string;
  kind: 'updated' | 'rescheduled' | 'cancelled';
  changes?: string[];
  startsAt?: string | null;
  locationName?: string | null;
  isOnline?: boolean;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const when = formatDateTime(input.startsAt);
  const where = input.locationName || (input.isOnline ? 'Online on Kith' : null);
  const verb =
    input.kind === 'cancelled' ? 'was cancelled' : input.kind === 'rescheduled' ? 'was rescheduled' : 'was updated';
  const subject = `${input.eventTitle} ${verb}`;
  const heading =
    input.kind === 'cancelled'
      ? 'Event cancelled'
      : input.kind === 'rescheduled'
        ? 'Event rescheduled'
        : 'Event updated';
  const intro =
    input.kind === 'cancelled'
      ? `Hi ${name}, ${input.eventTitle} has been cancelled by the host.`
      : `Hi ${name}, ${input.eventTitle} has been ${input.kind === 'rescheduled' ? 'rescheduled' : 'updated'}.`;
  const rows = summaryTable([
    { label: 'Event', value: input.eventTitle, strong: true },
    ...(when && input.kind !== 'cancelled' ? [{ label: 'Starts', value: when }] : []),
    ...(where && input.kind !== 'cancelled' ? [{ label: 'Where', value: where }] : []),
    ...(input.changes?.length ? [{ label: 'What changed', value: input.changes.join(', ') }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro,
      bodyHtml: rows,
      ...(input.kind !== 'cancelled' ? { cta: { label: 'View event', url: input.url } } : {}),
      footnote:
        input.kind === 'cancelled'
          ? 'If you paid for this event, the host or Kith support will follow up about a refund.'
          : 'You can manage event notifications in Settings → Events.',
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      ...(when && input.kind !== 'cancelled' ? [`Starts: ${when}`] : []),
      ...(where && input.kind !== 'cancelled' ? [`Where: ${where}`] : []),
      ...(input.changes?.length ? [`What changed: ${input.changes.join(', ')}`] : []),
      '',
      ...(input.kind !== 'cancelled' ? [`View event: ${input.url}`, ''] : []),
      textFooter(),
    ].join('\n'),
  };
}

export function supportAcknowledgementEmail(input: {
  name?: string | null;
  subject: string;
  message: string;
  referenceId: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const subjectLine = `We received your message — ${input.subject}`;
  const footnote = `Your reference is ${input.referenceId}. Reply to this email if you need to add anything.`;
  const rows = summaryTable([
    { label: 'Subject', value: input.subject },
    { label: 'Reference', value: input.referenceId },
  ]);
  return {
    subject: subjectLine,
    html: layout({
      preheader: 'Kith support has your message.',
      heading: 'We received your message',
      intro: `Hi ${name}, thanks for reaching out. Our support team has your message and will reply as soon as possible.`,
      bodyHtml: `${rows}${linesToHtml([input.message.slice(0, 600)])}`,
      cta: { label: 'Open Help Centre', url: `${input.appUrl}/help` },
      footnote,
    }),
    text: [
      `Hi ${name},`,
      '',
      'Thanks for reaching out. Our support team has your message and will reply as soon as possible.',
      '',
      `Subject: ${input.subject}`,
      `Reference: ${input.referenceId}`,
      '',
      input.message.slice(0, 600),
      '',
      footnote,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function supportForwardEmail(input: {
  name?: string | null;
  email: string;
  uid: string;
  subject: string;
  message: string;
  referenceId: string;
  appUrl: string;
}): RenderedEmail {
  const subjectLine = `[Support] ${input.subject}`;
  const rows = summaryTable([
    { label: 'From', value: `${input.name || 'Member'} <${input.email}>` },
    { label: 'Member ID', value: input.uid },
    { label: 'Reference', value: input.referenceId },
  ]);
  return {
    subject: subjectLine,
    html: layout({
      preheader: subjectLine,
      heading: 'New support request',
      bodyHtml: `${rows}${linesToHtml([input.message])}`,
      cta: { label: 'Open admin', url: `${input.appUrl}/admin` },
      footnote: 'Reply directly to this email to respond to the member.',
    }),
    text: [
      `New support request (${input.referenceId})`,
      `From: ${input.name || 'Member'} <${input.email}>`,
      `Member ID: ${input.uid}`,
      `Subject: ${input.subject}`,
      '',
      input.message,
      '',
      `Admin: ${input.appUrl}/admin`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export interface OpsAlertField {
  label: string;
  value: string;
}

export function opsAlertEmail(input: {
  kind: string;
  title: string;
  detail?: string | null;
  fields?: OpsAlertField[];
  occurredAt?: string | null;
  linkUrl?: string | null;
  appUrl: string;
}): RenderedEmail {
  const when = formatDateTime(input.occurredAt || new Date().toISOString());
  const subject = `[Kith Ops] ${input.title}`;
  const rows = summaryTable([
    { label: 'Alert', value: input.kind },
    ...(when ? [{ label: 'When', value: when }] : []),
    ...(input.fields ?? []).map((field) => ({ label: field.label, value: field.value })),
  ]);
  const detail = input.detail?.trim();
  const bodyHtml = `${rows}${detail ? linesToHtml([detail]) : ''}`;
  const url = input.linkUrl || `${input.appUrl}/admin`;
  return {
    subject,
    html: layout({
      preheader: input.title,
      heading: input.title,
      bodyHtml,
      cta: { label: 'Open admin', url },
    }),
    text: [
      `Kith Ops alert: ${input.title}`,
      `Type: ${input.kind}`,
      ...(when ? [`When: ${when}`] : []),
      ...(input.fields ?? []).map((field) => `${field.label}: ${field.value}`),
      ...(detail ? ['', detail] : []),
      '',
      `Open admin: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function opsDailySummaryEmail(input: {
  dateLabel: string;
  revenue: Array<{ currency: string; grossCents: number; orders: number; refundsCents?: number }>;
  payouts: Array<{ currency: string; paidCents: number; failedCents: number; count: number; failedCount: number }>;
  appUrl: string;
}): RenderedEmail {
  const subject = `Kith daily summary — ${input.dateLabel}`;
  const revenueLines =
    input.revenue.length > 0
      ? input.revenue.map((row) => {
          const refunds = row.refundsCents ? ` · refunds ${formatMoney(row.refundsCents, row.currency)}` : '';
          return `${row.currency}: ${formatMoney(row.grossCents, row.currency)} from ${row.orders} paid ${row.orders === 1 ? 'order' : 'orders'}${refunds}`;
        })
      : ['No paid orders recorded for this day.'];
  const payoutLines =
    input.payouts.length > 0
      ? input.payouts.map((row) => {
          return `${row.currency}: ${formatMoney(row.paidCents, row.currency)} paid (${row.count} ${row.count === 1 ? 'payout' : 'payouts'})${row.failedCount ? ` · ${row.failedCount} failed (${formatMoney(row.failedCents, row.currency)})` : ''}`;
        })
      : ['No payout activity recorded for this day.'];
  const bodyHtml = `${linesToHtml(['Revenue', ...revenueLines])}${linesToHtml(['Payouts', ...payoutLines])}`;
  const url = `${input.appUrl}/admin`;
  return {
    subject,
    html: layout({
      preheader: subject,
      heading: `Daily summary — ${input.dateLabel}`,
      bodyHtml,
      cta: { label: 'Open admin', url },
    }),
    text: [
      `Kith daily summary — ${input.dateLabel}`,
      '',
      'Revenue',
      ...revenueLines,
      '',
      'Payouts',
      ...payoutLines,
      '',
      `Open admin: ${url}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function priceDropEmail(input: {
  name?: string | null;
  productTitle: string;
  oldPriceCents: number;
  newPriceCents: number;
  currency: string;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const oldPrice = formatMoney(input.oldPriceCents, input.currency);
  const newPrice = formatMoney(input.newPriceCents, input.currency);
  const subject = `Price drop: ${input.productTitle} is now ${newPrice}`;
  const rows = summaryTable([
    { label: 'Product', value: input.productTitle, strong: true },
    { label: 'Was', value: oldPrice },
    { label: 'Now', value: newPrice, strong: true },
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.productTitle} just dropped from ${oldPrice} to ${newPrice}.`,
      heading: 'A product you bought just dropped in price',
      intro: `Hi ${name}, ${input.productTitle} is now available for less.`,
      bodyHtml: rows,
      cta: { label: 'View product', url: input.url },
      footnote: 'You are receiving this because you bought this product and have marketplace emails enabled.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `${input.productTitle} just dropped from ${oldPrice} to ${newPrice}.`,
      '',
      `View product: ${input.url}`,
      '',
      'You are receiving this because you bought this product and have marketplace emails enabled.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function backInStockEmail(input: {
  name?: string | null;
  productTitle: string;
  priceCents?: number | null;
  currency?: string | null;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const price =
    typeof input.priceCents === 'number' && input.currency
      ? formatMoney(input.priceCents, input.currency)
      : null;
  const subject = `Back in stock: ${input.productTitle}`;
  const rows = summaryTable([
    { label: 'Product', value: input.productTitle, strong: true },
    ...(price ? [{ label: 'Price', value: price }] : []),
  ]);
  return {
    subject,
    html: layout({
      preheader: `${input.productTitle} is available again on Kith.`,
      heading: 'A product you follow is back',
      intro: `Hi ${name}, ${input.productTitle} is available to buy again.`,
      bodyHtml: rows,
      cta: { label: 'View product', url: input.url },
      footnote: 'You are receiving this because you bought this product before and have marketplace emails enabled.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `${input.productTitle} is available to buy again.`,
      ...(price ? [`Price: ${price}`] : []),
      '',
      `View product: ${input.url}`,
      '',
      'You are receiving this because you bought this product before and have marketplace emails enabled.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function reviewRequestEmail(input: {
  name?: string | null;
  productTitle: string;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const subject = `How was ${input.productTitle}?`;
  const intro = `Hi ${name}, you picked up ${input.productTitle} recently. Would you share a quick review to help other buyers?`;
  return {
    subject,
    html: layout({
      preheader: `Leave a review for ${input.productTitle}.`,
      heading: 'How did it go?',
      intro,
      cta: { label: 'Leave a review', url: input.url },
      footnote: 'You can turn off review requests in Settings → Notifications → Marketplace.',
    }),
    text: [
      `Hi ${name},`,
      '',
      intro,
      '',
      `Leave a review: ${input.url}`,
      '',
      'You can turn off review requests in Settings → Notifications → Marketplace.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

export function newArticleEmail(input: {
  name?: string | null;
  authorName: string;
  articleTitle: string;
  excerpt?: string | null;
  url: string;
  appUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const subject = `${input.authorName} published a new story`;
  const rows = summaryTable([
    { label: 'Author', value: input.authorName },
    { label: 'Story', value: input.articleTitle, strong: true },
  ]);
  const excerpt = input.excerpt?.trim();
  return {
    subject,
    html: layout({
      preheader: `${input.authorName} published ${input.articleTitle} on Kith.`,
      heading: 'New from a creator you follow',
      intro: `Hi ${name}, ${input.authorName} just published a new story on Kith.`,
      bodyHtml: `${rows}${excerpt ? linesToHtml([excerpt]) : ''}`,
      cta: { label: 'Read the story', url: input.url },
      footnote: 'You can change social email notifications in Settings → Notifications.',
    }),
    text: [
      `Hi ${name},`,
      '',
      `${input.authorName} just published a new story on Kith: ${input.articleTitle}`,
      ...(excerpt ? ['', excerpt] : []),
      '',
      `Read the story: ${input.url}`,
      '',
      'You can change social email notifications in Settings → Notifications.',
      '',
      textFooter(),
    ].join('\n'),
  };
}

export type LifecycleCampaign = 'onboarding' | 'product_update' | 'newsletter' | 're_engagement';

export function lifecycleEmail(input: {
  name?: string | null;
  campaign: LifecycleCampaign;
  subject?: string | null;
  heading?: string | null;
  body?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  tipNumber?: number | null;
  appUrl: string;
  unsubscribeUrl: string;
  settingsUrl: string;
}): RenderedEmail {
  const name = firstName(input.name);
  const defaults: Record<LifecycleCampaign, { subject: string; heading: string; body: string; cta: string; url: string }> = {
    onboarding: {
      subject:
        input.tipNumber === 2
          ? 'Your next step on Kith'
          : input.tipNumber === 3
            ? 'Make Kith yours'
            : 'A quick tip for getting started on Kith',
      heading:
        input.tipNumber === 2
          ? 'Find your people on Kith'
          : input.tipNumber === 3
            ? 'Make Kith yours'
            : 'Welcome — here is a good first step',
      body:
        input.tipNumber === 2
          ? 'Follow a few creators and join a community around something you care about. New posts and updates from people you follow will appear in your feed.'
          : input.tipNumber === 3
            ? 'Adjust your notifications, quiet hours and privacy controls so Kith fits the way you use it. Everything lives in Settings.'
            : 'Finish your profile and share a first post. A complete profile helps people recognise you when you comment, follow or host an event.',
      cta: input.tipNumber === 2 ? 'Explore communities' : input.tipNumber === 3 ? 'Open settings' : 'Finish your profile',
      url:
        input.tipNumber === 2
          ? `${input.appUrl}/communities`
          : input.tipNumber === 3
            ? `${input.appUrl}/settings`
            : `${input.appUrl}/settings?tab=account`,
    },
    product_update: {
      subject: 'What is new on Kith',
      heading: 'A fresh update from Kith',
      body: 'We have been improving Kith to make creating, joining communities and hosting events work better for you.',
      cta: 'See what is new',
      url: `${input.appUrl}/feed`,
    },
    newsletter: {
      subject: 'The Kith newsletter',
      heading: 'Stories and news from Kith',
      body: 'A round-up of thoughtful work, upcoming events and community moments from across Kith.',
      cta: 'Open Kith',
      url: `${input.appUrl}/articles`,
    },
    re_engagement: {
      subject: 'We saved your seat on Kith',
      heading: 'Come back and see what you missed',
      body: 'Your communities and the creators you follow have been busy. Here is a quick way back into the conversation.',
      cta: 'Return to Kith',
      url: `${input.appUrl}/feed`,
    },
  };
  const fallback = defaults[input.campaign];
  const subject = input.subject?.trim() || fallback.subject;
  const heading = input.heading?.trim() || fallback.heading;
  const body = input.body?.trim() || fallback.body;
  const ctaLabel = input.ctaLabel?.trim() || fallback.cta;
  const ctaUrl = input.ctaUrl?.trim() || fallback.url;
  const bodyLines = body.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const footnoteHtml = `You are receiving this email because you opted in to product news and tips from Kith. <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${BRAND.muted};text-decoration:underline;">Unsubscribe</a> · <a href="${escapeHtml(input.settingsUrl)}" style="color:${BRAND.muted};text-decoration:underline;">Manage email settings</a>`;
  return {
    subject,
    html: layout({
      preheader: subject,
      heading,
      intro: `Hi ${name},`,
      bodyHtml: linesToHtml(bodyLines),
      cta: { label: ctaLabel, url: ctaUrl },
      footnoteHtml,
    }),
    text: [
      `Hi ${name},`,
      '',
      ...bodyLines.flatMap((line) => [line, '']),
      `${ctaLabel}: ${ctaUrl}`,
      '',
      `Unsubscribe: ${input.unsubscribeUrl}`,
      `Manage email settings: ${input.settingsUrl}`,
      '',
      textFooter(),
    ].join('\n'),
  };
}
