import { round2 } from '../common/money.js';

/**
 * Dividends (member features plan, M5): each year, a share of the
 * cooperative's validated net profit (the pool, 30% by default) is divided
 * among the members by the shares they held at the end of the year.
 */

/** Part of the year's net profit shared out as dividends. */
export const DIVIDEND_POOL_RATE = 0.3;

export type Statement = { period: string; from: string; to: string; profit: number };

export type DividendStatus = 'Declared' | 'Provisional' | 'No profit';

const span = (item: Statement) => Date.parse(item.to) - Date.parse(item.from);
const nextDay = (value: string) => new Date(Date.parse(`${value}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * The net profit of a year from the validated statements that end in it.
 * Statements may overlap (a quarter and the whole year): the longest are
 * taken first and an overlapping one is left out, so nothing counts twice.
 * `complete` says whether they cover the whole year without a gap.
 */
export function annualProfit(statements: Statement[], year: number) {
  const candidates = statements
    .filter((item) => item.to.startsWith(`${year}-`))
    .sort((a, b) => span(b) - span(a) || b.to.localeCompare(a.to));
  const picked: Statement[] = [];
  for (const item of candidates) {
    if (picked.every((other) => item.to < other.from || item.from > other.to)) picked.push(item);
  }
  if (!picked.length) return null;
  picked.sort((a, b) => a.from.localeCompare(b.from));
  let covered = picked[0]!.from <= `${year}-01-01`;
  for (let index = 1; covered && index < picked.length; index++) {
    covered = picked[index]!.from <= nextDay(picked[index - 1]!.to);
  }
  covered &&= picked.at(-1)!.to >= `${year}-12-31`;
  return {
    profit: round2(picked.reduce((sum, item) => sum + item.profit, 0)),
    periods: picked.map((item) => item.period),
    complete: covered,
  };
}

export type ShareHolding = {
  name: string;
  /** Shares held now. */
  shares: number;
  /** YYYY-MM-DD the member joined. */
  joined: string;
  /** Shares added by payments verified on each day (YYYY-MM-DD → shares). */
  verified: { on: string; shares: number }[];
};

/** Shares a member held at the end of a day: today's shares less those verified after it. */
export function sharesAt(holding: ShareHolding, day: string) {
  if (holding.joined > day) return 0;
  const later = holding.verified.filter((entry) => entry.on > day).reduce((sum, entry) => sum + entry.shares, 0);
  return Math.max(0, holding.shares - later);
}

/**
 * Shares paid in full: the verified payments cover the purchases in date
 * order, each at the share value of its offer or commitment.
 */
export function fullyPaidShares(purchases: { date: string; shares: number; value: number }[], paid: number) {
  let left = paid + 0.005;
  let count = 0;
  for (const purchase of [...purchases].sort((a, b) => a.date.localeCompare(b.date))) {
    const covered = purchase.value > 0 ? Math.min(purchase.shares, Math.floor(left / purchase.value)) : purchase.shares;
    count += covered;
    left -= covered * purchase.value;
    if (covered < purchase.shares) break;
  }
  return count;
}

/**
 * Divides an amount in whole francs in proportion to shares. The francs left
 * by rounding go to the largest remainders, so the parts always add up to it.
 */
export function splitByShares<T extends { shares: number }>(total: number, rows: T[]): (T & { amount: number })[] {
  const pool = Math.floor(total);
  const all = rows.reduce((sum, row) => sum + row.shares, 0);
  if (!all) return [];
  const parts = rows.map((row, index) => {
    const exact = (pool * row.shares) / all;
    return { row, index, amount: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let left = pool - parts.reduce((sum, part) => sum + part.amount, 0);
  for (const part of [...parts].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (left <= 0) break;
    part.amount += 1;
    left -= 1;
  }
  return parts.map(({ row, amount }) => ({ ...row, amount }));
}

/** One row per year with a validated profit, newest first. */
export function dividends(input: {
  statements: Statement[];
  holdings: ShareHolding[];
  member: string;
  today: string;
  poolRate?: number;
}) {
  const rate = input.poolRate ?? DIVIDEND_POOL_RATE;
  const years = [...new Set(input.statements.map((item) => Number(item.to.slice(0, 4))))].sort((a, b) => b - a);
  const thisYear = Number(input.today.slice(0, 4));
  return years.flatMap((year) => {
    const annual = annualProfit(input.statements, year);
    if (!annual) return [];
    const end = `${year}-12-31`;
    const mine = input.holdings.find((holding) => holding.name === input.member);
    const myShares = mine ? sharesAt(mine, end) : 0;
    const totalShares = input.holdings.reduce((sum, holding) => sum + sharesAt(holding, end), 0);
    const pool = annual.profit > 0 ? round2(annual.profit * rate) : 0;
    const status: DividendStatus =
      annual.profit <= 0 ? 'No profit' : year < thisYear && annual.complete ? 'Declared' : 'Provisional';
    return [
      {
        year,
        profit: annual.profit,
        poolRate: rate,
        pool,
        myShares,
        totalShares,
        myDividend: pool > 0 && totalShares > 0 ? round2((pool * myShares) / totalShares) : 0,
        status,
        periods: annual.periods,
      },
    ];
  });
}
