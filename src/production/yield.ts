import type { Db } from '../database/tx.js';
import { round2 } from '../common/money.js';

/** What a producer did with the validated harvest of one product (kg). */
export type YieldRow = {
  cooperativeId: string;
  member: string;
  productId: string;
  product: string;
  /** Validated net harvest, own land and cooperative land. */
  harvested: number;
  /** Of which on cooperative land: the cooperative's, not the member's to sell. */
  cooperativeLand: number;
  food: number;
  seeds: number;
  /** Given to the cooperative from the member's own land. */
  cooperative: number;
  /** Own-land harvest less what is kept back. */
  availableForSale: number;
  /** Sales not cancelled. */
  sold: number;
  /** Available and not sold (the stock). */
  unsold: number;
  /** In open market offers. */
  offered: number;
};

type Where = { cooperativeId?: { in: string[] }; member?: string; productId?: string };

const keyOf = (row: { cooperativeId: string; member: string; productId: string }) => `${row.cooperativeId}|${row.member}|${row.productId}`;

/**
 * Per producer and product: validated harvest, what is kept back, sold,
 * left to sell and offered on the market. The same figures the sale and
 * market checks use (`RecordsService.stockOf`), for many producers at once.
 */
export async function yieldByProducer(db: Db, where: Where): Promise<YieldRow[]> {
  const [cooperativeLand, harvests, sales, offers] = await Promise.all([
    db.plan.findMany({ where: { ...where, landOwner: 'Cooperative' }, select: { id: true, cooperativeId: true, member: true } }),
    db.harvest.findMany({
      where: { ...where, status: 'Validated' },
      select: {
        cooperativeId: true,
        member: true,
        productId: true,
        product: true,
        planId: true,
        net: true,
        reservedFood: true,
        reservedSeeds: true,
        reservedCooperative: true,
      },
    }),
    db.sale.groupBy({
      by: ['cooperativeId', 'member', 'productId', 'product'],
      where: { ...where, contributionId: '', status: { not: 'Cancelled' } },
      _sum: { quantity: true },
    }),
    db.marketOffer.groupBy({
      by: ['cooperativeId', 'member', 'productId', 'product'],
      where: { ...where, status: 'Open' },
      _sum: { quantity: true },
    }),
  ]);
  // The cooperative's own plans are its own yield to sell; a member's on its land is not the member's.
  const names = new Map(
    cooperativeLand.length
      ? (
          await db.cooperative.findMany({
            where: { id: { in: [...new Set(cooperativeLand.map((plan) => plan.cooperativeId))] } },
            select: { id: true, name: true },
          })
        ).map((row) => [row.id, row.name])
      : [],
  );
  const onCooperativeLand = new Set(cooperativeLand.filter((plan) => plan.member !== names.get(plan.cooperativeId)).map((plan) => plan.id));
  const rows = new Map<string, YieldRow>();
  const rowOf = (from: { cooperativeId: string; member: string; productId: string; product: string }) => {
    const key = keyOf(from);
    let row = rows.get(key);
    if (!row) {
      row = {
        cooperativeId: from.cooperativeId,
        member: from.member,
        productId: from.productId,
        product: from.product,
        harvested: 0,
        cooperativeLand: 0,
        food: 0,
        seeds: 0,
        cooperative: 0,
        availableForSale: 0,
        sold: 0,
        unsold: 0,
        offered: 0,
      };
      rows.set(key, row);
    }
    return row;
  };
  for (const harvest of harvests) {
    const row = rowOf(harvest);
    row.harvested += harvest.net;
    if (onCooperativeLand.has(harvest.planId)) {
      row.cooperativeLand += harvest.net;
      continue;
    }
    row.food += harvest.reservedFood;
    row.seeds += harvest.reservedSeeds;
    row.cooperative += harvest.reservedCooperative;
    row.availableForSale += harvest.net - harvest.reservedFood - harvest.reservedSeeds - harvest.reservedCooperative;
  }
  for (const sale of sales) rowOf(sale).sold += sale._sum.quantity ?? 0;
  for (const offer of offers) rowOf(offer).offered += offer._sum.quantity ?? 0;
  return [...rows.values()]
    .map((row) => {
      const rounded = {
        ...row,
        harvested: round2(row.harvested),
        cooperativeLand: round2(row.cooperativeLand),
        food: round2(row.food),
        seeds: round2(row.seeds),
        cooperative: round2(row.cooperative),
        availableForSale: round2(row.availableForSale),
        sold: round2(row.sold),
        offered: round2(row.offered),
      };
      return { ...rounded, unsold: round2(Math.max(0, rounded.availableForSale - rounded.sold)) };
    })
    .sort((a, b) => a.member.localeCompare(b.member) || a.product.localeCompare(b.product));
}

/** Sums the figures of many rows. */
export function yieldTotals(rows: YieldRow[]) {
  const keys = ['harvested', 'cooperativeLand', 'food', 'seeds', 'cooperative', 'availableForSale', 'sold', 'unsold', 'offered'] as const;
  return Object.fromEntries(keys.map((key) => [key, round2(rows.reduce((sum, row) => sum + row[key], 0))])) as Record<(typeof keys)[number], number>;
}
