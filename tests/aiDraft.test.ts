import { describe, expect, it } from 'vitest';
import {
  AI_DRAFT_MONTHLY_TRIALS,
  aiDraftPeriod,
  aiDraftResetsAt,
  aiDraftUsedInPeriod,
  formatAiDraftReset,
  freeAiDraftUsage,
  normalizeAiDraftUsage,
  premiumAiDraftUsage,
} from '../src/lib/aiDraft';

const JAN_15 = Date.UTC(2027, 0, 15, 12, 0, 0);
const JAN_31_LATE = Date.UTC(2027, 0, 31, 23, 59, 59);
const FEB_1 = Date.UTC(2027, 1, 1, 0, 0, 0);

describe('AI draft trials', () => {
  it('keys usage by UTC calendar month', () => {
    expect(aiDraftPeriod(JAN_15)).toBe('2027-01');
    expect(aiDraftPeriod(FEB_1)).toBe('2027-02');
    expect(aiDraftPeriod(Date.UTC(2027, 11, 31, 23, 59, 59))).toBe('2027-12');
  });

  it('resets at the first moment of the next UTC month', () => {
    expect(aiDraftResetsAt(JAN_15)).toBe('2027-02-01T00:00:00.000Z');
    expect(aiDraftResetsAt(JAN_31_LATE)).toBe('2027-02-01T00:00:00.000Z');
    expect(aiDraftResetsAt(Date.UTC(2027, 11, 5))).toBe('2028-01-01T00:00:00.000Z');
  });

  it('counts stored usage only inside the current month', () => {
    expect(aiDraftUsedInPeriod({ period: '2027-01', used: 3 }, JAN_15)).toBe(3);
    expect(aiDraftUsedInPeriod({ period: '2026-12', used: 7 }, JAN_15)).toBe(0);
    expect(aiDraftUsedInPeriod(null, JAN_15)).toBe(0);
    expect(aiDraftUsedInPeriod({ period: '2027-01', used: 'oops' }, JAN_15)).toBe(0);
    expect(aiDraftUsedInPeriod({ period: '2027-01', used: 99 }, JAN_15)).toBe(AI_DRAFT_MONTHLY_TRIALS);
  });

  it('starts a fresh allowance when the month rolls over', () => {
    expect(normalizeAiDraftUsage({ period: '2027-01', used: 6 }, JAN_31_LATE)).toMatchObject({
      used: 6,
      remaining: 1,
      limit: 7,
      period: '2027-01',
    });
    expect(normalizeAiDraftUsage({ period: '2027-01', used: 6 }, FEB_1)).toMatchObject({
      used: 0,
      remaining: 7,
      period: '2027-02',
    });
  });

  it('treats a missing or malformed document as unused', () => {
    expect(normalizeAiDraftUsage(undefined, JAN_15)).toMatchObject({ used: 0, remaining: 7, unlimited: false });
    expect(normalizeAiDraftUsage({ builtAt: 'nope' }, JAN_15)).toMatchObject({ used: 0, remaining: 7 });
  });

  it('reports zero remaining once all trials are spent', () => {
    const spent = freeAiDraftUsage(7, JAN_15);
    expect(spent).toMatchObject({ used: 7, remaining: 0, limit: 7, unlimited: false });
    expect(spent.resetsAt).toBe('2027-02-01T00:00:00.000Z');
  });

  it('clamps out-of-range usage values', () => {
    expect(freeAiDraftUsage(-4, JAN_15)).toMatchObject({ used: 0, remaining: 7 });
    expect(freeAiDraftUsage(20, JAN_15)).toMatchObject({ used: 7, remaining: 0 });
    expect(freeAiDraftUsage(Number.NaN, JAN_15)).toMatchObject({ used: 0, remaining: 7 });
  });

  it('marks Premium as unlimited with no reset date', () => {
    expect(premiumAiDraftUsage(JAN_15)).toEqual({
      unlimited: true,
      limit: null,
      used: 0,
      remaining: null,
      period: '2027-01',
      resetsAt: null,
    });
  });

  it('formats the reset label deterministically', () => {
    expect(formatAiDraftReset('2027-02-01T00:00:00.000Z')).toBe('1 Feb');
    expect(formatAiDraftReset('2028-01-01T00:00:00.000Z')).toBe('1 Jan');
    expect(formatAiDraftReset('not a date')).toBe('');
  });
});
