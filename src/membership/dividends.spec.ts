import { annualProfit, dividends, sharesAt } from './dividends.js';

describe('dividends', () => {
  const q = (period: string, from: string, to: string, profit: number) => ({ period, from, to, profit });

  it('adds non-overlapping statements and never counts a period twice', () => {
    const statements = [
      q('2025', '2025-01-01', '2025-12-31', 8_000_000),
      q('2025 Q4', '2025-10-01', '2025-12-31', 3_000_000),
    ];
    expect(annualProfit(statements, 2025)).toEqual({ profit: 8_000_000, periods: ['2025'], complete: true });
    const quarters = [
      q('Q1', '2026-01-01', '2026-03-31', 1_000_000),
      q('Q2', '2026-04-01', '2026-06-30', -200_000),
      q('Q3', '2026-07-01', '2026-09-30', 1_500_000),
    ];
    expect(annualProfit(quarters, 2026)).toEqual({ profit: 2_300_000, periods: ['Q1', 'Q2', 'Q3'], complete: false });
    expect(annualProfit(quarters, 2024)).toBeNull();
  });

  it('counts the shares held at the end of the year', () => {
    const holding = { name: 'Jeanne', shares: 10, joined: '2024-05-01', verified: [{ on: '2026-02-01', shares: 4 }] };
    expect(sharesAt(holding, '2025-12-31')).toBe(6);
    expect(sharesAt(holding, '2026-12-31')).toBe(10);
    expect(sharesAt(holding, '2023-12-31')).toBe(0);
  });

  it('shares 30% of the profit by shares, newest year first', () => {
    const rows = dividends({
      statements: [q('2025', '2025-01-01', '2025-12-31', 1_000_000), q('2026 H1', '2026-01-01', '2026-06-30', 500_000)],
      holdings: [
        { name: 'Jeanne', shares: 5, joined: '2024-01-01', verified: [] },
        { name: 'Eric', shares: 15, joined: '2024-01-01', verified: [] },
      ],
      member: 'Jeanne',
      today: '2026-12-14',
    });
    expect(rows).toEqual([
      { year: 2026, profit: 500_000, poolRate: 0.3, pool: 150_000, myShares: 5, totalShares: 20, myDividend: 37_500, status: 'Provisional', periods: ['2026 H1'] },
      { year: 2025, profit: 1_000_000, poolRate: 0.3, pool: 300_000, myShares: 5, totalShares: 20, myDividend: 75_000, status: 'Declared', periods: ['2025'] },
    ]);
  });

  it('shares nothing in a year with a loss', () => {
    const [row] = dividends({
      statements: [q('2025', '2025-01-01', '2025-12-31', -50_000)],
      holdings: [{ name: 'Jeanne', shares: 5, joined: '2024-01-01', verified: [] }],
      member: 'Jeanne',
      today: '2026-12-14',
    });
    expect(row).toMatchObject({ pool: 0, myDividend: 0, status: 'No profit' });
  });
});
