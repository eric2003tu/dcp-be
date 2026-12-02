import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere } from '../common/actor.js';
import { day, today, toDay } from '../common/dates.js';
import { num, round2 } from '../common/money.js';
import { findValueChains } from '../reference/value-chains.js';

type Rate = { key: string; label: string; planned: number; completed: number; rate: number | null; rule: string };
const rate = (completed: number, planned: number) => (planned > 0 ? round2((completed / planned) * 100) : null);

/**
 * The role dashboard: activity completion over the year so far, the
 * cooperative's live figures, and what waits for the person's action.
 * Every number comes from the records the person may see.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
  ) {}

  /**
   * Completion of the cooperative's activities from 1 January to today:
   * cases requested (declined and withdrawn excluded) and closed, RCA reviews
   * issued, GA decisions recorded, corrective actions closed, meetings
   * completed, and action items from minutes done.
   */
  async activities() {
    const actor = await this.actors.current();
    const to = today();
    const from = `${to.slice(0, 4)}-01-01`;
    const where = scopeWhere(actor.scope);
    const period = { gte: toDay(from), lte: toDay(to) };
    const activities: Rate[] = [];
    const add = (item: Omit<Rate, 'rate'>) => activities.push({ ...item, rate: rate(item.completed, item.planned) });

    const caseLevel = this.actors.levelOf('compliance.case.view');
    if (caseLevel || (await this.actors.can('compliance.arbitration.decide'))) {
      const own = caseLevel === 'own' ? { requester: actor.name } : {};
      const cases = await this.db.complianceCase.findMany({ where: { ...where, ...own, requestedOn: period }, select: { kind: true, status: true, closedReason: true } });
      for (const [kind, key, label] of [
        ['audit', 'audits', 'Audits'],
        ['inspection', 'inspections', 'Inspections'],
        ['arbitration', 'arbitration', 'Arbitration'],
      ] as const) {
        const planned = cases.filter(
          (c) => c.kind === kind && !c.closedReason?.startsWith('Declined') && !c.closedReason?.startsWith('Withdrawn'),
        );
        add({
          key,
          label,
          planned: planned.length,
          completed: planned.filter((c) => c.status === 'Closed').length,
          rule: `${label} requested this period (declined excluded); completed when closed after all steps.`,
        });
      }
      const [reviews, assembly] = await Promise.all([
        this.db.externalReview.findMany({ where: { ...where, requestedOn: period }, select: { stage: true } }),
        this.db.gaItem.findMany({ where: { ...where, meetingDate: period }, select: { decision: true } }),
      ]);
      add({
        key: 'reviews',
        label: 'RCA reviews',
        planned: reviews.length,
        completed: reviews.filter((r) => r.stage >= 4).length,
        rule: 'Review requests this period; completed when the RCA report is issued.',
      });
      add({
        key: 'general-assembly',
        label: 'General Assembly',
        planned: assembly.length,
        completed: assembly.filter((g) => g.decision !== 'Pending').length,
        rule: 'Reports on an agenda dated this period up to today; completed when the decision is recorded.',
      });
    }

    const actionLevel = this.actors.levelOf('compliance.action.view');
    if (actionLevel) {
      const actions = await this.db.correctiveAction.findMany({
        where: { ...where, ...(actionLevel === 'own' ? { owner: actor.name } : {}), due: period },
        select: { status: true },
      });
      add({
        key: 'corrective-actions',
        label: 'Corrective actions',
        planned: actions.length,
        completed: actions.filter((a) => a.status === 'Closed').length,
        rule: 'Actions due this period up to today; completed when verified and closed.',
      });
    }

    if (await this.actors.can('governance.meeting.view')) {
      const meetings = await this.db.meeting.findMany({
        where: { ...where, date: period, status: { notIn: ['Draft', 'Cancelled'] } },
        select: { status: true },
      });
      add({
        key: 'meetings',
        label: 'Meetings',
        planned: meetings.length,
        completed: meetings.filter((m) => m.status === 'Completed').length,
        rule: 'Meetings dated this period up to today (drafts and cancelled excluded); completed when the quorum is validated.',
      });
    }

    const seesWork = (await this.actors.can('governance.minutes.take')) || (await this.actors.can('governance.minutes.review'));
    if (seesWork || (await this.actors.can('governance.minutes.view'))) {
      const items = await this.db.minutesActionItem.findMany({
        where: { due: period, minutes: { ...where, ...(seesWork ? {} : { status: 'Validated' }) } },
        select: { done: true },
      });
      add({
        key: 'minutes-follow-up',
        label: 'Minutes follow-up',
        planned: items.length,
        completed: items.filter((i) => i.done).length,
        rule: 'Action items from minutes due this period up to today; completed when marked done.',
      });
    }

    const planned = activities.reduce((sum, item) => sum + item.planned, 0);
    const completed = activities.reduce((sum, item) => sum + item.completed, 0);
    const label = `1 Jan – ${new Date(`${to}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`;
    return { period: { from, to, label }, activities, planned, completed, rate: rate(completed, planned) };
  }

  /** Live figures for the cooperatives in scope. */
  async figures() {
    const actor = await this.actors.current();
    const where = scopeWhere(actor.scope);
    const year = new Date().getUTCFullYear();
    const [coops, members, payments, plans, harvests, sales, accounts, income, expenses, pendingTxns] = await Promise.all([
      this.db.cooperative.count({ where: actor.scope === 'all' ? {} : { id: { in: actor.scope } } }),
      this.db.member.findMany({ where, select: { status: true, gender: true, birthYear: true } }),
      this.db.sharePayment.findMany({ where: { ...where, status: 'Paid' }, select: { amount: true, date: true } }),
      this.db.plan.findMany({ where: { ...where, status: { not: 'Cancelled' } }, select: { id: true, valueChain: true, planned: true } }),
      this.db.harvest.findMany({ where: { ...where, status: 'Validated' }, select: { planId: true, net: true } }),
      this.db.sale.findMany({ where: { ...where, status: { not: 'Cancelled' } }, select: { quantity: true, amount: true } }),
      this.db.bankAccount.findMany({ where: { ...where, status: { not: 'Closed' } }, select: { id: true, openingBalance: true } }),
      this.db.transaction.aggregate({ where: { ...where, type: 'Income', status: 'Validated', date: { gte: toDay(`${year}-01-01`) } }, _sum: { amount: true } }),
      this.db.transaction.aggregate({ where: { ...where, type: 'Expense', status: 'Validated', date: { gte: toDay(`${year}-01-01`) } }, _sum: { amount: true } }),
      this.db.transaction.count({ where: { ...where, status: 'Pending validation' } }),
    ]);
    const moves = accounts.length
      ? await this.db.transaction.groupBy({
          by: ['direction'],
          where: { accountId: { in: accounts.map((a) => a.id) }, status: { in: ['Validated', 'Reversed'] } },
          _sum: { amount: true },
        })
      : [];
    const balances = round2(
      accounts.reduce((sum, a) => sum + num(a.openingBalance), 0) + moves.reduce((sum, m) => sum + m.direction * num(m._sum.amount), 0),
    );
    const active = members.filter((m) => m.status === 'Active');
    const harvestedByPlan = new Map<string, number>();
    for (const h of harvests) harvestedByPlan.set(h.planId, (harvestedByPlan.get(h.planId) ?? 0) + h.net);
    const chains = new Map<string, { planned: number; harvested: number }>();
    for (const plan of plans) {
      const entry = chains.get(plan.valueChain) ?? { planned: 0, harvested: 0 };
      entry.planned = round2(entry.planned + plan.planned);
      entry.harvested = round2(entry.harvested + (harvestedByPlan.get(plan.id) ?? 0));
      chains.set(plan.valueChain, entry);
    }
    return {
      cooperatives: coops,
      members: members.length,
      activeMembers: active.length,
      male: active.filter((m) => m.gender === 'Male').length,
      female: active.filter((m) => m.gender === 'Female').length,
      youth: active.filter((m) => year - m.birthYear <= 35).length,
      shareCapital: round2(payments.reduce((sum, p) => sum + num(p.amount), 0)),
      contributedThisYear: round2(payments.filter((p) => day(p.date).startsWith(String(year))).reduce((sum, p) => sum + num(p.amount), 0)),
      production: {
        planned: round2(plans.reduce((sum, p) => sum + p.planned, 0)),
        harvested: round2(harvests.reduce((sum, h) => sum + h.net, 0)),
        sold: round2(sales.reduce((sum, s) => sum + s.quantity, 0)),
        salesValue: round2(sales.reduce((sum, s) => sum + num(s.amount), 0)),
      },
      finance: { balances, income: num(income._sum.amount), expenses: num(expenses._sum.amount), pendingValidation: pendingTxns },
      valueChains: [...chains.entries()].map(([name, entry]) => ({ name, isic: findValueChains(name)[0]?.isic ?? '', ...entry })),
      attention: await this.attention(),
    };
  }

  /** What waits for the signed-in person: only items their role acts on. */
  private async attention() {
    const actor = await this.actors.current();
    const where = scopeWhere(actor.scope);
    const items: { key: string; label: string; count: number }[] = [];
    const add = async (key: string, label: string, permission: string, count: () => Promise<number>) => {
      if (await this.actors.can(permission)) items.push({ key, label, count: await count() });
    };
    await add('plans', 'Production plans to validate', 'production.plan.validate', () =>
      this.db.plan.count({ where: { ...where, status: 'Pending validation', member: { not: actor.name } } }),
    );
    await add('harvests', 'Harvests to validate', 'production.harvest.validate', () =>
      this.db.harvest.count({ where: { ...where, status: 'Pending validation', member: { not: actor.name } } }),
    );
    await add('sales', 'Sales to validate', 'production.sale.validate', () =>
      this.db.sale.count({ where: { ...where, status: 'Pending validation', member: { not: actor.name } } }),
    );
    await add('transactions', 'Transactions to validate', 'finance.transaction.validate', () =>
      this.db.transaction.count({ where: { ...where, status: 'Pending validation', recordedBy: { not: actor.name } } }),
    );
    await add('transfers', 'Transfers to approve', 'finance.transfer.approve', () =>
      this.db.transfer.count({ where: { ...where, status: 'Pending approval', requestedBy: { not: actor.name } } }),
    );
    await add('payments', 'Share payments to verify', 'membership.contribution.verify', () =>
      this.db.sharePayment.count({ where: { ...where, status: 'Awaiting verification', member: { not: actor.name } } }),
    );
    await add('members', 'Members waiting for activation', 'membership.member.activate', () =>
      this.db.member.count({ where: { ...where, status: 'Pending' } }),
    );
    await add('minutes', 'Minutes to validate', 'governance.minutes.validate', () =>
      this.db.minutes.count({ where: { ...where, status: 'Pending validation' } }),
    );
    await add('candidates', 'Candidates to review', 'governance.candidates.review', () =>
      this.db.election.count({ where: { ...where, status: 'RCA review' } }),
    );
    await add('value-chains', 'Value chain requests', 'production.value-chain.approve', () =>
      this.db.coopValueChain.count({ where: { ...where, status: 'Requested' } }),
    );
    await add('actions', 'Corrective actions to verify', 'compliance.action.verify', () =>
      this.db.correctiveAction.count({ where: { ...where, status: 'Awaiting verification', owner: { not: actor.name } } }),
    );
    await add('invitations', 'Meeting invitations to answer', 'governance.invitation.accept', () =>
      this.db.meetingInvitee.count({
        where: { name: actor.name, response: 'Pending', meeting: { ...where, status: 'Scheduled', invitationsSentBy: { not: actor.name } } },
      }),
    );
    return items.filter((item) => item.count > 0);
  }
}
