import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere } from '../common/actor.js';
import { day } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import { MeetingAccessService } from '../governance/meeting-access.service.js';

type Result = { module: string; kind: string; id: string; title: string; subtitle: string; href: string };
const LIMIT = 8;

/**
 * Search across modules (matrix: "Search all modules"). Only modules the
 * role may view are searched, and only records of the cooperatives in scope.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly meetings: MeetingAccessService,
  ) {}

  async search(q: string): Promise<Result[]> {
    const actor = await this.actors.authorize('general.search');
    const where = scopeWhere(actor.scope);
    const like = { contains: q, mode: 'insensitive' as const };
    const can = (key: string) => this.actors.can(key);
    const tasks: Promise<Result[]>[] = [];

    if (await can('membership.member.list')) {
      tasks.push(
        this.db.member
          .findMany({ where: { ...where, OR: [{ name: like }, { id: like }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Membership', kind: 'Member', id: r.id, title: r.name, subtitle: `${r.id} · ${r.status}`, href: '/membership/members' })),
          ),
      );
    }
    if (await can('governance.meeting.view')) {
      const visible = await this.meetings.where(actor);
      tasks.push(
        this.db.meeting
          .findMany({ where: { AND: [visible, { OR: [{ title: like }, { id: like }, { venue: like }] }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Governance', kind: 'Meeting', id: r.id, title: r.title, subtitle: `${day(r.date)} · ${r.status}`, href: '/governance/meetings' })),
          ),
      );
    }
    if (await can('governance.announcement.view')) {
      tasks.push(
        this.db.announcement
          .findMany({ where: { ...where, status: { in: ['Published', 'Scheduled'] }, OR: [{ title: like }, { body: like }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Governance', kind: 'Announcement', id: r.id, title: r.title, subtitle: `${r.audience} · from ${day(r.publishOn)}`, href: '/governance/announcements' })),
          ),
      );
    }
    if (await can('governance.election.view')) {
      tasks.push(
        this.db.election
          .findMany({ where: { ...where, OR: [{ title: like }, { id: like }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Governance', kind: 'Election', id: r.id, title: r.title, subtitle: `${day(r.votingDay)} · ${r.status}`, href: '/governance/elections' })),
          ),
      );
    }
    if (await can('production.plan.view')) {
      tasks.push(
        this.db.product
          .findMany({ where: { ...where, OR: [{ name: like }, { valueChain: like }, { category: like }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Production', kind: 'Product', id: r.id, title: r.name, subtitle: `${r.valueChain} · ${r.category}`, href: '/production/catalogue' })),
          ),
      );
    }
    if (await can('finance.transaction.view')) {
      tasks.push(
        this.db.transaction
          .findMany({ where: { ...where, OR: [{ id: like }, { description: like }, { party: like }] }, take: LIMIT, orderBy: { date: 'desc' } })
          .then((rows) =>
            rows.map((r) => ({
              module: 'Finance',
              kind: 'Transaction',
              id: r.id,
              title: r.description,
              subtitle: `${r.id} · ${r.type} · ${rwf(num(r.amount))} · ${r.status}`,
              href: '/finance/transactions',
            })),
          ),
      );
    }
    if (await can('assets.asset.view')) {
      tasks.push(
        this.db.asset
          .findMany({ where: { ...where, OR: [{ name: like }, { id: like }, { custodian: like }] }, take: LIMIT })
          .then((rows) =>
            rows.map((r) => ({ module: 'Assets and liabilities', kind: 'Asset', id: r.id, title: r.name, subtitle: `${r.id} · ${r.category}`, href: '/assets/register' })),
          ),
      );
    }
    const caseLevel = this.actors.levelOf('compliance.case.view');
    if (caseLevel) {
      tasks.push(
        this.db.complianceCase
          .findMany({
            where: { ...where, ...(caseLevel === 'own' ? { requester: actor.name } : {}), OR: [{ title: like }, { ref: like }] },
            take: LIMIT,
          })
          .then((rows) =>
            rows.map((r) => ({
              module: 'Compliance',
              kind: r.kind === 'audit' ? 'Audit' : r.kind === 'inspection' ? 'Inspection' : 'Arbitration',
              id: r.ref,
              title: r.title,
              subtitle: `${r.ref} · ${r.status}`,
              href: `/compliance/${r.kind === 'audit' ? 'audits' : r.kind === 'inspection' ? 'inspections' : 'arbitration'}/${r.ref}`,
            })),
          ),
      );
    }
    return (await Promise.all(tasks)).flat();
  }
}
