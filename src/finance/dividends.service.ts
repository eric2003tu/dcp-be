import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockKey, lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, touched } from '../common/meta.js';
import { day, iso, kigaliToday, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import { annualProfit, fullyPaidShares, splitByShares } from '../membership/dividends.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CalculateDividendsDto, DecideDividendsDto, DividendQueryDto, DividendYearDto, PayDividendsDto } from './dto/dividends.dto.js';

const MODULE = 'Finance';
const RULE = 'pro-rata to fully paid shares';
const PAGE = '/finance/dividends';

type YearRow = Prisma.DividendYearGetPayload<{ include: { members: true } }>;

/**
 * Dividends (R14). The Accountant calculates a year's dividends from its
 * validated profit (at least 30% of it), the Chairperson approves them with
 * the General Assembly's resolution, and the Accountant records the payment.
 * Every member sees their own amount.
 */
@Injectable()
export class DividendsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly notices: NoticesService,
  ) {}

  // ── Reading ──────────────────────────────────────────────────────────

  async list(query: DividendQueryDto) {
    const actor = await this.actors.authorize('finance.dividend.view', 'finance.dividend.calculate', 'finance.dividend.approve');
    const own = actor.level === 'own';
    const rows = await this.db.dividendYear.findMany({
      where: {
        ...scopeWhere(actor.scope),
        ...(query.year ? { year: query.year } : {}),
        // A member sees the dividends once the Board approved them.
        ...(own ? { status: { in: ['Approved', 'Paid'] } } : {}),
      },
      include: { members: { ...(own ? { where: { member: actor.name } } : {}), orderBy: { member: 'asc' } } },
      orderBy: [{ year: 'desc' }, { cooperativeId: 'asc' }],
    });
    const names = new Map(
      (
        await this.db.cooperative.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.cooperativeId))] } }, select: { id: true, name: true } })
      ).map((coop) => [coop.id, coop.name]),
    );
    return rows.map((row) => this.dto(row, names.get(row.cooperativeId) ?? ''));
  }

  private dto(row: YearRow, cooperative: string): DividendYearDto {
    return {
      cooperativeId: row.cooperativeId,
      cooperative,
      year: row.year,
      profitRwf: num(row.profit),
      ratePercent: num(row.ratePercent),
      distributedRwf: num(row.distributed),
      rule: RULE,
      periods: row.periods,
      status: row.status as DividendYearDto['status'],
      calculatedBy: row.calculatedBy,
      calculatedAt: iso(row.calculatedAt),
      decidedBy: row.decidedBy,
      decidedAt: iso(row.decidedAt),
      gaResolution: row.gaResolution,
      reason: row.reason,
      paidBy: row.paidBy,
      paidOn: row.paidOn ? day(row.paidOn) : '',
      payMethod: row.payMethod,
      payReference: row.payReference,
      members: row.members.map((share) => ({
        member: share.member,
        paidShares: share.paidShares,
        amountRwf: num(share.amount),
        settledWith: share.settledWith,
      })),
    };
  }

  // ── The Accountant calculates ────────────────────────────────────────

  async calculate(input: CalculateDividendsDto) {
    const actor = await this.actors.authorize('finance.dividend.calculate');
    if (!actor.cooperativeId) throw RuleException.forbidden('Dividends are calculated by the cooperative.');
    const thisYear = Number(kigaliToday().slice(0, 4));
    if (input.year > thisYear) throw new RuleException('Choose a year that has ended.', { year: 'Not over yet.' });
    return this.db.$transaction(async (tx) => {
      await lockKey(tx, `dividends:${actor.cooperativeId}:${input.year}`);
      const before = await tx.dividendYear.findUnique({ where: { cooperativeId_year: { cooperativeId: actor.cooperativeId, year: input.year } } });
      if (before && (before.status === 'Approved' || before.status === 'Paid')) {
        throw RuleException.conflict(`The dividends of ${input.year} are already ${before.status.toLowerCase()}: they can no longer change.`);
      }
      const annual = await this.profitOf(tx, actor.cooperativeId, input.year);
      if (!annual) throw RuleException.conflict(`No validated profit ends in ${input.year}: calculate the profit and have the Chairperson validate it first.`);
      if (input.year === thisYear && !annual.complete) {
        throw RuleException.conflict(`${input.year} is not closed yet: the validated profit covers ${annual.periods.join(', ')} only.`);
      }
      if (annual.profit <= 0) throw RuleException.conflict(`The cooperative made no profit in ${input.year}: there is nothing to share.`);
      const distributed = Math.floor((annual.profit * input.rate) / 100 + 0.005);
      const members = splitByShares(distributed, await this.paidShares(tx, actor.cooperativeId, `${input.year}-12-31`));
      if (!members.length) throw RuleException.conflict('No member holds fully paid shares: there is nobody to share the profit with.');
      const data = {
        periods: annual.periods,
        profit: annual.profit,
        ratePercent: input.rate,
        distributed,
        status: 'Calculated',
        calculatedBy: actor.name,
        calculatedAt: new Date(),
        decidedBy: '',
        decidedAt: null,
        gaResolution: '',
        reason: '',
        ...touched(actor),
      };
      const shares = { create: members.map((row) => ({ member: row.name, paidShares: row.shares, amount: row.amount })) };
      if (before) await tx.dividendShare.deleteMany({ where: { dividendId: before.id } });
      const row = before
        ? await tx.dividendYear.update({ where: { id: before.id }, data: { ...data, members: shares }, include: { members: true } })
        : await tx.dividendYear.create({
            data: { ...created(actor, await nextRef(tx, 'DIV')), year: input.year, ...data, members: shares },
            include: { members: true },
          });
      await this.log(
        tx,
        actor,
        row,
        `Calculated the dividends of ${input.year}: ${rwf(distributed)}`,
        `${input.rate}% of ${rwf(annual.profit)} (${annual.periods.join(', ')}), ${members.length} members, ${RULE}`,
      );
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'finance.dividend.approve',
        {
          kind: 'update',
          title: `Dividends of ${input.year} to approve`,
          detail: `${rwf(distributed)} for ${members.length} members: ${input.rate}% of the profit of ${rwf(annual.profit)}.`,
          href: PAGE,
        },
        { except: actor.name },
      );
      return {
        message: `${rwf(distributed)} shared among ${members.length} members. The Chairperson approves it with the General Assembly's resolution.`,
        dividend: this.dto(row, await this.nameOf(tx, row.cooperativeId)),
      };
    });
  }

  private async profitOf(tx: Tx, cooperativeId: string, year: number) {
    const rows = await tx.profitStatement.findMany({
      where: { cooperativeId, status: 'Validated', accountId: '', to: { gte: toDay(`${year}-01-01`), lte: toDay(`${year}-12-31`) } },
    });
    return annualProfit(
      rows.map((row) => ({ period: row.period, from: day(row.from), to: day(row.to), profit: num(row.profit) })),
      year,
    );
  }

  /** Each member's shares paid in full by a day; shares already returned do not count. */
  private async paidShares(tx: Tx, cooperativeId: string, until: string) {
    const [coop, members, payments, offers, commitments, returns] = await Promise.all([
      tx.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { shareValue: true } }),
      tx.member.findMany({ where: { cooperativeId, status: { not: 'Pending' } }, select: { name: true, shares: true }, orderBy: { name: 'asc' } }),
      tx.sharePayment.findMany({
        where: { cooperativeId, status: 'Paid', date: { lte: toDay(until) } },
        select: { member: true, shares: true, amount: true, date: true, offerId: true, commitmentId: true, createdAt: true },
      }),
      tx.shareOffer.findMany({ where: { cooperativeId }, select: { id: true, shareValue: true } }),
      tx.shareCommitment.findMany({ where: { cooperativeId }, select: { id: true, shareValue: true } }),
      tx.sharePayout.findMany({ where: { cooperativeId, status: 'Paid' }, select: { member: true, paidAt: true } }),
    ]);
    const valueOf = new Map([...offers, ...commitments].map((source) => [source.id, num(source.shareValue)]));
    return members
      .map((member) => {
        const returned = Math.max(0, ...returns.filter((row) => row.member === member.name).map((row) => row.paidAt?.getTime() ?? 0));
        const mine = payments.filter((row) => row.member === member.name && row.createdAt.getTime() > returned);
        const shares = fullyPaidShares(
          mine
            .filter((row) => row.shares > 0)
            .map((row) => ({
              date: day(row.date),
              shares: row.shares,
              value: valueOf.get(row.commitmentId || row.offerId) ?? num(coop.shareValue),
            })),
          mine.reduce((sum, row) => sum + num(row.amount), 0),
        );
        return { name: member.name, shares: Math.min(shares, member.shares) };
      })
      .filter((row) => row.shares > 0);
  }

  // ── The Chairperson approves, the Accountant pays ────────────────────

  async decide(year: number, input: DecideDividendsDto) {
    const actor = await this.actors.authorize('finance.dividend.approve');
    const approve = input.decision === 'approve';
    if (approve && input.gaResolution.length < 3) {
      throw new RuleException("Enter the General Assembly's resolution.", { gaResolution: 'Required to approve dividends.' });
    }
    if (!approve && input.reason.length < 5) throw new RuleException('Give the reason.', { reason: 'Required (5 characters or more).' });
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, year);
      if (item.status !== 'Calculated') throw RuleException.conflict(`The dividends of ${year} are already ${item.status.toLowerCase()}.`);
      if (item.calculatedBy === actor.name) throw RuleException.forbidden('You calculated these dividends: someone else must approve them.');
      const row = await tx.dividendYear.update({
        where: { id: item.id },
        data: {
          status: approve ? 'Approved' : 'Rejected',
          decidedBy: actor.name,
          decidedAt: new Date(),
          gaResolution: approve ? input.gaResolution : '',
          reason: input.reason,
          ...touched(actor),
        },
        include: { members: true },
      });
      const total = rwf(num(row.distributed));
      await this.log(
        tx,
        actor,
        row,
        `${approve ? 'Approved' : 'Rejected'} the dividends of ${year}: ${total}`,
        `${approve ? `Resolution ${input.gaResolution}` : `Reason: ${input.reason}`}${capacity(actor)}`,
      );
      await this.notices.toPeople(
        tx,
        row.cooperativeId,
        [row.calculatedBy],
        {
          kind: 'update',
          title: `Dividends of ${year} ${approve ? 'approved: pay them' : 'returned'}`,
          detail: approve ? `${total} for ${row.members.length} members, resolution ${input.gaResolution}.` : `Reason: ${input.reason}`,
          href: PAGE,
        },
        { except: actor.name },
      );
      if (approve) await this.tellMembers(tx, row, 'approved', 'The cooperative pays it to you next.');
      return {
        message: approve ? `Dividends of ${year} approved. The Accountant pays them and every member sees their amount.` : `Dividends of ${year} returned to the Accountant.`,
        dividend: this.dto(row, await this.nameOf(tx, row.cooperativeId)),
      };
    });
  }

  /** The Accountant records the payment; never whoever approved the dividends. */
  async pay(year: number, input: PayDividendsDto) {
    const actor = await this.actors.authorize('finance.dividend.calculate');
    if (input.paidOn > kigaliToday()) throw new RuleException('Enter the day it was paid, not a later one.', { paidOn: 'Not after today.' });
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, year);
      if (item.status === 'Paid') throw RuleException.conflict(`The dividends of ${year} are already paid.`);
      if (item.status !== 'Approved') throw RuleException.conflict(`The Chairperson approves the dividends of ${year} before they are paid.`);
      if (item.decidedBy === actor.name) throw RuleException.forbidden('You approved these dividends: someone else must pay them.');
      const row = await tx.dividendYear.update({
        where: { id: item.id },
        data: {
          status: 'Paid',
          paidBy: actor.name,
          paidOn: toDay(input.paidOn),
          payMethod: input.method,
          payReference: input.reference,
          ...touched(actor),
        },
        include: { members: true },
      });
      const due = row.members.filter((share) => !share.settledWith).reduce((sum, share) => sum + num(share.amount), 0);
      await this.log(tx, actor, row, `Paid the dividends of ${year}: ${rwf(due)}`, `${input.method} · ${input.reference}`);
      await this.tellMembers(tx, row, 'paid', `${input.method}, ${input.reference}.`);
      return { message: `Dividends of ${year} recorded as paid.`, dividend: this.dto(row, await this.nameOf(tx, row.cooperativeId)) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private tellMembers(tx: Tx, row: YearRow, change: 'approved' | 'paid', detail: string) {
    return this.notices.toPeople(
      tx,
      row.cooperativeId,
      row.members.filter((share) => !share.settledWith).map((share) => share.member),
      { kind: 'update', title: `Your dividend of ${row.year} is ${change}`, detail, href: PAGE },
    );
  }

  private async find(tx: Tx, actor: Actor, year: number) {
    if (!actor.cooperativeId) throw RuleException.forbidden("Only the cooperative's own people do this.");
    const found = await tx.dividendYear.findUnique({
      where: { cooperativeId_year: { cooperativeId: actor.cooperativeId, year } },
      select: { id: true, cooperativeId: true },
    });
    if (!found || !actsOn(actor, found.cooperativeId)) throw RuleException.notFound(`No dividends are calculated for ${year}.`);
    await lockRow(tx, 'DividendYear', found.id);
    return tx.dividendYear.findUniqueOrThrow({ where: { id: found.id } });
  }

  private async nameOf(tx: Tx, cooperativeId: string) {
    return (await tx.cooperative.findUnique({ where: { id: cooperativeId }, select: { name: true } }))?.name ?? '';
  }

  private log(tx: Tx, actor: Actor, row: { id: string; cooperativeId: string }, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}
