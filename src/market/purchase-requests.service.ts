import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AuditService } from '../audit/audit.service.js';
import { actsOn, scopeWhere } from '../common/actor.js';
import { day, iso, kigaliToday, toDay } from '../common/dates.js';
import { num, round2 } from '../common/money.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextValue, type Tx } from '../database/tx.js';
import type { Buyer, Prisma } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import { toBuyer } from './buyers.service.js';
import type { AnswerPurchaseRequestDto, PurchaseRequestDto, SendPurchaseRequestDto } from './dto/market.dto.js';
import { isOpen, WITH_COOPERATIVE } from './product-offers.service.js';

const MODULE = 'Production';
const WITH_PARTIES = { buyer: true, offer: { include: WITH_COOPERATIVE } } as const;
type RequestRow = Prisma.PurchaseRequestGetPayload<{ include: typeof WITH_PARTIES }>;

const amount = (quantity: number, unit: string) => `${quantity.toLocaleString('en-US')} ${unit}`;

/**
 * Requests to buy: a buyer asks for a product on the market and the
 * cooperative accepts (the quantity leaves the offer) or declines. The sale
 * itself is recorded under Sales once it is paid.
 */
@Injectable()
export class PurchaseRequestsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  // ── The buyer ────────────────────────────────────────────────────────

  async mine(buyer: Buyer): Promise<PurchaseRequestDto[]> {
    const rows = await this.db.purchaseRequest.findMany({ where: { buyerId: buyer.id }, include: WITH_PARTIES, orderBy: { sentAt: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  async send(buyer: Buyer, input: SendPurchaseRequestDto): Promise<PurchaseRequestDto> {
    if (input.wantedBy < kigaliToday()) throw new RuleException('Choose today or a later date.', { wantedBy: 'Choose today or a later date.' });
    return this.db.$transaction(async (tx) => {
      // One request at a time per offer: the same buyer asking twice sees the first one.
      await lockRow(tx, 'MarketProduct', input.offerId);
      const offer = await tx.marketProduct.findUnique({ where: { id: input.offerId }, include: WITH_COOPERATIVE });
      if (!offer || !isOpen(offer)) throw RuleException.conflict('This product is no longer on the market.');
      const waiting = await tx.purchaseRequest.findFirst({ where: { offerId: offer.id, buyerId: buyer.id, status: 'Sent' }, select: { id: true } });
      if (waiting) {
        throw RuleException.conflict(`You already asked for this product (${waiting.id}). Wait for the answer or cancel it first.`);
      }
      if (input.quantity < offer.minimumOrder) {
        throw new RuleException(`The cooperative sells at least ${amount(offer.minimumOrder, offer.unit)}.`, { quantity: `At least ${offer.minimumOrder}.` });
      }
      if (input.quantity > offer.quantity) {
        throw new RuleException(`Only ${amount(offer.quantity, offer.unit)} are available.`, { quantity: `At most ${offer.quantity}.` });
      }
      const id = `BR-${String(await nextValue(tx, 'BR')).padStart(4, '0')}`;
      const product = offer.grade ? `${offer.product} (${offer.grade})` : offer.product;
      const row = await tx.purchaseRequest.create({
        data: {
          id,
          offerId: offer.id,
          cooperativeId: offer.cooperativeId,
          buyerId: buyer.id,
          product,
          unit: offer.unit,
          quantity: input.quantity,
          price: offer.price,
          wantedBy: toDay(input.wantedBy),
          delivery: input.delivery,
          deliveryPlace: input.delivery === 'Deliver to me' ? input.deliveryPlace : '',
          message: input.message,
        },
        include: WITH_PARTIES,
      });
      await this.notices.toHolders(tx, offer.cooperativeId, 'production.market.respond', {
        kind: 'update',
        title: `${buyer.name} asks to buy ${amount(row.quantity, row.unit)} of ${product}`,
        detail: `Request ${id}, wanted by ${input.wantedBy}. Accept or decline it.`,
        about: id,
        href: '/production/market',
      });
      await this.log(tx, buyer, `Asked to buy ${product} (${id})`, row);
      return this.toDto(row);
    });
  }

  async cancel(buyer: Buyer, id: string): Promise<PurchaseRequestDto> {
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'PurchaseRequest', id);
      const request = await tx.purchaseRequest.findUnique({ where: { id } });
      if (!request || request.buyerId !== buyer.id) throw RuleException.notFound('Request not found.');
      if (request.status === 'Cancelled') throw RuleException.conflict('This request is already cancelled.');
      if (request.status !== 'Sent') throw RuleException.conflict('The cooperative already answered: it can no longer be cancelled.');
      const row = await tx.purchaseRequest.update({ where: { id }, data: { status: 'Cancelled', answeredAt: new Date() }, include: WITH_PARTIES });
      await this.log(tx, buyer, `Cancelled the request ${id}`, row);
      return this.toDto(row);
    });
  }

  // ── The cooperative ──────────────────────────────────────────────────

  async list(): Promise<PurchaseRequestDto[]> {
    const actor = await this.actors.authorize('production.market.view');
    const rows = await this.db.purchaseRequest.findMany({ where: scopeWhere(actor.scope), include: WITH_PARTIES, orderBy: { sentAt: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  async answer(id: string, input: AnswerPurchaseRequestDto): Promise<PurchaseRequestDto> {
    const actor = await this.actors.authorize('production.market.respond');
    const accepted = input.decision === 'accept';
    const row = await this.db.$transaction(async (tx) => {
      await lockRow(tx, 'PurchaseRequest', id);
      const request = await tx.purchaseRequest.findUnique({ where: { id } });
      if (!request || !actsOn(actor, request.cooperativeId)) throw RuleException.notFound('Request not found.');
      if (request.status !== 'Sent') throw RuleException.conflict(`This request is already ${request.status.toLowerCase()}.`);
      if (accepted) {
        await lockRow(tx, 'MarketProduct', request.offerId);
        const offer = await tx.marketProduct.findUniqueOrThrow({ where: { id: request.offerId } });
        if (offer.quantity < request.quantity) {
          throw RuleException.conflict(
            `Only ${amount(offer.quantity, offer.unit)} are left on the offer. Decline, or raise the quantity on the offer first.`,
          );
        }
        const quantity = round2(offer.quantity - request.quantity);
        await tx.marketProduct.update({
          where: { id: offer.id },
          data: { quantity, ...(quantity === 0 && offer.status === 'On the market' ? { status: 'Sold out' } : {}) },
        });
      }
      const answered = await tx.purchaseRequest.update({
        where: { id },
        data: {
          status: accepted ? 'Accepted' : 'Declined',
          answer: input.message,
          answeredAt: new Date(),
          answeredBy: actor.name,
          contactPhone: accepted ? input.contactPhone : '',
        },
        include: WITH_PARTIES,
      });
      await this.audit.log(
        actor,
        {
          action: `${accepted ? 'Accepted' : 'Declined'} the purchase request ${id}`,
          module: MODULE,
          recordId: id,
          cooperativeId: request.cooperativeId,
          detail: `${amount(request.quantity, request.unit)} of ${request.product}${input.message ? ` · ${input.message}` : ''}`,
        },
        tx,
      );
      return answered;
    });
    const cooperative = row.offer.cooperative.name;
    const what = `${amount(row.quantity, row.unit)} of ${row.product}`;
    this.notifier.direct(
      { name: row.buyer.name, email: row.buyer.email },
      {
        subject: `${cooperative} ${accepted ? 'accepted' : 'declined'} your request ${id}`,
        lines: accepted
          ? [`${cooperative} accepts to sell you ${what}.`, `Call ${row.answeredBy} on ${row.contactPhone} to agree on the payment and the delivery.`, ...(row.answer ? [row.answer] : [])]
          : [`${cooperative} cannot sell you ${what}.`, `Reason: ${row.answer}`, 'Other cooperatives may offer the same product on the market.'],
        action: { label: 'Open my requests', path: '/market/requests' },
      },
    );
    return this.toDto(row);
  }

  private log(tx: Tx, buyer: Buyer, action: string, row: RequestRow) {
    return this.audit.record(
      {
        actor: buyer.name,
        role: 'Buyer',
        action,
        module: MODULE,
        recordId: row.id,
        cooperativeId: row.cooperativeId,
        detail: amount(row.quantity, row.unit),
      },
      tx,
    );
  }

  private toDto(row: RequestRow): PurchaseRequestDto {
    const { createdAt: _createdAt, ...buyer } = toBuyer(row.buyer);
    return {
      id: row.id,
      reference: row.id,
      offerId: row.offerId,
      cooperativeId: row.cooperativeId,
      cooperative: row.offer.cooperative.name,
      product: row.product,
      unit: row.unit,
      quantity: row.quantity,
      price: row.price === null ? null : num(row.price),
      wantedBy: day(row.wantedBy),
      delivery: row.delivery as PurchaseRequestDto['delivery'],
      deliveryPlace: row.deliveryPlace,
      message: row.message,
      buyer,
      status: row.status as PurchaseRequestDto['status'],
      sentAt: iso(row.sentAt),
      answeredAt: row.answeredAt ? iso(row.answeredAt) : '',
      answeredBy: row.answeredBy,
      answer: row.answer,
      contactPhone: row.contactPhone,
    };
  }
}
