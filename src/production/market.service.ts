import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, nextRef } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, scopeWhere } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { MarketOffer } from '../generated/prisma/client.js';
import { RecordsService, reservedOf } from './records.service.js';
import { yieldByProducer } from './yield.js';
import type { MarketOfferStatusDto, SaveMarketOfferDto } from './dto/records.dto.js';

const MODULE = 'Production';
const kg = (value: number) => `${value.toLocaleString('en-US')} kg`;

/**
 * Market linkage: producers offer the yield they have not sold (validated
 * harvest on their own land, less what they kept back and sold) so the
 * cooperative and oversight staff can link them with buyers. An offer never
 * spends stock; only a recorded sale does.
 */
@Injectable()
export class MarketService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly records: RecordsService,
  ) {}

  offerDto(row: MarketOffer) {
    const price = num(row.price);
    return {
      ...meta(row),
      member: row.member,
      productId: row.productId,
      product: row.product,
      quantity: row.quantity,
      price,
      value: Math.round(row.quantity * price),
      availableFrom: day(row.availableFrom),
      location: row.location,
      contact: row.contact,
      note: row.note,
      status: row.status as 'Open' | 'Sold' | 'Withdrawn',
      statusReason: row.statusReason,
    };
  }

  /**
   * Validated harvests with yield nobody bought yet, the largest first, with
   * the last price their product was sold at, to link them with buyers.
   */
  async linkage() {
    const actor = await this.actors.authorize('production.market-linkage.view');
    const where = scopeWhere(actor.scope);
    const [harvests, plans, sales, yields, cooperatives] = await Promise.all([
      this.db.harvest.findMany({ where: { ...where, status: 'Validated' }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
      this.db.plan.findMany({ where, select: { id: true, unitPrice: true } }),
      this.db.sale.findMany({
        where: { ...where, status: { not: 'Cancelled' } },
        select: { cooperativeId: true, member: true, productId: true, harvestId: true, contributionId: true, quantity: true, price: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      }),
      yieldByProducer(this.db, where),
      this.db.cooperative.findMany({ where: actor.scope === 'all' ? {} : { id: { in: actor.scope } }, select: { id: true, name: true } }),
    ]);
    const names = new Map(cooperatives.map((row) => [row.id, row.name]));
    const planned = new Map(plans.map((plan) => [plan.id, num(plan.unitPrice)]));
    const key = (row: { cooperativeId: string; member: string; productId: string }) => `${row.cooperativeId}|${row.member}|${row.productId}`;
    const lastPrice = new Map(sales.map((sale) => [`${sale.cooperativeId}|${sale.productId}`, num(sale.price)]));
    const soldOf = new Map<string, number>();
    for (const sale of sales) if (sale.harvestId) soldOf.set(sale.harvestId, (soldOf.get(sale.harvestId) ?? 0) + sale.quantity);
    // What is left of a producer's stock, spent harvest after harvest: older sales name no harvest.
    const stock = new Map(yields.map((row) => [key(row), row.unsold]));
    return harvests
      .flatMap((harvest) => {
        const available = round2(Math.max(0, harvest.net - reservedOf(harvest)));
        const left = stock.get(key(harvest)) ?? 0;
        const unsold = round2(Math.min(left, Math.max(0, available - (soldOf.get(harvest.id) ?? 0))));
        stock.set(key(harvest), round2(left - unsold));
        if (unsold <= 0) return [];
        const price = lastPrice.get(`${harvest.cooperativeId}|${harvest.productId}`) || planned.get(harvest.planId) || 0;
        return [
          {
            harvestId: harvest.id,
            cooperativeId: harvest.cooperativeId,
            cooperative: names.get(harvest.cooperativeId) ?? '',
            member: harvest.member,
            crop: harvest.product,
            availableKg: available,
            soldKg: round2(available - unsold),
            unsoldKg: unsold,
            lastPriceRwf: price,
            estimatedValueRwf: Math.round(unsold * price),
          },
        ];
      })
      .sort((a, b) => b.unsoldKg - a.unsoldKg);
  }

  /** Offers in scope (open ones first) and the yield each producer has not sold yet. */
  async market() {
    const actor = await this.actors.authorize('production.market-linkage.view', 'production.market.view', 'production.sale.record');
    const where = scopeWhere(actor.scope);
    const [offers, yields] = await Promise.all([
      this.db.marketOffer.findMany({ where, orderBy: [{ createdAt: 'desc' }] }),
      yieldByProducer(this.db, where),
    ]);
    const rank = (status: string) => (status === 'Open' ? 0 : 1);
    return {
      offers: offers.sort((a, b) => rank(a.status) - rank(b.status)).map((row) => this.offerDto(row)),
      unsold: yields
        .filter((row) => row.unsold > 0 || row.offered > 0)
        .map((row) => ({
          cooperativeId: row.cooperativeId,
          member: row.member,
          productId: row.productId,
          product: row.product,
          stock: row.unsold,
          offered: row.offered,
        })),
    };
  }

  /** Offers unsold yield: at most the producer's stock not already in open offers. */
  async offer(input: SaveMarketOfferDto) {
    const actor = await this.actors.authorize('production.sale.record');
    if (!actor.cooperativeId) throw RuleException.forbidden('Offers belong to a cooperative.');
    const member = this.records.reachOf(actor) === 'own' || !input.member ? actor.name : input.member;
    return this.db.$transaction(async (tx) => {
      const product = await tx.product.findFirst({ where: { id: input.productId, cooperativeId: actor.cooperativeId } });
      if (!product) throw new RuleException('Choose the product.', { productId: 'Required.' });
      await lockKey(tx, `stock:${actor.cooperativeId}:${member}:${product.id}`);
      const stock = await this.records.stockOf(tx, actor.cooperativeId, member, product.id);
      const open = await tx.marketOffer.aggregate({
        where: { cooperativeId: actor.cooperativeId, member, productId: product.id, status: 'Open' },
        _sum: { quantity: true },
      });
      const free = round2(Math.max(0, stock - (open._sum.quantity ?? 0)));
      if (input.quantity > free) {
        throw new RuleException(`${member} has ${kg(free)} of ${product.name} not yet sold or offered.`, {
          quantity: `At most ${kg(free)}.`,
        });
      }
      const row = await tx.marketOffer.create({
        data: {
          ...created(actor, await nextRef(tx, 'MK')),
          member,
          productId: product.id,
          product: product.name,
          quantity: input.quantity,
          price: input.price,
          availableFrom: toDay(input.availableFrom),
          location: input.location,
          contact: input.contact,
          note: input.note,
          status: 'Open',
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Offered ${kg(row.quantity)} of ${row.product} on the market (${row.id})`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${row.member} · ${rwf(num(row.price))}/kg · from ${input.availableFrom}${row.location ? ` · ${row.location}` : ''}`,
        },
        tx,
      );
      return { message: 'Offer published for buyers.', offer: this.offerDto(row) };
    });
  }

  /** Closes an open offer: sold (then record the sale) or withdrawn. */
  async setStatus(id: string, input: MarketOfferStatusDto) {
    const actor = await this.actors.authorize('production.sale.record');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `market:${id}`);
      const item = await tx.marketOffer.findUnique({ where: { id } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Offer not found.');
      if (this.records.reachOf(actor) === 'own' && item.member !== actor.name) {
        throw RuleException.forbidden('You can only close your own offers.');
      }
      if (item.status !== 'Open') throw new RuleException(`This offer is already ${item.status.toLowerCase()}.`);
      const row = await tx.marketOffer.update({
        where: { id },
        data: { status: input.status, statusReason: input.reason, ...touched(actor) },
      });
      await this.audit.log(
        actor,
        {
          action: `${input.status === 'Sold' ? 'Marked sold' : 'Withdrew'} market offer ${row.id}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${row.member} · ${kg(row.quantity)} ${row.product}${input.reason ? ` · ${input.reason}` : ''}`,
        },
        tx,
      );
      return {
        message: input.status === 'Sold' ? 'Offer marked sold. Record the sale in Sales: that is what updates the stock.' : 'Offer withdrawn.',
        offer: this.offerDto(row),
      };
    });
  }
}
