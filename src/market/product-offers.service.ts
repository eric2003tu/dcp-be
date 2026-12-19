import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { actsOn, type Actor, scopeWhere } from '../common/actor.js';
import { day, iso, kigaliToday, toDay } from '../common/dates.js';
import { created, touched } from '../common/meta.js';
import { num, rwf } from '../common/money.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { ProductOfferDto, SaveProductOfferDto } from './dto/market.dto.js';

const MODULE = 'Production';
/** What every offer shows of its cooperative. */
export const WITH_COOPERATIVE = { cooperative: { select: { name: true, district: true, archivedAt: true } } } as const;
export type OfferRow = Prisma.MarketProductGetPayload<{ include: typeof WITH_COOPERATIVE }>;

/** On the market now: in stock, not past its last day, of a cooperative still open. */
export const isOpen = (offer: OfferRow) =>
  offer.status === 'On the market' && offer.quantity > 0 && !offer.cooperative.archivedAt && (!offer.availableUntil || day(offer.availableUntil) >= kigaliToday());

/**
 * Products cooperatives put on the market. Everybody reads them, signed in or
 * not; the cooperative's own people put them there, change or withdraw them.
 */
@Injectable()
export class ProductOffersService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  /** What every visitor sees, the newest first. */
  async publicList(): Promise<ProductOfferDto[]> {
    const rows = await this.db.marketProduct.findMany({
      where: {
        status: 'On the market',
        quantity: { gt: 0 },
        cooperative: { archivedAt: null },
        OR: [{ availableUntil: null }, { availableUntil: { gte: toDay(kigaliToday()) } }],
      },
      include: WITH_COOPERATIVE,
      orderBy: { publishedAt: 'desc' },
    });
    return rows.map((row) => this.toDto(row));
  }

  /** Any status, so a buyer's old link still says the product is no longer for sale. */
  async publicOne(id: string): Promise<ProductOfferDto> {
    const row = await this.db.marketProduct.findUnique({ where: { id }, include: WITH_COOPERATIVE });
    if (!row || row.cooperative.archivedAt) throw RuleException.notFound('Product not found on the market.');
    return this.toDto(row);
  }

  async list(): Promise<ProductOfferDto[]> {
    const actor = await this.actors.authorize('production.market.view');
    const rows = await this.db.marketProduct.findMany({ where: scopeWhere(actor.scope), include: WITH_COOPERATIVE, orderBy: { publishedAt: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  async create(input: SaveProductOfferDto): Promise<ProductOfferDto> {
    const actor = await this.actors.authorize('production.market.publish');
    if (!actor.cooperativeId) throw RuleException.forbidden("Only a cooperative's own people put its products on the market.");
    if (input.quantity === 0) throw new RuleException('Enter the quantity available.', { quantity: 'More than 0.' });
    return this.db.$transaction(async (tx) => {
      const row = await tx.marketProduct.create({
        data: {
          ...created(actor, await nextRef(tx, 'MP')),
          ...this.columns(input),
          status: 'On the market',
          publishedAt: new Date(),
          publishedBy: actor.name,
        },
        include: WITH_COOPERATIVE,
      });
      await this.log(tx, actor, `Put ${row.product} on the market (${row.id})`, row);
      return this.toDto(row);
    });
  }

  /** 0 left marks it sold out; more puts it back on the market. */
  async change(id: string, input: SaveProductOfferDto): Promise<ProductOfferDto> {
    return this.step(id, (offer) => {
      if (offer.status === 'Withdrawn') throw RuleException.conflict('A withdrawn offer cannot be changed.');
      return {
        action: `Changed ${input.product} on the market (${id})`,
        data: { ...this.columns(input), status: input.quantity > 0 ? 'On the market' : 'Sold out' },
      };
    });
  }

  /** Requests already sent stay, and can still be answered. */
  async withdraw(id: string): Promise<ProductOfferDto> {
    return this.step(id, (offer) => {
      if (offer.status === 'Withdrawn') throw RuleException.conflict('This product is already off the market.');
      return { action: `Took ${offer.product} off the market (${id})`, data: { status: 'Withdrawn' } };
    });
  }

  private async step(id: string, decide: (offer: OfferRow) => { action: string; data: Prisma.MarketProductUpdateInput }) {
    const actor = await this.actors.authorize('production.market.publish');
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'MarketProduct', id);
      const offer = await tx.marketProduct.findUnique({ where: { id }, include: WITH_COOPERATIVE });
      if (!offer || !actsOn(actor, offer.cooperativeId)) throw RuleException.notFound('Offer not found.');
      const { action, data } = decide(offer);
      const row = await tx.marketProduct.update({ where: { id }, data: { ...data, ...touched(actor) }, include: WITH_COOPERATIVE });
      await this.log(tx, actor, action, row);
      return this.toDto(row);
    });
  }

  private columns(input: SaveProductOfferDto) {
    return { ...input, availableFrom: toDay(input.availableFrom), availableUntil: input.availableUntil ? toDay(input.availableUntil) : null };
  }

  private log(tx: Tx, actor: Actor, action: string, row: OfferRow) {
    const price = row.price === null ? 'price to agree' : `${rwf(num(row.price))}/${row.unit}`;
    return this.audit.log(
      actor,
      { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail: `${row.quantity.toLocaleString('en-US')} ${row.unit} · ${price}` },
      tx,
    );
  }

  private toDto(row: OfferRow): ProductOfferDto {
    return {
      id: row.id,
      cooperativeId: row.cooperativeId,
      cooperative: row.cooperative.name,
      district: row.cooperative.district,
      location: row.location,
      product: row.product,
      grade: row.grade,
      category: row.category,
      unit: row.unit,
      quantity: row.quantity,
      minimumOrder: row.minimumOrder,
      price: row.price === null ? null : num(row.price),
      availableFrom: day(row.availableFrom),
      availableUntil: row.availableUntil ? day(row.availableUntil) : '',
      description: row.description,
      status: row.status as ProductOfferDto['status'],
      publishedAt: iso(row.publishedAt),
      publishedBy: row.publishedBy,
    };
  }
}
