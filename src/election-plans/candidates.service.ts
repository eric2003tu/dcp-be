import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AuditService } from '../audit/audit.service.js';
import { actsOn, scopeWhere, type Actor } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { nextRef, type Db, type Tx } from '../database/tx.js';
import { FilesService } from '../files/files.service.js';
import { Prisma, type ElectionPlan, type PlanApplication } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import type { PersonRef, PlanFile, Requirement } from './dto/election-plan.dto.js';
import type {
  ApplicationStatus,
  CommitteeDecisionDto,
  PlanApplicationDto,
  PlanApplicationInputDto,
  PlanSuggestDto,
  PlanSuggestionDto,
  PositionReviewDto,
  RequirementCheck,
} from './dto/plan-candidate.dto.js';
import { before, datesOf, ElectionPlansService, MODULE, needReason, positionsOf } from './election-plans.service.js';
import { PlanPeopleService, type Finding } from './plan-people.service.js';
import { CANDIDATES_VISIBLE, PUBLISHED_STATUSES, reached, type ElectionPlanStatus, type PlanPosition } from './plan-rules.js';
import { isAutomatic, requirementsFor, RequirementsService, type AutomaticKind } from './requirements.service.js';

type Decision = { decision: 'Qualified' | 'Not qualified'; failedRequirementIds: string[]; note: string; by: string; at: string };
/** Statuses the Supervisory Committee works on. */
const REVIEWED: ApplicationStatus[] = ['Submitted', 'Qualified', 'Not qualified'];
const REVIEWING: ElectionPlanStatus[] = ['Applications Open', 'Applications Closed'];
const NOT_PROVIDED = 'Not provided (optional).';

export const personOf = (row: { person: unknown }) => row.person as PersonRef;
export const planFiles = (value: unknown): PlanFile[] =>
  FilesService.refs(value).map(({ id, name, mime, size, docType }) => ({ id, name, mime, size, docType }));
export const photoUrl = (row: Pick<PlanApplication, 'photo'>) => (row.photo ? `/api/files/${(row.photo as PlanFile).id}` : null);
const checksOf = (row: Pick<PlanApplication, 'checks'>) => row.checks as RequirementCheck[];

/** The decision on an application: the one being prepared, or the one made final. */
function decisionOf(row: PlanApplication): CommitteeDecisionDto {
  const saved = row.decision as Decision | null;
  if (saved) return { applicationId: row.id, decision: saved.decision, failedRequirementIds: saved.failedRequirementIds, ...(saved.note ? { note: saved.note } : {}) };
  const decided = row.status === 'Qualified' || row.status === 'Not qualified' ? row.status : null;
  return { applicationId: row.id, decision: decided, failedRequirementIds: [] };
}

/**
 * Candidates of an election plan (G7, G8, G10–G12): members apply or suggest
 * someone, the Supervisory Committee approves or rejects each candidate and
 * sends the list to the Chair.
 */
@Injectable()
export class CandidatesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly plans: ElectionPlansService,
    private readonly people: PlanPeopleService,
    private readonly requirements: RequirementsService,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  // ── Reading ──────────────────────────────────────────────────────────

  async mine(): Promise<PlanApplicationDto[]> {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    await this.plans.settle();
    const rows = await this.db.planApplication.findMany({ where: { accountId: actor.id }, include: { plan: true }, orderBy: { submittedAt: 'desc' } });
    return this.views(rows, () => true);
  }

  /** Officers read every application; members the candidates, once the Chair published them. */
  async forPlan(planId: string): Promise<PlanApplicationDto[]> {
    const { row: plan, officer, actor } = await this.plans.visible(planId);
    if (!officer && !CANDIDATES_VISIBLE.includes(plan.status as ElectionPlanStatus)) return [];
    const rows = await this.db.planApplication.findMany({
      where: { planId, ...(officer ? {} : { status: 'Qualified' }) },
      orderBy: { submittedAt: 'asc' },
    });
    // CVs and criminal records are for whoever decides on them, and their owner.
    const decides = (await this.actors.can('governance.candidates.check')) || (await this.actors.can('governance.appeal.decide'));
    return this.views(
      rows.map((row) => ({ ...row, plan })),
      (row) => decides || row.accountId === actor.id,
      officer,
    );
  }

  /** What DCS checks by itself, for the signed-in member and the positions of a plan. */
  async checks(planId: string): Promise<RequirementCheck[]> {
    const { actor, row: plan } = await this.plans.visible(planId);
    const positions = positionsOf(plan);
    const needed = await this.needed(this.db, plan);
    const person = actsOn(actor, plan.cooperativeId) ? await this.people.find(await this.people.people(plan.cooperativeId), actor) : null;
    if (!person) throw RuleException.forbidden('Only active members of the cooperative can apply.');
    const automatic = new Map<string, { requirement: Requirement; positions: PlanPosition[] }>();
    for (const position of positions) {
      for (const item of needed(position)) {
        if (!isAutomatic(item.kind)) continue;
        const entry = automatic.get(item.id) ?? { requirement: item, positions: [] };
        if (item.mandatory) entry.positions.push(position);
        automatic.set(item.id, entry);
      }
    }
    if (!automatic.size) return [];
    const findings = await this.people.findings(person, actor);
    return [...automatic.values()].map(({ requirement, positions: asked }) => {
      const check = this.automaticCheck(requirement, findings, asked.length > 0);
      if (check.result !== 'fail' || asked.length === positions.length) return check;
      // It stops the member for some positions only: they may still apply for the others.
      return { ...check, result: 'pending' as const, reason: `${check.reason ?? ''} Needed for: ${asked.map((position) => position.title).join(', ')}.`.trim() };
    });
  }

  // ── Applying ─────────────────────────────────────────────────────────

  async apply(input: PlanApplicationInputDto, key: string | null) {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    const row = await this.plans.step(input.planId, actor, async (tx, plan) => {
      const repeated = key ? await tx.planApplication.findUnique({ where: { accountId_requestKey: { accountId: actor.id, requestKey: key } } }) : null;
      if (repeated?.planId === plan.id) return { ...repeated, plan };
      if (plan.status !== 'Applications Open' || reached(datesOf(plan).applicationDeadline, new Date())) {
        throw RuleException.unprocessable('Applications are closed for this election.');
      }
      const person = await this.people.find(await this.people.people(plan.cooperativeId, null, tx), actor, tx);
      if (!person) throw RuleException.forbidden('Only active members of the cooperative can apply.');
      const position = positionsOf(plan).find((item) => item.id === input.positionId);
      if (!position) throw RuleException.unprocessable('Choose a position.', { positionId: 'Required.' });
      if (await this.appliedFor(tx, plan.id, position.id, person.id)) {
        throw RuleException.unprocessable('You already applied for this position.', { positionId: 'Already applied.' });
      }
      const asked = (await this.needed(tx, plan))(position);
      const findings = asked.some((item) => isAutomatic(item.kind)) ? await this.people.findings(person, actor, tx) : null;
      const given = { ...input.documents, photo: input.photoFileId ?? undefined };
      const checks = asked.map((item): RequirementCheck => {
        if (isAutomatic(item.kind)) return this.automaticCheck(item, findings!, item.mandatory);
        return { requirementId: item.id, name: item.name, result: 'pending', ...(given[item.document!] ? {} : { reason: NOT_PROVIDED }) };
      });
      const failed = checks.find((check) => check.result === 'fail');
      if (failed) throw RuleException.unprocessable(`You cannot apply: ${failed.name}. ${failed.reason ?? ''}`.trim());
      const missing = asked.filter((item) => item.mandatory && item.document && !given[item.document]);
      if (missing.length) {
        throw RuleException.unprocessable(
          `Upload: ${missing.map((item) => item.name).join(', ')}.`,
          Object.fromEntries(missing.map((item) => [item.document!, 'Required.'])),
        );
      }
      const { documents, photo } = await this.attach(tx, actor, asked, given);
      const created = await tx.planApplication.create({
        data: {
          id: await nextRef(tx, 'APP', { pad: 4 }),
          planId: plan.id,
          positionId: position.id,
          accountId: actor.id,
          personId: person.id,
          person,
          documents,
          ...(photo ? { photo } : {}),
          checks,
          requestKey: key,
        },
      });
      await this.audit.log(
        actor,
        { action: `Applied as a candidate for ${position.title} (${plan.id})`, module: MODULE, recordId: created.id, cooperativeId: plan.cooperativeId },
        tx,
      );
      await this.plans.tell(
        tx,
        actor,
        plan,
        'governance.candidates.check',
        { title: `${person.name} applied for ${position.title}`, detail: `${plan.title}. Check the documents and decide once you are ready.` },
        '/governance/committee-review',
      );
      return { ...created, plan };
    });
    return { message: 'Application submitted.', application: (await this.views([row], () => true))[0]! };
  }

  /** The member's own application, until voting starts. */
  async withdraw(id: string, input: string) {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    const reason = needReason(input, 'withdraw');
    const found = await this.db.planApplication.findUnique({ where: { id }, select: { planId: true, accountId: true } });
    if (!found || found.accountId !== actor.id) throw RuleException.notFound('Application not found.');
    const row = await this.plans.step(found.planId, actor, async (tx, plan) => {
      if (reached(datesOf(plan).votingStart, new Date())) throw RuleException.conflict('Voting has started: you can no longer withdraw.');
      const application = await tx.planApplication.findUniqueOrThrow({ where: { id } });
      if (application.status === 'Withdrawn') throw RuleException.conflict('You already withdrew this application.');
      if (application.status === 'Not qualified') throw RuleException.conflict('This application was not accepted, so there is nothing to withdraw.');
      const updated = await tx.planApplication.update({ where: { id }, data: { status: 'Withdrawn', reason } });
      const position = positionsOf(plan).find((item) => item.id === application.positionId)?.title ?? '';
      await this.audit.log(
        actor,
        { action: `Withdrew the application for ${position} (${plan.id})`, module: MODULE, recordId: id, cooperativeId: plan.cooperativeId, detail: reason },
        tx,
      );
      await this.plans.tell(
        tx,
        actor,
        plan,
        'governance.candidates.check',
        { title: `${actor.name} withdrew as a candidate for ${position}`, detail: `${plan.title}. Reason: ${reason}` },
        '/governance/committee-review',
      );
      return { ...updated, plan };
    });
    return { message: 'Application withdrawn.', application: (await this.views([row], () => true))[0]! };
  }

  // ── Suggestions ──────────────────────────────────────────────────────

  async suggestions(planId: string): Promise<PlanSuggestionDto[]> {
    const { actor, row: plan } = await this.plans.visible(planId);
    const [rows, applications] = await Promise.all([
      this.db.planSuggestion.findMany({ where: { planId }, orderBy: { at: 'asc' } }),
      this.db.planApplication.findMany({ where: { planId, status: { not: 'Withdrawn' } }, select: { positionId: true, personId: true } }),
    ]);
    const applied = new Set(applications.map((row) => `${row.positionId}|${row.personId}`));
    const titles = new Map(positionsOf(plan).map((position) => [position.id, position.title]));
    const groups = new Map<string, PlanSuggestionDto>();
    for (const row of rows) {
      const key = `${row.positionId}|${row.personId}`;
      const entry = groups.get(key) ?? {
        planId,
        positionId: row.positionId,
        positionTitle: titles.get(row.positionId) ?? '',
        person: personOf(row),
        count: 0,
        mine: false,
        applied: applied.has(key),
      };
      entry.count++;
      entry.mine ||= row.accountId === actor.id;
      groups.set(key, entry);
    }
    return [...groups.values()].sort((a, b) => b.count - a.count);
  }

  /** One suggestion per position; it stays a suggestion until the person applies. */
  async suggest(planId: string, input: PlanSuggestDto, key: string | null) {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    return this.plans.step(planId, actor, async (tx, plan) => {
      const position = positionsOf(plan).find((item) => item.id === input.positionId);
      if (!position) throw RuleException.unprocessable('Choose a position.', { positionId: 'Required.' });
      const answer = async (person: PersonRef) => ({
        message: `You suggested ${person.name} for ${position.title}.`,
        positionTitle: position.title,
        person,
        count: await tx.planSuggestion.count({ where: { planId, positionId: position.id, personId: person.id } }),
      });
      const mine = await tx.planSuggestion.findUnique({
        where: { planId_positionId_accountId: { planId, positionId: position.id, accountId: actor.id } },
      });
      if (mine && key && mine.requestKey === key) return answer(personOf(mine));
      if (plan.status !== 'Applications Open') throw RuleException.conflict('Suggestions are open only while applications are open.');
      before(datesOf(plan).applicationDeadline, 'suggestions are closed');
      if (mine) throw RuleException.conflict('You already suggested someone for this position.');
      const members = await this.people.people(plan.cooperativeId, null, tx);
      const me = await this.people.find(members, actor, tx);
      if (!me) throw RuleException.forbidden('Only active members of the cooperative can suggest a candidate.');
      const person = members.find((item) => item.id === input.personId);
      if (!person) throw RuleException.unprocessable('Choose a member.', { personId: 'Required.' });
      if (person.id === me.id) throw RuleException.conflict('To stand yourself, apply as a candidate.', { personId: 'That is you.' });
      if (await this.appliedFor(tx, planId, position.id, me.id)) {
        throw RuleException.conflict('You applied for this position, so you cannot suggest for it.', { positionId: 'You applied for it.' });
      }
      await tx.planSuggestion.create({ data: { planId, positionId: position.id, personId: person.id, person, accountId: actor.id, requestKey: key } });
      await this.audit.log(
        actor,
        { action: `Suggested ${person.name} for ${position.title} (${planId})`, module: MODULE, recordId: planId, cooperativeId: plan.cooperativeId },
        tx,
      );
      await this.notices.toPerson(tx, plan.cooperativeId, person.name, {
        kind: 'update',
        about: planId,
        href: `/governance/elections/${planId}`,
        title: `You were suggested for ${position.title}`,
        detail: `A member suggested you in "${plan.title}". If you want to stand, apply before applications close.`,
      });
      return answer(person);
    });
  }

  // ── Supervisory Committee ────────────────────────────────────────────

  /** The positions with applications of the elections under way. */
  async reviews(): Promise<PositionReviewDto[]> {
    const actor = await this.actors.authorize('governance.candidates.check');
    await this.plans.settle();
    const rows = await this.db.planApplication.findMany({
      where: {
        status: { in: REVIEWED },
        plan: { ...scopeWhere(actor.scope), status: { in: PUBLISHED_STATUSES.filter((status) => status !== 'Results Published') } },
      },
      include: { plan: true },
      orderBy: { submittedAt: 'asc' },
    });
    const views = await this.views(rows, () => true, true);
    const reviews = new Map<string, PositionReviewDto>();
    rows.forEach((row, index) => {
      const key = `${row.planId}|${row.positionId}`;
      const view = views[index]!;
      const review = reviews.get(key) ?? {
        planId: row.planId,
        positionId: row.positionId,
        positionTitle: `${view.positionTitle} · ${row.plan.title}`,
        locked: row.plan.lockedPositions.includes(row.positionId),
        candidates: [],
        decisions: [],
      };
      review.candidates.push(view);
      review.decisions.push(decisionOf(row));
      reviews.set(key, review);
    });
    return [...reviews.values()];
  }

  /** Approves or rejects a candidate; it can change until the position is made final. */
  async decide(id: string, input: CommitteeDecisionDto) {
    const actor = await this.actors.authorize('governance.candidates.check');
    const { planId } = await this.find(id);
    const decision = await this.plans.step(planId, actor, async (tx, plan) => {
      const row = await tx.planApplication.findUniqueOrThrow({ where: { id } });
      if (plan.lockedPositions.includes(row.positionId)) throw RuleException.conflict("This position's decisions are final.");
      if (!REVIEWING.includes(plan.status as ElectionPlanStatus)) throw RuleException.conflict('The candidate review of this election is over.');
      before(datesOf(plan).verificationDeadline, 'the candidate review is closed');
      if (!REVIEWED.includes(row.status as ApplicationStatus)) throw RuleException.conflict('This application was withdrawn.');
      if (row.accountId === actor.id) throw RuleException.forbidden('You cannot decide on your own application: another member of the Committee does.');
      const known = new Set(checksOf(row).map((check) => check.requirementId));
      const failed = input.failedRequirementIds.filter((item) => known.has(item));
      const note = input.note ?? '';
      if (input.decision === 'Not qualified' && !failed.length && note.length < 5) {
        throw RuleException.unprocessable('Tick the requirements not met, or write the reason for the member.', { failed: 'Required.' });
      }
      const next: Decision | null = input.decision && {
        decision: input.decision,
        failedRequirementIds: input.decision === 'Not qualified' ? failed : [],
        note,
        by: actor.name,
        at: new Date().toISOString(),
      };
      const saved = await tx.planApplication.update({ where: { id }, data: { decision: next ?? Prisma.DbNull } });
      const { name } = personOf(row);
      await this.audit.log(
        actor,
        {
          action: next ? `Decided on ${name}: ${next.decision}` : `Took back the decision on ${name}`,
          module: MODULE,
          recordId: id,
          cooperativeId: plan.cooperativeId,
          detail: note,
        },
        tx,
      );
      return decisionOf(saved);
    });
    return { message: 'Decision saved.', decision };
  }

  /** Makes the decisions of a position final and tells each member, with the reason. */
  async submit(planId: string, positionId: string) {
    const actor = await this.actors.authorize('governance.candidates.check');
    const { plan, results } = await this.plans.step(planId, actor, async (tx, row) => {
      const position = positionsOf(row).find((item) => item.id === positionId);
      if (!position) throw RuleException.unprocessable('Choose a position.', { positionId: 'Required.' });
      if (row.lockedPositions.includes(positionId)) throw RuleException.conflict("This position's decisions are already final.");
      if (row.status === 'Applications Open') throw RuleException.unprocessable('Wait until applications close: more members may still apply.');
      if (row.status !== 'Applications Closed') throw RuleException.conflict('The candidate review of this election is over.');
      before(datesOf(row).verificationDeadline, 'the candidate review is closed');
      const applications = await tx.planApplication.findMany({ where: { planId, positionId, status: { in: REVIEWED } } });
      const left = applications.filter((item) => !decisionOf(item).decision).length;
      if (left) throw RuleException.unprocessable(`Decide every candidate first (${left} left).`);
      const accepted = applications.filter((item) => decisionOf(item).decision === 'Qualified').length;
      if (position.maxCandidates != null && accepted > position.maxCandidates) {
        throw RuleException.unprocessable(`The plan allows at most ${position.maxCandidates} candidates for ${position.title}; ${accepted} are approved.`);
      }
      const told = [];
      for (const item of applications) told.push(await this.finalise(tx, row, position, item));
      await tx.electionPlan.update({ where: { id: planId }, data: { lockedPositions: { push: positionId }, updatedBy: actor.name } });
      await this.audit.log(
        actor,
        {
          action: `Made the decisions for ${position.title} final: ${accepted} of ${applications.length} accepted`,
          module: MODULE,
          recordId: planId,
          cooperativeId: row.cooperativeId,
        },
        tx,
      );
      return { plan: row, results: told };
    });
    for (const { name, title, detail, href } of results) {
      void this.notifier
        .people(plan.cooperativeId, { names: [name] }, { subject: `${title}: ${plan.title}`, lines: [detail], action: { label: 'Open in DCS', path: href } })
        .catch((error: unknown) => this.plans.failed(error));
    }
    return { message: 'Decisions are final. Each member was told.', locked: true };
  }

  /** Every position is final: asks the Chair to publish the candidates. */
  async confirm(planId: string) {
    const actor = await this.actors.authorize('governance.candidates.check');
    await this.plans.step(planId, actor, async (tx, plan) => {
      if (plan.status !== 'Applications Closed') throw RuleException.conflict('The candidates can be confirmed once applications are closed.');
      before(datesOf(plan).votingStart, 'voting should already have started');
      const applied = await tx.planApplication.findMany({ where: { planId, status: { in: REVIEWED } }, select: { positionId: true }, distinct: ['positionId'] });
      const open = positionsOf(plan).filter((position) => applied.some((row) => row.positionId === position.id) && !plan.lockedPositions.includes(position.id));
      if (open.length) throw RuleException.conflict(`Make the decisions of every position final first: ${open.map((position) => position.title).join(', ')}.`);
      await this.plans.move(tx, actor, plan, 'Candidates confirmed', 'Confirmed the candidates and asked the Chairperson to publish them');
      await this.plans.tell(tx, actor, plan, 'governance.candidates.submit', {
        title: `Publish the candidates: ${plan.title}`,
        detail: 'The Supervisory Committee confirmed the candidates. Publish them for voting day.',
      });
    });
    return this.plans.saved(planId, 'Candidates confirmed. The Chairperson is asked to publish them.');
  }

  /** Applies the decision on one application and tells the member. */
  private async finalise(tx: Tx, plan: ElectionPlan, position: PlanPosition, row: PlanApplication) {
    const { decision, failedRequirementIds, note } = decisionOf(row);
    const qualified = decision === 'Qualified';
    const checks = checksOf(row).map((check): RequirementCheck => {
      if (failedRequirementIds.includes(check.requirementId)) return { ...check, result: 'fail' };
      return qualified && check.result === 'pending' && check.reason !== NOT_PROVIDED ? { ...check, result: 'pass' } : check;
    });
    const failed = checks.filter((check) => failedRequirementIds.includes(check.requirementId)).map((check) => check.name);
    const reason = qualified ? '' : [note, failed.length ? `Not met: ${failed.join(', ')}.` : ''].filter(Boolean).join(' ') || 'Not qualified.';
    await tx.planApplication.update({ where: { id: row.id }, data: { status: decision!, reason, checks } });
    const notice = {
      title: qualified ? `You are a candidate for ${position.title}` : `You are not a candidate for ${position.title}`,
      detail: qualified
        ? `The Supervisory Committee accepted your application in "${plan.title}". The Chairperson publishes the candidates before voting day.`
        : `The Supervisory Committee did not accept your application in "${plan.title}". ${reason} You can appeal before voting starts.`,
      href: '/governance/candidacies',
    };
    const { name } = personOf(row);
    await this.notices.toPerson(tx, plan.cooperativeId, name, { kind: 'update', about: row.id, ...notice });
    return { name, ...notice };
  }

  // ── Shared ───────────────────────────────────────────────────────────

  /** An application with its plan; 404 when there is none. */
  async find(id: string) {
    const row = await this.db.planApplication.findUnique({ where: { id }, include: { plan: true } });
    if (!row) throw RuleException.notFound('Application not found.');
    return row;
  }

  private async views(
    rows: (PlanApplication & { plan: ElectionPlan })[],
    /** Whether the reader sees the documents of an application. */
    opens: (row: PlanApplication) => boolean,
    officer = false,
  ): Promise<PlanApplicationDto[]> {
    const counts = rows.length
      ? await this.db.planSuggestion.groupBy({
          by: ['planId', 'positionId', 'personId'],
          where: { planId: { in: [...new Set(rows.map((row) => row.planId))] } },
          _count: { _all: true },
        })
      : [];
    const suggested = new Map(counts.map((row) => [`${row.planId}|${row.positionId}|${row.personId}`, row._count._all]));
    return rows.map((row) => {
      const open = opens(row);
      const counted = row.plan.status === 'Results Published' || (officer && row.plan.status === 'Results requested');
      return {
        id: row.id,
        planId: row.planId,
        planTitle: row.plan.title,
        positionId: row.positionId,
        positionTitle: positionsOf(row.plan).find((position) => position.id === row.positionId)?.title ?? '',
        candidate: personOf(row),
        photo: row.photo ? planFiles([row.photo])[0]! : null,
        documents: open ? planFiles(row.documents) : [],
        checks: open || officer ? checksOf(row) : [],
        status: row.status as ApplicationStatus,
        ...(row.reason && (open || officer) ? { reason: row.reason } : {}),
        submittedAt: iso(row.submittedAt),
        outcome: counted ? (row.outcome as PlanApplicationDto['outcome']) : null,
        suggestions: suggested.get(`${row.planId}|${row.positionId}|${row.personId}`) ?? 0,
      };
    });
  }

  private async appliedFor(db: Db, planId: string, positionId: string, personId: string) {
    return (await db.planApplication.count({ where: { planId, positionId, personId, status: { not: 'Withdrawn' } } })) > 0;
  }

  /** The requirements of each position, in the version the plan was made with. */
  private async needed(db: Db, plan: ElectionPlan) {
    const sets = (await this.requirements.sets(plan.requirementsVersion, db)) ?? [];
    return (position: PlanPosition) => requirementsFor(sets, position);
  }

  private automaticCheck(requirement: Requirement, findings: Record<AutomaticKind, Finding>, mandatory: boolean): RequirementCheck {
    const { ok, reason } = findings[requirement.kind as AutomaticKind];
    // An optional requirement never stops a candidate: the Committee reads it.
    return { requirementId: requirement.id, name: requirement.name, result: ok ? 'pass' : mandatory ? 'fail' : 'pending', ...(ok ? {} : { reason }) };
  }

  /** The uploaded documents the position asks for, named after their requirement. */
  private async attach(tx: Tx, actor: Actor, asked: Requirement[], given: Partial<Record<NonNullable<Requirement['document']>, string | undefined>>) {
    const wanted = asked.flatMap((item) => {
      const id = item.document && given[item.document];
      return id ? [{ id, docType: item.name, photo: item.document === 'photo' }] : [];
    });
    const saved = await this.files.attach(tx, actor, { keep: [], added: [...new Set(wanted.map((item) => item.id))] });
    const refs = new Map(saved.map((ref) => [ref.id, ref]));
    const named = (photo: boolean) => wanted.filter((item) => item.photo === photo).map((item) => ({ ...refs.get(item.id)!, docType: item.docType }));
    const photo = named(true)[0] ?? null;
    if (photo && !photo.mime.startsWith('image/')) throw RuleException.unprocessable('The photo must be a picture (JPG or PNG).', { photo: 'Not a picture.' });
    return { documents: named(false), photo };
  }
}
