import { round2 } from '../common/money.js';

/**
 * A season's plans, harvests or sales of one cooperative added up (owner's
 * plan, harvest and sales work flows, 2026-12-14 and 2026-12-17): totals, a
 * line per product and an entry per member with a sub-number. Pure: the
 * service reads the records and keeps the result.
 */

export const CONSOLIDATION_KINDS = ['plan', 'harvest', 'sale'] as const;
export type ConsolidationKind = (typeof CONSOLIDATION_KINDS)[number];

const PREFIX: Record<ConsolidationKind, string> = { plan: 'CP', harvest: 'CH', sale: 'CS' };

/** "Season A 2027" → "SEASON-A-2027". */
const codeOf = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .toUpperCase() || 'NONE';

/** The single number of a season's consolidated record: "CP-SEASON-A-2027". */
export const consolidatedId = (kind: ConsolidationKind, season: string) => `${PREFIX[kind]}-${codeOf(season)}`;

/** A member's number under it: "CP-SEASON-A-2027-03". */
const subId = (id: string, index: number) => `${id}-${String(index + 1).padStart(2, '0')}`;

const byName = (a: string, b: string) => a.localeCompare(b);

/** The records of each value of `key`, in alphabetical order. */
function groups<T>(list: readonly T[], key: (item: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of list) {
    const name = key(item);
    const group = map.get(name);
    if (group) group.push(item);
    else map.set(name, [item]);
  }
  return [...map.entries()].sort(([a], [b]) => byName(a, b));
}

const sumOf = <T>(list: readonly T[], pick: (item: T) => number) => round2(list.reduce((sum, item) => sum + pick(item), 0));
const distinct = <T>(list: readonly T[], pick: (item: T) => string) => new Set(list.map(pick)).size;

// ── Plans ──────────────────────────────────────────────────────────────

export type PlanRecord = {
  id: string;
  member: string;
  product: string;
  valueChain: string;
  area: number;
  target: number;
  /** Inputs and activities, RWF. */
  cost: number;
  /** Target × expected price, RWF. */
  income: number;
};

const planTotals = (list: readonly PlanRecord[]) => ({
  area: sumOf(list, (plan) => plan.area),
  target: sumOf(list, (plan) => plan.target),
  cost: sumOf(list, (plan) => plan.cost),
  income: sumOf(list, (plan) => plan.income),
});

export function consolidatePlans(season: string, plans: readonly PlanRecord[]) {
  const id = consolidatedId('plan', season);
  return {
    id,
    season,
    plans: plans.length,
    members: distinct(plans, (plan) => plan.member),
    ...planTotals(plans),
    lines: groups(plans, (plan) => plan.product).map(([product, list]) => ({
      product,
      valueChain: list[0]!.valueChain,
      plans: list.length,
      members: distinct(list, (plan) => plan.member),
      ...planTotals(list),
    })),
    entries: groups(plans, (plan) => plan.member).map(([member, list], index) => ({
      subId: subId(id, index),
      member,
      records: list.map(({ id, product, valueChain, area, target }) => ({ id, product, valueChain, area, target })),
      ...planTotals(list),
    })),
  };
}
export type SeasonPlan = ReturnType<typeof consolidatePlans>;

// ── Harvests ───────────────────────────────────────────────────────────

export type HarvestRecord = {
  id: string;
  planId: string;
  member: string;
  product: string;
  valueChain: string;
  grade: string;
  quantity: number;
  loss: number;
  food: number;
  seeds: number;
  /** Left for sales, kg. */
  available: number;
};

const harvestTotals = (list: readonly HarvestRecord[]) => ({
  quantity: sumOf(list, (harvest) => harvest.quantity),
  damaged: sumOf(list, (harvest) => harvest.loss),
  food: sumOf(list, (harvest) => harvest.food),
  seeds: sumOf(list, (harvest) => harvest.seeds),
  sales: sumOf(list, (harvest) => harvest.available),
});

/** Only batches of plans whose harvest is complete; `inProgress` counts the ones left out. */
export function consolidateHarvests(season: string, harvests: readonly HarvestRecord[], inProgress: number) {
  const id = consolidatedId('harvest', season);
  return {
    id,
    season,
    ...harvestTotals(harvests),
    plans: distinct(harvests, (harvest) => harvest.planId),
    members: distinct(harvests, (harvest) => harvest.member),
    inProgress,
    lines: groups(harvests, (harvest) => harvest.product).map(([product, list]) => ({
      product,
      valueChain: list[0]!.valueChain,
      ...harvestTotals(list),
    })),
    grades: groups(harvests, (harvest) => harvest.grade || 'Not graded').map(([grade, list]) => ({
      grade,
      quantity: sumOf(list, (harvest) => harvest.quantity - harvest.loss),
    })),
    entries: groups(harvests, (harvest) => harvest.member).map(([member, list], index) => ({
      subId: subId(id, index),
      member,
      records: list.map((harvest) => harvest.id),
      ...harvestTotals(list),
    })),
  };
}
export type SeasonHarvest = ReturnType<typeof consolidateHarvests>;

// ── Sales ──────────────────────────────────────────────────────────────

export type SaleRecord = {
  id: string;
  member: string;
  product: string;
  valueChain: string;
  quantity: number;
  amount: number;
  paid: number;
  /** Fixed when the sale was approved: added up here, never worked out again. */
  tax: number;
};

const saleTotals = (list: readonly SaleRecord[]) => ({
  quantity: sumOf(list, (sale) => sale.quantity),
  amount: sumOf(list, (sale) => sale.amount),
  paid: sumOf(list, (sale) => sale.paid),
  unpaid: sumOf(list, (sale) => Math.max(0, sale.amount - sale.paid)),
  tax: sumOf(list, (sale) => sale.tax),
});

/** Only approved sales; `waiting` counts the ones left out. */
export function consolidateSales(season: string, sales: readonly SaleRecord[], waiting: number) {
  const id = consolidatedId('sale', season);
  return {
    id,
    season,
    ...saleTotals(sales),
    sales: sales.length,
    waiting,
    lines: groups(sales, (sale) => sale.product).map(([product, list]) => ({
      product,
      valueChain: list[0]!.valueChain,
      ...saleTotals(list),
    })),
    entries: groups(sales, (sale) => sale.member).map(([member, list], index) => ({
      subId: subId(id, index),
      member,
      sales: list.length,
      ...saleTotals(list),
    })),
  };
}
export type SeasonSales = ReturnType<typeof consolidateSales>;

// ── Seasons and taxes ──────────────────────────────────────────────────

/** The season a day falls in ("No season" when none); the latest one when seasons overlap. */
export const seasonOfDay = (seasons: readonly { name: string; from: string; to: string }[], at: string) =>
  [...seasons].sort((a, b) => b.from.localeCompare(a.from)).find((season) => season.from <= at && (!season.to || at <= season.to))?.name ??
  'No season';

export const TAX_BASES = ['Per unit sold', 'Percent of price'] as const;
export type TaxBasis = (typeof TAX_BASES)[number];
export type SaleTax = { name: string; amount: number };

/** The taxes of a sale, worked out once when it is approved: whole francs. */
export const taxesOf = (
  sale: { quantity: number; amount: number },
  types: readonly { name: string; basis: string; rate: number }[],
): SaleTax[] =>
  types.map(({ name, basis, rate }) => ({
    name,
    amount: Math.round(basis === 'Per unit sold' ? sale.quantity * rate : (sale.amount * rate) / 100),
  }));
