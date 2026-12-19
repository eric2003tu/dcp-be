import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere } from '../common/actor.js';
import { day } from '../common/dates.js';
import { num, round2 } from '../common/money.js';
import { ageGroup } from './member-fields.js';
import { MembersService } from './members.service.js';
import { MemberDocumentsService } from './member-documents.service.js';
import { isOpenPayment } from './payment-status.js';
import { ShareCapitalService } from './share-capital.service.js';

@Injectable()
export class MembershipDashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly members: MembersService,
    private readonly shares: ShareCapitalService,
    private readonly documents: MemberDocumentsService,
  ) {}

  /**
   * Matrix: total members, male and female, youth, total share capital,
   * individual capital, and share capital contributed per month, quarter and year.
   */
  async overview() {
    const actor = await this.actors.authorize('membership.dashboard.view');
    const where = scopeWhere(actor.scope);
    const [members, payments, documents, coops] = await Promise.all([
      this.db.member.findMany({ where }),
      this.db.sharePayment.findMany({ where, select: { member: true, cooperativeId: true, amount: true, date: true, status: true } }),
      this.db.memberDocument.groupBy({ by: ['kind'], where: { ...where, status: 'Issued' }, _count: { _all: true } }),
      this.db.cooperative.findMany({ where: actor.scope === 'all' ? {} : { id: { in: actor.scope } }, select: { id: true, shareValue: true } }),
    ]);
    const active = members.filter((m) => m.status === 'Active');
    const paid = payments.filter((p) => p.status === 'Paid');
    const year = String(new Date().getUTCFullYear());

    const bucket = (key: (date: string) => string) => {
      const map = new Map<string, { amount: number; payments: number }>();
      for (const payment of paid) {
        const k = key(day(payment.date));
        const entry = map.get(k) ?? { amount: 0, payments: 0 };
        entry.amount = round2(entry.amount + num(payment.amount));
        entry.payments++;
        map.set(k, entry);
      }
      return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([period, entry]) => ({ period, ...entry }));
    };
    const value = new Map(coops.map((coop) => [coop.id, num(coop.shareValue)]));
    const paidBy = new Map<string, number>();
    for (const payment of paid) {
      const key = `${payment.cooperativeId}/${payment.member}`;
      paidBy.set(key, round2((paidBy.get(key) ?? 0) + num(payment.amount)));
    }
    const kinds = (kind: string) => documents.find((row) => row.kind === kind)?._count._all ?? 0;

    return {
      members: {
        total: members.length,
        active: active.length,
        pending: members.filter((m) => m.status === 'Pending').length,
        inactive: members.filter((m) => m.status === 'Inactive').length,
        male: active.filter((m) => m.gender === 'Male').length,
        female: active.filter((m) => m.gender === 'Female').length,
        youth: active.filter((m) => ageGroup(m.birthYear) === 'Youth').length,
        pendingNida: members.filter((m) => m.nida !== 'Verified').length,
      },
      shareCapital: {
        total: round2(paid.reduce((sum, p) => sum + num(p.amount), 0)),
        awaitingVerification: round2(
          payments.filter((p) => isOpenPayment(p.status)).reduce((sum, p) => sum + num(p.amount), 0),
        ),
        thisYear: round2(paid.filter((p) => day(p.date).startsWith(year)).reduce((sum, p) => sum + num(p.amount), 0)),
        perMonth: bucket((date) => date.slice(0, 7)).slice(-12),
        perQuarter: bucket((date) => `${date.slice(0, 4)} Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`).slice(-8),
        perYear: bucket((date) => date.slice(0, 4)),
        individual: members
          .map((m) => ({
            member: m.name,
            number: m.id,
            shares: m.shares,
            paid: paidBy.get(`${m.cooperativeId}/${m.name}`) ?? 0,
            due: round2(m.shares * (value.get(m.cooperativeId) ?? 0)),
          }))
          .sort((a, b) => b.paid - a.paid)
          .slice(0, 100),
      },
      certificates: { cards: kinds('card'), shareCertificates: kinds('share'), recognitions: kinds('recognition') },
    };
  }

  /** The signed-in member's own record, balance, payments and documents. */
  async me() {
    const actor = await this.actors.current();
    if (!actor.cooperativeId) return { member: null, balance: null, payments: [], documents: [] };
    const member = await this.db.member.findFirst({ where: { cooperativeId: actor.cooperativeId, name: actor.name } });
    const [balance, offer, payments, documents] = await Promise.all([
      member ? this.shares.balance(this.db, actor.cooperativeId, actor.name) : Promise.resolve(null),
      this.db.shareOffer.findFirst({ where: { cooperativeId: actor.cooperativeId, status: 'Open' }, orderBy: { publishedOn: 'desc' } }),
      this.db.sharePayment.findMany({ where: { cooperativeId: actor.cooperativeId, member: actor.name }, orderBy: { date: 'desc' } }),
      this.db.memberDocument.findMany({ where: { cooperativeId: actor.cooperativeId, member: actor.name }, orderBy: { issuedOn: 'desc' } }),
    ]);
    return {
      member: member ? this.members.toDto(member, true) : null,
      balance: balance ? { ...balance, openOffer: offer && day(offer.closesOn) >= day(new Date()) ? this.shares.offerDto(offer) : null } : null,
      payments: payments.map((row) => this.shares.paymentDto(row)),
      documents: documents.map((row) => this.documents.toDto(row)),
    };
  }
}
