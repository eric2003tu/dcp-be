import { consolidatedId, consolidateHarvests, consolidatePlans, consolidateSales, seasonOfDay, taxesOf } from './consolidation.js';
import { planStatus } from './plan-state.js';

const plan = (id: string, member: string, product: string, target: number) => ({
  id,
  member,
  product,
  valueChain: 'Ikawa',
  area: 0.5,
  target,
  cost: 1000,
  income: target * 400,
});

describe('consolidated seasons', () => {
  it('numbers a season and its members by name', () => {
    expect(consolidatedId('plan', 'Season A 2027')).toBe('CP-SEASON-A-2027');
    const record = consolidatePlans('Season A 2027', [plan('PP-2', 'Uwase', 'Coffee', 100), plan('PP-1', 'Habimana', 'Coffee', 50), plan('PP-3', 'Uwase', 'Maize', 10)]);
    expect(record).toMatchObject({ id: 'CP-SEASON-A-2027', plans: 3, members: 2, area: 1.5, target: 160, cost: 3000 });
    expect(record.entries.map((entry) => [entry.subId, entry.member, entry.target])).toEqual([
      ['CP-SEASON-A-2027-01', 'Habimana', 50],
      ['CP-SEASON-A-2027-02', 'Uwase', 110],
    ]);
    expect(record.lines.map((line) => [line.product, line.plans, line.members])).toEqual([
      ['Coffee', 2, 2],
      ['Maize', 1, 1],
    ]);
  });

  it('adds harvests up per grade without the damage', () => {
    const batch = { planId: 'PP-1', member: 'Uwase', product: 'Coffee', valueChain: 'Ikawa', food: 5, seeds: 0 };
    const record = consolidateHarvests(
      'B',
      [
        { ...batch, id: 'HV-1', grade: 'Grade A', quantity: 100, loss: 10, available: 85 },
        { ...batch, id: 'HV-2', grade: '', quantity: 50.5, loss: 0, available: 45.5 },
      ],
      3,
    );
    expect(record).toMatchObject({ plans: 1, members: 1, inProgress: 3, quantity: 150.5, damaged: 10, food: 10, sales: 130.5 });
    expect(record.grades).toEqual([
      { grade: 'Grade A', quantity: 90 },
      { grade: 'Not graded', quantity: 50.5 },
    ]);
  });

  it('adds up the taxes fixed on each sale', () => {
    const sale = { member: 'Uwase', product: 'Coffee', valueChain: 'Ikawa', quantity: 10 };
    const record = consolidateSales('B', [{ ...sale, id: 'SL-1', amount: 1000, paid: 400, tax: 30 }, { ...sale, id: 'SL-2', amount: 500, paid: 500, tax: 15 }], 1);
    expect(record).toMatchObject({ sales: 2, waiting: 1, amount: 1500, paid: 900, unpaid: 600, tax: 45 });
  });
});

describe('taxes and seasons', () => {
  it('works taxes out from the quantity sold, in whole francs', () => {
    expect(
      taxesOf({ quantity: 33, amount: 12_345 }, [
        { name: 'Levy', basis: 'Per unit sold', rate: 2.5 },
        { name: 'VAT', basis: 'Percent of price', rate: 3 },
      ]),
    ).toEqual([
      { name: 'Levy', amount: 83 },
      { name: 'VAT', amount: 370 },
    ]);
  });

  it('puts a day in the latest season that covers it', () => {
    const seasons = [
      { name: 'All year', from: '2026-01-01', to: '2026-12-31' },
      { name: 'A', from: '2026-09-01', to: '2027-01-31' },
    ];
    expect(seasonOfDay(seasons, '2026-10-01')).toBe('A');
    expect(seasonOfDay(seasons, '2026-03-01')).toBe('All year');
    expect(seasonOfDay(seasons, '2028-03-01')).toBe('No season');
  });
});

describe('planStatus', () => {
  const end = new Date('2026-11-15T00:00:00.000Z');
  it('keeps a plan open through its last month, then closes it', () => {
    expect(planStatus({ status: 'Open', end }, '2026-11-30')).toBe('Open');
    expect(planStatus({ status: 'Open', end }, '2026-12-01')).toBe('Closed');
    expect(planStatus({ status: 'Cancelled', end }, '2026-12-01')).toBe('Cancelled');
    expect(planStatus({ status: 'Closed', end }, '2026-01-01')).toBe('Closed');
  });
});
