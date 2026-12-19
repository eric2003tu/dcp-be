import { Injectable, Logger } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import type { NoticeInput } from '../accounts/accounts.service.js';
import { AuditService } from '../audit/audit.service.js';
import { actsOn, capacity, inScope, scopeWhere, type Actor } from '../common/actor.js';
import { day, iso, toDay } from '../common/dates.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import type { ElectionPlan, Prisma } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import type { ElectionPlanDto, ElectionPlanInputDto } from './dto/election-plan.dto.js';
import { PlanPeopleService } from './plan-people.service.js';
import { RequirementsService } from './requirements.service.js';
import {
  CALENDAR_STATUSES,
  dueMoves,
  PLAN_DATE_ORDER,
  planProblems,
  PUBLISHED_STATUSES,
  reached,
  WITH_COMMITTEE,
  type ElectionPlanStatus,
  type PlanDates,
  type PlanPosition,
} from './plan-rules.js';

export const MODULE = 'Governance';
/** Who may read election plans: everyone who plans, checks, stands or votes. */
export const READ_PLANS = ['governance.election.view', 'governance.vote.cast', 'governance.candidates.nominate'] as const;
/** What single members did (votes, answers): kept in the system log, not in the history of the plan. */
const MEMBER_EVENT = /^(Voted|Answered|Suggested)\b/;

export const datesOf = (plan: Pick<ElectionPlan, 'dates'>) => plan.dates as PlanDates;
export const positionsOf = (plan: Pick<ElectionPlan, 'positions'>) => plan.positions as PlanPosition[];
export const planPage = (id: string) => `/governance/elections/${id}`;

/** An instant of the plan as its members read it, e.g. "25 Jan 2027, 08:00". */
export const inZone = (value: string, zone: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

/** Refuses a step whose deadline has passed, on the server's clock. */
export function before(date: string, what: string, now = new Date()) {
  if (reached(date, now)) throw RuleException.conflict(`The deadline has passed: ${what}.`);
}

/** A reason of five characters or more. */
export function needReason(reason: string, what: string) {
  if (reason.trim().length < 5) throw RuleException.unprocessable(`Give the reason to ${what} (5 characters or more).`, { reason: 'Required.' });
  return reason.trim();
}

/** The editable part of a plan, as the form sends it. */
export const inputOf = (row: ElectionPlan): ElectionPlanInputDto => ({
  title: row.title,
  description: row.description,
  cooperativeId: row.cooperativeId,
  venue: row.venue,
  zone: row.zone,
  positions: positionsOf(row),
  dates: datesOf(row),
  boardMemberIds: row.boardMemberIds,
  quorumRule: row.quorumRule,
  snapshotDate: day(row.snapshotDate),
  instructions: row.instructions,
  allowAbstain: row.allowAbstain,
  nominationsEnabled: row.nominationsEnabled,
  requirementsVersion: row.requirementsVersion,
});

/** Whoever is neither a plain member nor an employee reads every plan; they read the published ones. */
const isOfficer = (actor: Pick<Actor, 'group'>) => actor.group !== 'Members' && actor.group !== 'Cooperative staff';

/**
 * Election plans (governance flow, G1–G4 and G13): the Secretary plans, the
 * Supervisory Committee verifies, the Chair approves and publishes; the dates
 * of the plan open and close the rest.
 */
@Injectable()
export class ElectionPlansService {
  private readonly logger = new Logger(ElectionPlansService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly people: PlanPeopleService,
    private readonly requirements: RequirementsService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  // ── Reading ──────────────────────────────────────────────────────────

  async list(): Promise<ElectionPlanDto[]> {
    const actor = await this.actors.authorize(...READ_PLANS);
    await this.settle();
    const rows = await this.db.electionPlan.findMany({
      where: { ...scopeWhere(actor.scope), ...(isOfficer(actor) ? {} : { status: { in: [...PUBLISHED_STATUSES] } }) },
      orderBy: { createdAt: 'desc' },
    });
    return this.views(rows, actor);
  }

  async get(id: string): Promise<ElectionPlanDto> {
    const { actor, row } = await this.visible(id);
    return (await this.views([row], actor))[0]!;
  }

  /** A plan the signed-in person may read, as its calendar left it. */
  async visible(id: string) {
    const actor = await this.actors.authorize(...READ_PLANS);
    await this.settle(id);
    const row = await this.db.electionPlan.findUnique({ where: { id } });
    const officer = isOfficer(actor);
    if (!row || !inScope(actor.scope, row.cooperativeId) || (!officer && !PUBLISHED_STATUSES.includes(row.status as ElectionPlanStatus))) {
      throw RuleException.notFound('Election plan not found.');
    }
    return { actor, row, officer };
  }

  /** The people of one's own cooperative, or of the cooperative of a plan one may read. */
  async candidatesForBoard(planId: string) {
    if (planId) {
      const { row } = await this.visible(planId);
      return this.people.people(row.cooperativeId);
    }
    const actor = await this.actors.authorize(...READ_PLANS);
    return this.people.people(actor.cooperativeId);
  }

  private async views(rows: ElectionPlan[], actor: Actor): Promise<ElectionPlanDto[]> {
    const officer = isOfficer(actor);
    const [cooperatives, history] = await Promise.all([
      this.db.cooperative.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.cooperativeId))] } }, select: { id: true, name: true } }),
      officer
        ? this.audit.historyFor(rows.map((row) => row.id), actor.scope, (event) => !MEMBER_EVENT.test(event.action))
        : Promise.resolve<Awaited<ReturnType<AuditService['historyFor']>>>({}),
    ]);
    const names = new Map(cooperatives.map((cooperative) => [cooperative.id, cooperative.name]));
    return rows.map((row) => ({
      ...inputOf(row),
      id: row.id,
      cooperativeName: names.get(row.cooperativeId) ?? '',
      status: row.status as ElectionPlanStatus,
      version: row.version,
      createdBy: row.createdBy,
      updatedAt: iso(row.updatedAt),
      statusDates: row.statusDates as Record<string, string>,
      ...(row.invitationMessage ? { invitationMessage: row.invitationMessage } : {}),
      // How the plan was prepared concerns the officers only.
      ...(officer && row.revertReason ? { revertReason: row.revertReason } : {}),
      previous: officer ? (row.previous as ElectionPlanInputDto | null) : null,
      audit: (history[row.id] ?? [])
        .map((event) => ({
          at: event.at,
          actor: event.actor,
          role: event.role ?? 'Election calendar',
          action: event.action,
          ...(event.detail ? { reason: event.detail } : {}),
        }))
        .reverse(),
    }));
  }

  // ── Preparing the plan ───────────────────────────────────────────────

  async create(input: ElectionPlanInputDto) {
    const actor = await this.actors.authorize('governance.election.plan');
    if (!actor.cooperativeId || !(await this.isSecretary())) throw RuleException.forbidden('Only the BOD Secretary starts an election plan.');
    await this.check(input, actor.cooperativeId);
    const id = await this.db.$transaction(async (tx) => {
      const ref = await nextRef(tx, 'EP');
      await tx.electionPlan.create({
        data: {
          ...this.columns(input),
          id: ref,
          cooperativeId: actor.cooperativeId,
          createdBy: actor.name,
          updatedBy: actor.name,
          statusDates: { Planning: new Date().toISOString() },
        },
      });
      await this.log(tx, actor, { id: ref, cooperativeId: actor.cooperativeId }, 'Created the plan');
      return ref;
    });
    return this.saved(id, 'Draft saved.');
  }

  /** The Secretary changes a draft; the Supervisory Committee changes the plan while it verifies it. */
  async update(id: string, input: ElectionPlanInputDto) {
    const actor = await this.actors.authorize('governance.election.plan', 'governance.election.verify');
    const [secretary, committee] = [await this.isSecretary(), this.isCommittee()];
    await this.step(id, actor, async (tx, row) => {
      const status = row.status as ElectionPlanStatus;
      const withCommittee = WITH_COMMITTEE.includes(status);
      if (status !== 'Planning' && !withCommittee) throw RuleException.conflict('This plan is with the Chairperson or published: it cannot be changed.');
      if (!(withCommittee ? committee : secretary)) {
        throw secretary || committee
          ? RuleException.conflict(withCommittee ? 'The plan is with the Supervisory Committee.' : 'The Secretary is still preparing this plan.')
          : RuleException.forbidden('Only the BOD Secretary and the Supervisory Committee prepare election plans.');
      }
      await this.check(input, row.cooperativeId);
      await tx.electionPlan.update({ where: { id }, data: { ...this.columns(input), updatedBy: actor.name } });
      await this.log(tx, actor, row, 'Saved the plan');
    });
    return this.saved(id, 'Plan saved.');
  }

  /** Secretary: the draft goes to the Supervisory Committee. */
  async send(id: string) {
    const actor = await this.actors.authorize('governance.election.plan');
    if (!(await this.isSecretary())) throw RuleException.forbidden('Only the BOD Secretary sends an election plan.');
    await this.step(id, actor, async (tx, row) => {
      if (row.status !== 'Planning') throw RuleException.conflict('This plan was already sent.');
      this.complete(row, 'sending it');
      await this.move(tx, actor, row, 'Committee review', 'Sent to the Supervisory Committee');
      await this.tell(tx, actor, row, 'governance.election.verify', {
        title: `Verify the election plan: ${row.title}`,
        detail: `${actor.name} sent the plan. Check the positions, the dates and the requirements, then forward it to the Chairperson.`,
      });
    });
    return this.saved(id, 'Sent to the Supervisory Committee.');
  }

  /** Supervisory Committee: the plan is verified and goes to the Chair. */
  async forward(id: string) {
    const actor = await this.actors.authorize('governance.election.verify');
    await this.step(id, actor, async (tx, row) => {
      if (!WITH_COMMITTEE.includes(row.status as ElectionPlanStatus)) {
        throw RuleException.conflict('Only a plan waiting for the Supervisory Committee can be forwarded.');
      }
      this.complete(row, 'forwarding it');
      const again = row.status === 'Reverted';
      await this.move(tx, actor, row, 'Pending', 'Verified the criteria and forwarded to the Chairperson', '', {
        version: row.version + (again ? 1 : 0),
        revertReason: '',
        // The Chair compares with what they saw last time.
        ...(row.seen ? { previous: row.seen } : {}),
        seen: inputOf(row) as Prisma.InputJsonValue,
      });
      await this.tell(tx, actor, row, 'governance.election.approve', {
        title: `Approve the election plan: ${row.title}`,
        detail: `The Supervisory Committee verified the plan${again ? ' again after your remarks' : ''}. Approve it, or send it back with a reason.`,
      });
    });
    return this.saved(id, 'Forwarded to the Chairperson.');
  }

  // ── Chairperson ──────────────────────────────────────────────────────

  async approve(id: string) {
    const actor = await this.actors.authorize('governance.election.approve');
    await this.step(id, actor, async (tx, row) => {
      if (row.status !== 'Pending') throw RuleException.conflict('Only a plan waiting for approval can be approved.');
      before(datesOf(row).applicationDeadline, 'the application deadline is over, send the plan back to change its dates');
      await this.move(tx, actor, row, 'Approved', `Approved the plan${capacity(actor)}`);
    });
    return this.saved(id, 'Plan approved. Publish it to invite the members.');
  }

  /** Back to the Supervisory Committee, who updates the plan and forwards it again. */
  async revert(id: string, input: string) {
    const actor = await this.actors.authorize('governance.election.approve');
    const reason = needReason(input, 'send the plan back');
    await this.step(id, actor, async (tx, row) => {
      if (row.status !== 'Pending' && row.status !== 'Approved') {
        throw RuleException.conflict('Only a plan that is not yet published can be sent back.');
      }
      await this.move(tx, actor, row, 'Reverted', `Sent the plan back to the Supervisory Committee${capacity(actor)}`, reason, { revertReason: reason });
      await this.tell(tx, actor, row, 'governance.election.verify', { title: `Election plan sent back: ${row.title}`, detail: reason });
    });
    return this.saved(id, 'Plan sent back to the Supervisory Committee.');
  }

  /** Publishes the approved plan: every member is invited to apply or suggest candidates. */
  async publish(id: string, message: string) {
    const actor = await this.actors.authorize('governance.election.approve');
    const plan = await this.step(id, actor, async (tx, row) => {
      if (row.status !== 'Approved') throw RuleException.conflict('Only an approved plan can be published.');
      const { applicationDeadline } = datesOf(row);
      before(applicationDeadline, 'the application deadline is over, send the plan back to change its dates');
      await this.move(tx, actor, row, 'Invited', `Published the plan and invited the members${capacity(actor)}`, '', { invitationMessage: message });
      await this.tell(tx, actor, row, 'governance.vote.cast', {
        title: `Election: ${row.title}`,
        detail: `${message} Apply or suggest a member before ${inZone(applicationDeadline, row.zone)}.`,
      });
      return row;
    });
    // Invitations dated today or before open the applications at once.
    await this.settle(id, { quiet: true });
    void this.invite(plan, message).catch((error) => this.failed(error));
    return this.saved(id, 'Published. Members can apply and suggest candidates.');
  }

  /** Publishes the candidates the Supervisory Committee confirmed, for voting day. */
  async publishCandidates(id: string) {
    const actor = await this.actors.authorize('governance.candidates.submit');
    const plan = await this.step(id, actor, async (tx, row) => {
      if (row.status !== 'Candidates confirmed') throw RuleException.conflict('The Supervisory Committee has not confirmed the candidates yet.');
      before(datesOf(row).votingStart, 'voting should already have started');
      await this.move(tx, actor, row, 'Candidates published', `Published the candidates for voting day${capacity(actor)}`);
      await this.tell(tx, actor, row, 'governance.vote.cast', {
        title: `The candidates are known: ${row.title}`,
        detail: `See who stands for each position. Voting opens on ${inZone(datesOf(row).votingStart, row.zone)}.`,
      });
      return row;
    });
    const dates = datesOf(plan);
    void this.email(plan, {
      subject: `The candidates are known: ${plan.title}`,
      lines: [
        `The candidates of "${plan.title}" are published.`,
        `Voting is open from ${inZone(dates.votingStart, plan.zone)} to ${inZone(dates.votingEnd, plan.zone)}.`,
      ],
      action: { label: 'See the candidates', path: `${planPage(plan.id)}/candidates` },
    }).catch((error) => this.failed(error));
    return this.saved(id, 'Candidates published for voting day.');
  }

  // ── Shared with the other steps of the flow ──────────────────────────

  /** Runs a step on a plan of the actor's cooperatives: its calendar settled, its row locked. */
  async step<T>(id: string, actor: Actor, work: (tx: Tx, row: ElectionPlan) => Promise<T>): Promise<T> {
    await this.settle(id);
    return this.db.$transaction(async (tx) => {
      const found = await lockRow(tx, 'ElectionPlan', id);
      const row = found ? await tx.electionPlan.findUnique({ where: { id } }) : null;
      if (!row || !actsOn(actor, row.cooperativeId)) throw RuleException.notFound('Election plan not found.');
      return work(tx, row);
    });
  }

  /** Moves a plan to a status, with the instant and the audit entry. */
  async move(
    tx: Tx,
    actor: Actor,
    row: ElectionPlan,
    status: ElectionPlanStatus,
    action: string,
    reason = '',
    data: Prisma.ElectionPlanUpdateInput = {},
  ) {
    await tx.electionPlan.update({
      where: { id: row.id },
      data: { ...data, status, updatedBy: actor.name, statusDates: { ...(row.statusDates as object), [status]: new Date().toISOString() } },
    });
    await this.log(tx, actor, row, action, reason);
  }

  /** The answer of a step: its message and the plan as it is now. */
  async saved(id: string, message: string) {
    return { message, plan: await this.get(id) };
  }

  /** A notice to everyone of the cooperative who takes the next step. */
  tell(tx: Tx, actor: Pick<Actor, 'name'> | null, row: ElectionPlan, permission: string, notice: Pick<NoticeInput, 'title' | 'detail'>, href = planPage(row.id)) {
    return this.notices.toHolders(
      tx,
      row.cooperativeId,
      permission,
      { kind: 'update', about: row.id, href, ...notice },
      actor ? { except: actor.name } : {},
    );
  }

  /** The same email to everyone on the voters list who has an account. */
  async email(plan: ElectionPlan, email: Parameters<Notifier['people']>[2]) {
    const voters = await this.people.voters(plan);
    await this.notifier.people(plan.cooperativeId, { names: voters.map((voter) => voter.name) }, email);
  }

  failed(error: unknown) {
    this.logger.warn(`Could not email the members: ${error instanceof Error ? error.message : String(error)}`);
  }

  // ── The calendar ─────────────────────────────────────────────────────

  /**
   * Moves plans on when their dates are reached: applications open and close,
   * voting opens and closes. Runs every minute and before every read and step,
   * so a late vote is refused even between ticks.
   */
  async settle(onlyId?: string, { now = new Date(), quiet = false } = {}): Promise<number> {
    const rows = await this.db.electionPlan.findMany({
      where: { status: { in: CALENDAR_STATUSES }, ...(onlyId ? { id: onlyId } : {}) },
      select: { id: true, status: true, dates: true },
    });
    let moved = 0;
    for (const row of rows) {
      if (!dueMoves(row.status as ElectionPlanStatus, datesOf(row), now).length) continue;
      try {
        moved += await this.moveOn(row.id, now, quiet);
      } catch (error) {
        this.logger.warn(`Could not move ${row.id} on: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return moved;
  }

  private async moveOn(id: string, now: Date, quiet: boolean): Promise<number> {
    const opened: ElectionPlan[] = [];
    const count = await this.db.$transaction(async (tx) => {
      await lockRow(tx, 'ElectionPlan', id);
      const row = await tx.electionPlan.findUnique({ where: { id } });
      if (!row) return 0;
      const moves = dueMoves(row.status as ElectionPlanStatus, datesOf(row), now);
      const reachedAt = { ...(row.statusDates as Record<string, string>) };
      let since = Date.parse(reachedAt[row.status] ?? '') || 0;
      for (const move of moves) {
        // The planned instant, unless the plan got there later (published after its invitation date).
        since = Math.max(since, Date.parse(move.at));
        reachedAt[move.to] = new Date(since).toISOString();
        const voters = move.to === 'Voting Open' ? await this.people.people(row.cooperativeId, row.snapshotDate, tx) : null;
        await tx.electionPlan.update({
          where: { id },
          data: { status: move.to, statusDates: reachedAt, updatedBy: 'DCS', ...(voters ? { voters: voters as Prisma.InputJsonValue } : {}) },
        });
        await this.audit.record({ actor: 'DCS', action: move.action, module: MODULE, recordId: id, cooperativeId: row.cooperativeId }, tx);
      }
      const last = moves.at(-1);
      if (last && !quiet) await this.announce(tx, row, last.to);
      if (last?.to === 'Voting Open') opened.push(row);
      return moves.length;
    });
    for (const plan of opened) {
      const { votingEnd } = datesOf(plan);
      void this.email(plan, {
        subject: `Voting is open: ${plan.title}`,
        lines: [`Voting is open in "${plan.title}" until ${inZone(votingEnd, plan.zone)}.`, 'You vote once for each position. Your vote is secret.'],
        action: { label: 'Vote in DCS', path: `${planPage(plan.id)}/vote` },
      }).catch((error) => this.failed(error));
    }
    return count;
  }

  /** Tells whoever acts next that a date of the calendar was reached. */
  private async announce(tx: Tx, row: ElectionPlan, status: ElectionPlanStatus) {
    const dates = datesOf(row);
    switch (status) {
      case 'Applications Open':
        return this.tell(tx, null, row, 'governance.candidates.nominate', {
          title: `Applications are open: ${row.title}`,
          detail: `Apply or suggest a member before ${inZone(dates.applicationDeadline, row.zone)}.`,
        });
      case 'Applications Closed':
        return this.tell(
          tx,
          null,
          row,
          'governance.candidates.check',
          {
            title: `Review the candidates: ${row.title}`,
            detail: `Applications are closed. Decide on every candidate before ${inZone(dates.verificationDeadline, row.zone)}.`,
          },
          '/governance/committee-review',
        );
      case 'Voting Open':
        return this.tell(
          tx,
          null,
          row,
          'governance.vote.cast',
          { title: `Voting is open: ${row.title}`, detail: `You can vote until ${inZone(dates.votingEnd, row.zone)}.` },
          `${planPage(row.id)}/vote`,
        );
      default:
        return this.tell(
          tx,
          null,
          row,
          'governance.results.verify',
          { title: `Check the count: ${row.title}`, detail: 'Voting is closed. Check the count and send the results to the Chairperson.' },
          `${planPage(row.id)}/tally`,
        );
    }
  }

  // ── Rules ────────────────────────────────────────────────────────────

  /** The BOD Secretary: the only one who plans and who prepares candidates. */
  private isSecretary() {
    return this.actors.can('governance.candidates.prepare');
  }

  private isCommittee() {
    return this.actors.levelOf('governance.election.verify') !== null;
  }

  /** What even a draft needs: a title, a requirements version that exists and board members of the cooperative. */
  private async check(input: ElectionPlanInputDto, cooperativeId: string) {
    const [sets, people] = await Promise.all([
      this.requirements.sets(input.requirementsVersion),
      input.boardMemberIds.length ? this.people.people(cooperativeId) : [],
    ]);
    const known = new Set(people.map((person) => person.id));
    assertFields({
      ...(input.title.length < 3 ? { title: 'Give the plan a title.' } : {}),
      ...(sets ? {} : { requirementsVersion: 'Choose a requirements version.' }),
      ...(input.boardMemberIds.every((id) => known.has(id)) ? {} : { boardMemberIds: 'Choose members of the cooperative.' }),
    });
  }

  /** Every field and date is right, and the invitation is still ahead. */
  private complete(row: ElectionPlan, what: string) {
    const problems = planProblems(inputOf(row));
    if (Object.keys(problems).length) throw RuleException.unprocessable(`Fix the plan before ${what}.`, problems);
    before(datesOf(row).invitation, 'the invitation date is over, change the dates first');
  }

  private columns(input: ElectionPlanInputDto) {
    const { snapshotDate, cooperativeId: _own, ...plan } = input;
    return { ...plan, snapshotDate: snapshotDate ? toDay(snapshotDate) : null };
  }

  private log(tx: Tx, actor: Actor, row: Pick<ElectionPlan, 'id' | 'cooperativeId'>, action: string, detail = '') {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }

  private async invite(plan: ElectionPlan, message: string) {
    const dates = datesOf(plan);
    const label = ({ key, label: name }: (typeof PLAN_DATE_ORDER)[number]) =>
      `${name}: ${key === 'electionDate' ? dates[key].slice(0, 10) : inZone(dates[key], plan.zone)}`;
    await this.email(plan, {
      subject: `Election: ${plan.title}`,
      lines: [
        message,
        `Positions: ${positionsOf(plan).map((position) => position.title).join(', ')}.`,
        ...PLAN_DATE_ORDER.filter(({ key }) => key !== 'verificationDeadline').map(label),
        `Venue: ${plan.venue}.`,
      ],
      action: { label: 'Open the election in DCS', path: planPage(plan.id) },
    });
  }
}
