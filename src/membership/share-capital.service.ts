import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextRef, nextValue, type Db } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, today, toDay } from '../common/dates.js';
import { num, round2, rwf } from '../common/money.js';
import type { ShareOffer, SharePayment, SharePayout } from '../generated/prisma/client.js';
import {
  PAYMENT_METHODS,
  type BuySharesDto,
  type PayInstallmentDto,
  type PublishOfferDto,
  type SharePaymentDto,
  type VerifyPaymentDto,
} from './dto/share-capital.dto.js';

const MODULE = 'Membership';

/**
 * Share capital: offers the Board publishes, the shares members buy and the
 * payments they make, which the Board verifies on receipt. DCS is not
 * connected to a payment provider: members pay by Mobile Money, at the bank
 * or in cash and record the transaction here; only verified payments count.
 */
@Injectable()
export class ShareCapitalService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notifier: Notifier,
  ) {}

  offerDto(row: ShareOffer) {
    return {
      ...meta(row),
      title: row.title,
      shareValue: num(row.shareValue),
      minShares: row.minShares,
      maxShares: row.maxShares,
      installments: row.installments,
      closesOn: day(row.closesOn),
      note: row.note,
      status: row.status as 'Open' | 'Closed',
      publishedBy: row.publishedBy,
      publishedOn: day(row.publishedOn),
    };
  }

  paymentDto(row: SharePayment): SharePaymentDto {
    return {
      ...meta(row),
      reference: row.id,
      member: row.member,
      offerId: row.offerId,
      shares: row.shares,
      amount: num(row.amount),
      type: row.type,
      method: row.method,
      transactionId: row.transactionId,
      date: day(row.date),
      status: row.status as SharePaymentDto['status'],
      verifiedBy: row.verifiedBy,
      verifiedOn: day(row.verifiedOn),
      rejectReason: row.rejectReason,
    };
  }

  payoutDto(row: SharePayout) {
    return {
      ...meta(row),
      member: row.member,
      reason: row.reason,
      shares: row.shares,
      capital: num(row.capital),
      profit: num(row.profit),
      total: num(row.total),
      date: day(row.date),
      status: row.status as 'Calculated' | 'Paid',
    };
  }

  // ── Reading ──────────────────────────────────────────────────────────

  async offers() {
    const actor = await this.actors.current();
    const rows = await this.db.shareOffer.findMany({ where: scopeWhere(actor.scope), orderBy: { publishedOn: 'desc' } });
    return rows.map((row) => this.offerDto(row));
  }

  /** Members see their own payments; the Board and oversight see every payment in scope. */
  async payments() {
    const actor = await this.actors.authorize('membership.contribution.view', 'membership.contribution.verify');
    const seesAll = this.actors.levelOf('membership.contribution.view') === 'all' || (await this.actors.can('membership.contribution.verify'));
    const rows = await this.db.sharePayment.findMany({
      where: { ...scopeWhere(actor.scope), ...(seesAll ? {} : { member: actor.name }) },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => this.paymentDto(row));
  }

  /** What the signed-in member owes and has paid. */
  async myBalance() {
    const actor = await this.actors.authorize('membership.contribution.view', 'membership.contribution.full', 'membership.contribution.installment');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only members of a cooperative hold shares.');
    const [balance, offer] = await Promise.all([this.balance(this.db, actor.cooperativeId, actor.name), this.openOffer(this.db, actor.cooperativeId)]);
    return { ...balance, openOffer: offer ? this.offerDto(offer) : null };
  }

  /** due = shares × share value; only verified payments count. */
  async balance(db: Db, cooperativeId: string, name: string) {
    const [coop, member, payments] = await Promise.all([
      db.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { shareValue: true } }),
      db.member.findFirst({ where: { cooperativeId, name } }),
      db.sharePayment.findMany({ where: { cooperativeId, member: name } }),
    ]);
    const shareValue = num(coop.shareValue);
    const paid = round2(payments.filter((p) => p.status === 'Paid').reduce((sum, p) => sum + num(p.amount), 0));
    const awaiting = payments.filter((p) => p.status === 'Awaiting verification');
    const shares = member?.shares ?? 0;
    const due = round2(shares * shareValue);
    return {
      shareValue,
      shares,
      due,
      paid,
      awaitingAmount: round2(awaiting.reduce((sum, p) => sum + num(p.amount), 0)),
      /** Shares bought but not yet verified. */
      awaitingShares: awaiting.reduce((sum, p) => sum + p.shares, 0),
      outstanding: Math.max(0, round2(due - paid)),
    };
  }

  // ── The Board ────────────────────────────────────────────────────────

  async setShareValue(shareValue: number) {
    const actor = await this.actors.authorize('membership.share-value.set');
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's Board sets the share value.");
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Cooperative', actor.cooperativeId);
      if (await this.openOffer(tx, actor.cooperativeId)) {
        throw new RuleException('A share offer is open at the current value. Close it before changing the share value.');
      }
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      if (num(coop.shareValue) === shareValue) return { message: 'Nothing changed.', shareValue };
      await tx.cooperative.update({
        where: { id: coop.id },
        data: { shareValue, shareValueSetBy: actor.name, shareValueSetAt: new Date() },
      });
      await this.audit.log(
        actor,
        {
          action: 'Set the share value',
          module: MODULE,
          recordId: coop.id,
          detail: `${rwf(num(coop.shareValue))} → ${rwf(shareValue)}${capacity(actor)}`,
        },
        tx,
      );
      return { message: `One share is now worth ${rwf(shareValue)}.`, shareValue };
    });
  }

  async publishOffer(input: PublishOfferDto) {
    const actor = await this.actors.authorize('membership.offer.publish');
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's Board publishes share offers.");
    assertFields(input.closesOn < today() ? { closesOn: 'Choose a closing date from today on.' } : {});
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `offer:${actor.cooperativeId}`);
      if (await this.openOffer(tx, actor.cooperativeId)) {
        throw RuleException.conflict('A share offer is already open. Close it before publishing a new one.');
      }
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      const id = await nextRef(tx, 'OFF', { pad: 2 });
      const row = await tx.shareOffer.create({
        data: {
          ...created(actor, id),
          ...input,
          closesOn: toDay(input.closesOn),
          shareValue: coop.shareValue,
          status: 'Open',
          publishedBy: actor.name,
          publishedOn: toDay(today()),
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Published share offer ${row.id}: ${row.title}`,
          module: MODULE,
          recordId: row.id,
          detail: `${row.minShares}–${row.maxShares} shares at ${rwf(num(row.shareValue))}, up to ${row.installments} installments, closes ${input.closesOn}${capacity(actor)}`,
        },
        tx,
      );
      return { message: 'Share offer published. Members can buy shares now.', offer: this.offerDto(row) };
    });
  }

  async closeOffer(id: string) {
    const actor = await this.actors.authorize('membership.offer.publish');
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ShareOffer', id);
      const offer = await tx.shareOffer.findUnique({ where: { id } });
      if (!offer || !actsOn(actor, offer.cooperativeId)) throw RuleException.notFound('Offer not found.');
      if (offer.status === 'Closed') throw new RuleException('The offer is already closed.');
      const row = await tx.shareOffer.update({ where: { id }, data: { status: 'Closed', ...touched(actor) } });
      await this.audit.log(actor, { action: `Closed share offer ${row.id}`, module: MODULE, recordId: row.id }, tx);
      return { message: 'Share offer closed.', offer: this.offerDto(row) };
    });
  }

  /**
   * The Board confirms a payment was received (it then counts, and shares
   * bought with it are added to the member), or rejects it with a reason.
   */
  async verifyPayment(reference: string, input: VerifyPaymentDto) {
    const actor = await this.actors.authorize('membership.contribution.verify');
    if (input.decision === 'reject' && input.reason.length < 5) {
      throw new RuleException('Say why the payment is rejected.', { reason: 'Required (5 characters or more).' });
    }
    const result = await this.db.$transaction(async (tx) => {
      await lockRow(tx, 'SharePayment', reference);
      const item = await tx.sharePayment.findUnique({ where: { id: reference } });
      if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Payment not found.');
      if (item.status !== 'Awaiting verification') throw new RuleException(`The payment is already ${item.status.toLowerCase()}.`);
      if (item.member === actor.name) throw RuleException.forbidden('You cannot verify your own payment.');
      const verify = input.decision === 'verify';
      const row = await tx.sharePayment.update({
        where: { id: reference },
        data: {
          status: verify ? 'Paid' : 'Rejected',
          verifiedBy: actor.name,
          verifiedOn: toDay(today()),
          rejectReason: verify ? '' : input.reason,
          ...touched(actor),
        },
      });
      if (verify && row.shares > 0) {
        const member = await tx.member.findFirst({ where: { cooperativeId: row.cooperativeId, name: row.member } });
        if (!member) throw new RuleException(`${row.member} is not in the member register.`);
        await tx.member.update({ where: { id: member.id }, data: { shares: { increment: row.shares }, ...touched(actor) } });
      }
      await this.audit.log(
        actor,
        {
          action: `${verify ? 'Verified' : 'Rejected'} share payment ${row.id} of ${row.member}`,
          module: MODULE,
          recordId: row.id,
          detail: verify
            ? `${rwf(num(row.amount))} received${row.shares ? `; ${row.shares} shares added` : ''}${capacity(actor)}`
            : `Reason: ${input.reason}`,
        },
        tx,
      );
      return {
        message: verify
          ? `Payment verified${row.shares ? `: ${row.shares} shares added to ${row.member}` : ''}.`
          : 'Payment rejected. The member sees your reason.',
        payment: this.paymentDto(row),
      };
    });
    const { payment } = result;
    void this.notifier
      .payment(payment.cooperativeId, payment.member, {
        reference: payment.reference,
        amount: rwf(payment.amount),
        verified: payment.status === 'Paid',
        reason: payment.rejectReason,
      })
      .catch(() => undefined);
    return result;
  }

  // ── Members ──────────────────────────────────────────────────────────

  /** A member buys shares from the open offer and records the first payment. */
  async buyShares(input: BuySharesDto) {
    const actor = await this.actors.authorize('membership.contribution.full', 'membership.contribution.installment');
    if (input.plan > 1) await this.actors.authorize('membership.contribution.installment');
    this.checkMethod(input.method, input.transactionId);
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `shares:${actor.cooperativeId}:${actor.name}`);
      const offer = await this.openOffer(tx, actor.cooperativeId);
      if (!offer) throw new RuleException('No share offer is open at the moment.');
      const member = await tx.member.findFirst({ where: { cooperativeId: actor.cooperativeId, name: actor.name } });
      if (!member || member.status !== 'Active') throw RuleException.forbidden('Only active members can buy shares.');
      if (input.shares < offer.minShares || input.shares > offer.maxShares) {
        throw new RuleException(`Buy between ${offer.minShares} and ${offer.maxShares} shares.`, { shares: 'Out of range.' });
      }
      if (input.plan > offer.installments) {
        throw new RuleException(`Pay in full or in up to ${offer.installments} installments.`, { plan: 'Too many installments.' });
      }
      const bought = await tx.sharePayment.aggregate({
        where: { offerId: offer.id, member: actor.name, status: { not: 'Rejected' } },
        _sum: { shares: true },
      });
      const already = bought._sum.shares ?? 0;
      if (already + input.shares > offer.maxShares) {
        throw new RuleException(`You can buy ${offer.maxShares - already} more shares in this offer.`, { shares: 'Too many.' });
      }
      const total = input.shares * num(offer.shareValue);
      const reference = `SC-${await nextValue(tx, 'SC', 2400)}`;
      const row = await tx.sharePayment.create({
        data: {
          ...created(actor, reference),
          member: actor.name,
          offerId: offer.id,
          shares: input.shares,
          amount: Math.ceil(total / input.plan),
          type: input.plan === 1 ? 'Full payment' : `Installment 1 of ${input.plan}`,
          method: input.method,
          transactionId: input.transactionId,
          date: toDay(today()),
          status: 'Awaiting verification',
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Bought ${row.shares} shares (${row.id}), ${row.type.toLowerCase()} of ${rwf(num(row.amount))}`,
          module: MODULE,
          recordId: row.id,
          detail: `${row.method}${row.transactionId ? ` · ${row.transactionId}` : ''} · awaiting Board verification`,
        },
        tx,
      );
      return {
        message: `Payment ${row.id} of ${rwf(num(row.amount))} recorded. The Board verifies it on receipt.`,
        payment: this.paymentDto(row),
      };
    });
  }

  /** A member pays an installment of the shares they still owe. */
  async payInstallment(input: PayInstallmentDto) {
    const actor = await this.actors.authorize('membership.contribution.installment');
    this.checkMethod(input.method, input.transactionId);
    if (!actor.cooperativeId) throw RuleException.forbidden('Only members of a cooperative hold shares.');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `shares:${actor.cooperativeId}:${actor.name}`);
      const balance = await this.balance(tx, actor.cooperativeId, actor.name);
      const owed = round2(balance.outstanding - balance.awaitingAmount + balance.awaitingShares * balance.shareValue);
      if (owed <= 0) throw new RuleException('You owe nothing on your shares at the moment.');
      if (input.amount > owed) {
        throw new RuleException(`Enter an amount up to ${rwf(owed)}.`, { amount: 'Out of range.' });
      }
      const reference = `SC-${await nextValue(tx, 'SC', 2400)}`;
      const row = await tx.sharePayment.create({
        data: {
          ...created(actor, reference),
          member: actor.name,
          amount: input.amount,
          type: input.amount >= owed ? 'Final installment' : 'Installment',
          method: input.method,
          transactionId: input.transactionId,
          date: toDay(today()),
          status: 'Awaiting verification',
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Paid ${row.type.toLowerCase()} ${row.id}: ${rwf(num(row.amount))}`,
          module: MODULE,
          recordId: row.id,
          detail: `${row.method}${row.transactionId ? ` · ${row.transactionId}` : ''} · awaiting Board verification`,
        },
        tx,
      );
      return { message: `Payment ${row.id} recorded. The Board verifies it on receipt.`, payment: this.paymentDto(row) };
    });
  }

  // ── Shares returned with profit ──────────────────────────────────────

  /** Capital paid plus the member's share of the last validated profit, by shares held. */
  async estimate(db: Db = this.db, actor?: Actor) {
    actor ??= await this.actors.authorize('membership.payout.calculate');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only members of a cooperative hold shares.');
    const balance = await this.balance(db, actor.cooperativeId, actor.name);
    const [profit, totalShares] = await Promise.all([
      db.profitStatement.findFirst({
        where: { cooperativeId: actor.cooperativeId, status: 'Validated', accountId: '' },
        orderBy: { to: 'desc' },
      }),
      db.member.aggregate({ where: { cooperativeId: actor.cooperativeId, status: 'Active' }, _sum: { shares: true } }),
    ]);
    const all = totalShares._sum.shares ?? 0;
    const share = profit && all > 0 && num(profit.profit) > 0 ? round2((num(profit.profit) * balance.shares) / all) : 0;
    return {
      member: actor.name,
      shares: balance.shares,
      capital: balance.paid,
      profit: share,
      total: round2(balance.paid + share),
      basis: profit
        ? `${balance.shares} of ${all} shares × profit of ${profit.period} (${rwf(num(profit.profit))})`
        : 'No validated profit yet: capital only.',
    };
  }

  async requestPayout(reason: string) {
    const actor = await this.actors.authorize('membership.payout.calculate');
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `shares:${actor.cooperativeId}:${actor.name}`);
      const open = await tx.sharePayout.findFirst({ where: { cooperativeId: actor.cooperativeId, member: actor.name, status: 'Calculated' } });
      if (open) throw RuleException.conflict('Your shares are already being returned.');
      const estimate = await this.estimate(tx, actor);
      if (estimate.total <= 0) throw new RuleException('You have no paid share capital to return.');
      const id = await nextRef(tx, 'PAY');
      const row = await tx.sharePayout.create({
        data: {
          ...created(actor, id),
          member: actor.name,
          reason,
          shares: estimate.shares,
          capital: estimate.capital,
          profit: estimate.profit,
          total: estimate.total,
          date: toDay(today()),
          status: 'Calculated',
        },
      });
      await this.audit.log(
        actor,
        { action: `Requested the return of shares ${row.id}: ${rwf(estimate.total)}`, module: MODULE, recordId: row.id, detail: `${estimate.basis}. Reason: ${reason}` },
        tx,
      );
      return { message: `Return of ${rwf(estimate.total)} calculated. The Board pays it.`, payout: this.payoutDto(row) };
    });
  }

  async payouts() {
    const actor = await this.actors.authorize('membership.payout.view', 'membership.payout.calculate');
    const seesAll = await this.actors.can('membership.payout.view');
    const rows = await this.db.sharePayout.findMany({
      where: { ...scopeWhere(actor.scope), ...(seesAll ? {} : { member: actor.name }) },
      orderBy: { date: 'desc' },
    });
    return rows.map((row) => this.payoutDto(row));
  }

  async markPayoutPaid(id: string) {
    const actor = await this.actors.authorize('finance.transaction.validate');
    return this.db.$transaction(async (tx) => {
      const row = await tx.sharePayout.findUnique({ where: { id } });
      if (!row || !actsOn(actor, row.cooperativeId)) throw RuleException.notFound('Payout not found.');
      if (row.status === 'Paid') throw new RuleException('This payout is already paid.');
      if (row.member === actor.name) throw RuleException.forbidden('Someone else must confirm your own payout.');
      const updated = await tx.sharePayout.update({ where: { id }, data: { status: 'Paid', ...touched(actor) } });
      await this.audit.log(actor, { action: `Marked payout ${id} to ${row.member} paid`, module: MODULE, recordId: id, detail: rwf(num(row.total)) }, tx);
      return { message: 'Payout marked paid.', payout: this.payoutDto(updated) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private openOffer(db: Db, cooperativeId: string) {
    return db.shareOffer.findFirst({
      where: { cooperativeId, status: 'Open', closesOn: { gte: toDay(today()) } },
      orderBy: { publishedOn: 'desc' },
    });
  }

  private checkMethod(method: string, transactionId: string) {
    if (!(PAYMENT_METHODS as readonly string[]).includes(method)) throw new RuleException('Choose how you paid.');
    if (method !== 'Cash at the office' && transactionId.length < 4) {
      throw new RuleException('Enter the transaction ID from the Mobile Money message or the bank slip.', {
        transactionId: 'Required.',
      });
    }
  }
}
