import { describe, expect, it } from 'vitest';
import { buildStudioCustomers, customersToCsv, type StudioOrder } from '../src/lib/studio';

function order(overrides: Partial<StudioOrder>): StudioOrder {
  return {
    id: 'order-1',
    buyerId: 'buyer-1',
    buyer: { id: 'buyer-1', username: 'ada', displayName: 'Ada', photoUrl: null },
    status: 'paid',
    currency: 'NGN',
    totalCents: 500_000,
    provider: 'paystack',
    paidAt: '2026-11-20T10:00:00.000Z',
    createdAt: '2026-11-20T10:00:00.000Z',
    items: [
      {
        id: 'item-1',
        productId: 'product-1',
        title: 'Naira guide',
        coverUrl: null,
        productType: 'digital',
        unitPriceCents: 500_000,
        platformFeeCents: 50_000,
        creatorAmountCents: 450_000,
        refundedCents: 0,
        refundedCreatorCents: 0,
        currency: 'NGN',
      },
    ],
    creatorGrossCents: 500_000,
    creatorNetCents: 450_000,
    refundedCents: 0,
    ownedEntireOrder: true,
    ...overrides,
  };
}

describe('studio customers', () => {
  it('never adds naira and dollars into one spend figure', () => {
    const customers = buildStudioCustomers([
      order({ id: 'ngn', currency: 'NGN' }),
      order({
        id: 'usd',
        currency: 'USD',
        totalCents: 2_000,
        items: [
          {
            id: 'item-usd',
            productId: 'product-2',
            title: 'Dollar guide',
            coverUrl: null,
            productType: 'digital',
            unitPriceCents: 2_000,
            platformFeeCents: 200,
            creatorAmountCents: 1_800,
            refundedCents: 0,
            refundedCreatorCents: 0,
            currency: 'USD',
          },
        ],
      }),
    ]);

    expect(customers).toHaveLength(2);
    expect(customers.map(customer => customer.currency).sort()).toEqual(['NGN', 'USD']);
    expect(customers.find(customer => customer.currency === 'NGN')?.spendCents).toBe(500_000);
    expect(customers.find(customer => customer.currency === 'USD')?.spendCents).toBe(2_000);
  });

  it('counts what the buyer paid after item refunds', () => {
    const [customer] = buildStudioCustomers([
      order({
        items: [
          {
            id: 'item-1',
            productId: 'product-1',
            title: 'Naira guide',
            coverUrl: null,
            productType: 'digital',
            unitPriceCents: 500_000,
            platformFeeCents: 50_000,
            creatorAmountCents: 450_000,
            refundedCents: 125_000,
            refundedCreatorCents: 112_500,
            currency: 'NGN',
          },
        ],
      }),
    ]);

    expect(customer.spendCents).toBe(375_000);
  });

  it('ignores unpaid orders and orders with no items', () => {
    const customers = buildStudioCustomers([
      order({ id: 'pending', status: 'pending' }),
      order({ id: 'empty', items: [] }),
      order({ id: 'paid' }),
    ]);

    expect(customers).toHaveLength(1);
    expect(customers[0].orderCount).toBe(1);
  });

  it('merges repeat purchases in the same currency', () => {
    const [customer] = buildStudioCustomers([
      order({ id: 'first', paidAt: '2026-11-01T10:00:00.000Z' }),
      order({ id: 'second', paidAt: '2026-11-20T10:00:00.000Z' }),
    ]);

    expect(customer.orderCount).toBe(2);
    expect(customer.itemCount).toBe(2);
    expect(customer.spendCents).toBe(1_000_000);
    expect(customer.lastOrderAt).toBe('2026-11-20T10:00:00.000Z');
  });

  it('exports spend in major units and blocks spreadsheet formulas', () => {
    const customers = buildStudioCustomers([
      order({
        buyer: { id: 'buyer-1', username: 'cmd', displayName: '=SUM(A1)', photoUrl: null },
      }),
    ]);
    const csv = customersToCsv(customers);

    expect(csv.split('\r\n')[0]).toBe('"Name","Handle","Orders","Items","Spent","Currency","Last order"');
    expect(csv).toContain('"5000.00"');
    expect(csv).toContain(`"'=SUM(A1)"`);
    expect(csv).toContain(`"cmd"`);
  });
});
