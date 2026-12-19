import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AuditService } from '../audit/audit.service.js';
import { inScope, scopeWhere } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { nextRef } from '../database/tx.js';
import { FilesService } from '../files/files.service.js';
import { Prisma, type ElectionPlan, type PlanAppeal, type PlanApplication } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import type { AppealDto, AppealInputDto, DecideAppealDto } from './dto/plan-candidate.dto.js';
import { CandidatesService, personOf, planFiles } from './candidates.service.js';
import { datesOf, ElectionPlansService, MODULE, needReason, positionsOf } from './election-plans.service.js';
import { reached } from './plan-rules.js';

const APPEALS = '/governance/appeals';
const WITH_PLAN = { application: { include: { plan: true } } };
type AppealRow = PlanAppeal & { application: PlanApplication & { plan: ElectionPlan } };

/**
 * Appeals of candidates the Supervisory Committee did not accept: the Board
 * Chair, RCA or the district decides; an appeal upheld before voting starts
 * makes the member a candidate.
 */
@Injectable()
export class AppealsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly plans: ElectionPlansService,
    private readonly candidates: CandidatesService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  /** The appeals of the cooperatives one oversees, or of one's own as the Chair. */
  async list(): Promise<AppealDto[]> {
    const actor = await this.actors.authorize('governance.appeal.decide');
    const rows = await this.db.planAppeal.findMany({ where: scopeWhere(actor.scope), include: WITH_PLAN, orderBy: { submittedAt: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  async mine(): Promise<AppealDto[]> {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    const rows = await this.db.planAppeal.findMany({ where: { accountId: actor.id }, include: WITH_PLAN, orderBy: { submittedAt: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  async get(id: string): Promise<AppealDto> {
    const actor = await this.actors.authorize('governance.appeal.decide', 'governance.candidates.nominate');
    const row = await this.db.planAppeal.findUnique({ where: { id }, include: WITH_PLAN });
    const decides = await this.actors.can('governance.appeal.decide');
    if (!row || (row.accountId !== actor.id && !(decides && inScope(actor.scope, row.cooperativeId)))) throw RuleException.notFound('Appeal not found.');
    return this.toDto(row);
  }

  async create(input: AppealInputDto) {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    const reason = needReason(input.reason, 'appeal');
    const application = await this.candidates.find(input.applicationId);
    if (application.accountId !== actor.id) throw RuleException.notFound('Application not found.');
    const id = await this.plans.step(application.planId, actor, async (tx, plan) => {
      const row = await tx.planApplication.findUniqueOrThrow({ where: { id: application.id }, include: { appeals: { where: { status: 'Submitted' }, select: { id: true } } } });
      if (row.status !== 'Not qualified' && row.status !== 'Rejected') {
        throw RuleException.conflict('Only an application that was not accepted can be appealed.');
      }
      if (row.appeals.length) throw RuleException.conflict('An appeal of this application is already open.');
      if (reached(datesOf(plan).votingStart, new Date())) throw RuleException.conflict('Voting has started: the candidates can no longer change.');
      const documents = await this.files.attach(tx, actor, { keep: [], added: input.fileIds });
      const ref = await nextRef(tx, 'APL', { pad: 4 });
      const title = positionsOf(plan).find((position) => position.id === row.positionId)?.title ?? '';
      const notice = {
        kind: 'update' as const,
        about: ref,
        href: `${APPEALS}/${ref}`,
        title: `Appeal of ${actor.name}: ${title}`,
        detail: `${plan.title}. The Supervisory Committee did not accept this candidate, who appeals.`,
      };
      const at = new Date().toISOString();
      const told = await this.notices.toOverseers(tx, plan.cooperativeId, 'governance.appeal.decide', notice);
      await this.notices.toHolders(tx, plan.cooperativeId, 'governance.appeal.decide', notice, { except: actor.name });
      await tx.planAppeal.create({
        data: {
          id: ref,
          applicationId: row.id,
          cooperativeId: plan.cooperativeId,
          accountId: actor.id,
          reason,
          documents,
          committeeReasons: row.reason ? [row.reason] : [],
          notified: told.map((person) => ({ ...person, at })),
        },
      });
      await this.audit.log(
        actor,
        { action: `Appealed the decision on ${row.id}`, module: MODULE, recordId: ref, cooperativeId: plan.cooperativeId, detail: reason },
        tx,
      );
      return ref;
    });
    return { message: 'Appeal submitted. The Board Chair, RCA and the district were told.', appeal: await this.get(id) };
  }

  /** Upheld before voting starts: the member becomes a candidate. */
  async decide(id: string, input: DecideAppealDto) {
    const actor = await this.actors.authorize('governance.appeal.decide');
    const upheld = input.decision === 'Upheld';
    const reason = needReason(input.reason, upheld ? 'uphold the appeal' : 'dismiss the appeal');
    const found = await this.db.planAppeal.findUnique({ where: { id }, select: { application: { select: { planId: true } } } });
    if (!found) throw RuleException.notFound('Appeal not found.');
    const { message, cooperativeId, name } = await this.plans.step(found.application.planId, actor, async (tx, plan) => {
      const appeal = await tx.planAppeal.findUniqueOrThrow({ where: { id }, include: { application: true } });
      if (appeal.status !== 'Submitted') throw RuleException.conflict('This appeal is already decided.');
      if (appeal.accountId === actor.id) throw RuleException.forbidden('You cannot decide on your own appeal.');
      const late = reached(datesOf(plan).votingStart, new Date());
      await tx.planAppeal.update({ where: { id }, data: { status: input.decision, decidedBy: actor.name, decidedAt: new Date(), decisionReason: reason } });
      if (upheld && !late) {
        await tx.planApplication.update({ where: { id: appeal.applicationId }, data: { status: 'Qualified', reason: '', decision: Prisma.DbNull } });
      }
      const outcome = upheld
        ? late
          ? 'Appeal upheld. Voting has started, so the list of candidates stays as it is.'
          : 'Appeal upheld: the member is now a candidate.'
        : 'Appeal dismissed.';
      await this.audit.log(
        actor,
        { action: `${input.decision} appeal ${id}`, module: MODULE, recordId: id, cooperativeId: plan.cooperativeId, detail: reason },
        tx,
      );
      const person = personOf(appeal.application).name;
      await this.notices.toPerson(tx, plan.cooperativeId, person, {
        kind: 'update',
        about: id,
        href: `${APPEALS}/${id}`,
        title: `Your appeal was ${upheld ? 'upheld' : 'dismissed'}: ${plan.title}`,
        detail: `${outcome} Reason: ${reason}`,
      });
      await this.plans.tell(
        tx,
        actor,
        plan,
        'governance.candidates.check',
        { title: `Appeal ${input.decision.toLowerCase()}: ${person}`, detail: `${plan.title}. ${outcome} Reason: ${reason}` },
        '/governance/committee-review',
      );
      return { message: outcome, cooperativeId: plan.cooperativeId, name: person };
    });
    void this.notifier
      .people(cooperativeId, { names: [name] }, { subject: `Your appeal was ${input.decision.toLowerCase()}`, lines: [message, `Reason: ${reason}`], action: { label: 'Open the appeal', path: `${APPEALS}/${id}` } })
      .catch((error: unknown) => this.plans.failed(error));
    return { message, appeal: await this.get(id) };
  }

  private toDto(row: AppealRow): AppealDto {
    const { application } = row;
    return {
      id: row.id,
      applicationId: row.applicationId,
      planTitle: application.plan.title,
      positionTitle: positionsOf(application.plan).find((position) => position.id === application.positionId)?.title ?? '',
      candidate: personOf(application),
      reason: row.reason,
      documents: planFiles(row.documents),
      status: row.status as AppealDto['status'],
      ...(row.decisionReason ? { decisionReason: row.decisionReason } : {}),
      submittedAt: iso(row.submittedAt),
      ...(row.decidedAt ? { decidedAt: iso(row.decidedAt), decidedBy: row.decidedBy } : {}),
      committeeReasons: row.committeeReasons,
      notified: row.notified as AppealDto['notified'],
    };
  }
}
