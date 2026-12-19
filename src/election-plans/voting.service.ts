import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { actsOn } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import type { ElectionPlan, PlanInvitation } from '../generated/prisma/client.js';
import { reference } from '../governance/election-rules.js';
import type { AnswerInvitationDto, InvitationSummaryDto, MyInvitationDto } from './dto/election-plan.dto.js';
import type { PlanBallotDto, PlanResultsDto, PlanVoteDto, PlanVoteReceiptDto, VotingTallyDto } from './dto/plan-voting.dto.js';
import { personOf, photoUrl } from './candidates.service.js';
import { before, datesOf, ElectionPlansService, MODULE, needReason, planPage, positionsOf } from './election-plans.service.js';
import { PlanPeopleService } from './plan-people.service.js';
import { CANDIDATES_VISIBLE, COUNTABLE, outcomes, quorumRequired, reached, type ElectionPlanStatus, type Outcome } from './plan-rules.js';

const statusOf = (plan: ElectionPlan) => plan.status as ElectionPlanStatus;

/**
 * Voting on an election plan (G5, G14–G17): the answers to the invitation, a
 * secret ballot per position, the count and the results. Who voted is kept
 * apart from the votes, so nothing links a member to a choice.
 */
@Injectable()
export class VotingService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly plans: ElectionPlansService,
    private readonly people: PlanPeopleService,
  ) {}

  // ── Invitations ──────────────────────────────────────────────────────

  async myInvitation(planId: string): Promise<MyInvitationDto> {
    const { actor } = await this.plans.visible(planId);
    const row = await this.db.planInvitation.findUnique({ where: { planId_accountId: { planId, accountId: actor.id } } });
    return this.invitation(planId, row);
  }

  /** The first answer stays: a second attempt returns it. */
  async answer(planId: string, input: AnswerInvitationDto): Promise<MyInvitationDto> {
    const actor = await this.actors.authorize('governance.vote.cast');
    const row = await this.plans.step(planId, actor, async (tx, plan) => {
      const existing = await tx.planInvitation.findUnique({ where: { planId_accountId: { planId, accountId: actor.id } } });
      if (existing) return existing;
      const { status } = plan;
      if (!plan.invitationMessage) throw RuleException.notFound('Election plan not found.');
      if (COUNTABLE.includes(status as ElectionPlanStatus) || reached(datesOf(plan).votingStart, new Date())) {
        throw RuleException.conflict('Voting has started: the invitation can no longer be answered.');
      }
      const declined = input.answer === 'Declined';
      const reason = declined ? needReason(input.reason, 'decline') : '';
      if (!(await this.people.find(await this.people.voters(plan, tx), actor, tx))) {
        throw RuleException.forbidden('You are not on the voters list of this election.');
      }
      const saved = await tx.planInvitation.create({ data: { reference: reference('INV'), planId, accountId: actor.id, answer: input.answer, reason } });
      await this.audit.log(
        actor,
        { action: `Answered the invitation of ${planId}: ${input.answer}`, module: MODULE, recordId: planId, cooperativeId: plan.cooperativeId },
        tx,
      );
      return saved;
    });
    return this.invitation(planId, row);
  }

  /** Counts only: never who gave which answer. */
  async invitationSummary(planId: string): Promise<InvitationSummaryDto> {
    await this.actors.authorize('governance.election.approve');
    const { row: plan } = await this.plans.visible(planId);
    const [voters, answers] = await Promise.all([
      this.people.voters(plan),
      this.db.planInvitation.findMany({ where: { planId }, select: { answer: true, reason: true } }),
    ]);
    const declined = answers.filter((row) => row.answer === 'Declined');
    const accepted = answers.length - declined.length;
    const reasons = new Map<string, number>();
    for (const { reason } of declined) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    return {
      planId,
      invited: voters.length,
      accepted,
      declined: declined.length,
      noAction: Math.max(0, voters.length - answers.length),
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      quorum: { rule: plan.quorumRule, required: quorumRequired(plan.quorumRule, voters.length), confirmed: accepted },
    };
  }

  private invitation(planId: string, row: PlanInvitation | null): MyInvitationDto {
    if (!row) return { planId, answer: null };
    return {
      planId,
      answer: row.answer as 'Accepted' | 'Declined',
      ...(row.reason ? { reason: row.reason } : {}),
      reference: row.reference,
      answeredAt: iso(row.at),
    };
  }

  // ── Ballot ───────────────────────────────────────────────────────────

  async ballot(planId: string): Promise<PlanBallotDto> {
    const { actor, row: plan } = await this.plans.visible(planId);
    if (!CANDIDATES_VISIBLE.includes(statusOf(plan))) throw RuleException.conflict('The candidates are not published yet.');
    const [candidates, votes] = await Promise.all([
      this.candidates(planId),
      this.db.planVote.findMany({ where: { planId, accountId: actor.id }, select: { positionId: true } }),
    ]);
    return {
      planId,
      allowAbstain: plan.allowAbstain,
      votingEnd: datesOf(plan).votingEnd,
      zone: plan.zone,
      positions: positionsOf(plan).map((position) => ({
        positionId: position.id,
        title: position.title,
        candidates: candidates
          .filter((row) => row.positionId === position.id)
          .map((row) => ({ applicationId: row.id, name: personOf(row).name, photoUrl: photoUrl(row) })),
        voted: votes.some((vote) => vote.positionId === position.id),
      })),
    };
  }

  /** One vote per member per position; a repeat with the same key gets the first receipt. */
  async vote(planId: string, input: PlanVoteDto, key: string | null): Promise<PlanVoteReceiptDto> {
    const actor = await this.actors.authorize('governance.vote.cast');
    return this.plans.step(planId, actor, async (tx, plan) => {
      const { positionId, applicationId } = input;
      const receipt = (row: { reference: string; at: Date }) => ({ reference: row.reference, positionId, recordedAt: iso(row.at) });
      const mine = await tx.planVote.findFirst({ where: { planId, positionId, accountId: actor.id } });
      if (mine && key && mine.requestKey === key) return receipt(mine);
      if (plan.status !== 'Voting Open') throw RuleException.conflict('Voting is not open.');
      before(datesOf(plan).votingEnd, 'voting is closed');
      const voter = actsOn(actor, plan.cooperativeId) ? await this.people.find(await this.people.voters(plan, tx), actor, tx) : null;
      if (!voter) throw RuleException.forbidden('You are not on the voters list of this election.');
      if (!positionsOf(plan).some((position) => position.id === positionId)) throw new RuleException('Choose a position.', { positionId: 'Required.' });
      if (mine || (await tx.planVote.findUnique({ where: { planId_positionId_personId: { planId, positionId, personId: voter.id } } }))) {
        throw RuleException.conflict('You already voted for this position.');
      }
      if (applicationId === null) {
        if (!plan.allowAbstain) throw new RuleException('Choose a candidate.', { applicationId: 'Required.' });
      } else if (!(await tx.planApplication.findFirst({ where: { id: applicationId, planId, positionId, status: 'Qualified' }, select: { id: true } }))) {
        throw new RuleException('This person is not a candidate for the position.', { applicationId: 'Choose a candidate.' });
      }
      const saved = await tx.planVote.create({
        data: { reference: reference('VR'), planId, positionId, personId: voter.id, name: voter.name, accountId: actor.id, requestKey: key },
      });
      // The choice is only added to the count, never stored beside the voter.
      const counter = { planId, positionId, applicationId: applicationId ?? '' };
      await tx.planTally.upsert({
        where: { planId_positionId_applicationId: counter },
        create: { ...counter, votes: 1 },
        update: { votes: { increment: 1 } },
      });
      await this.audit.log(
        actor,
        { action: `Voted in ${planId}`, module: MODULE, recordId: planId, cooperativeId: plan.cooperativeId },
        tx,
      );
      return receipt(saved);
    });
  }

  // ── Count and results ────────────────────────────────────────────────

  /** Who voted and who did not; the counts only once voting is closed. */
  async tally(planId: string): Promise<VotingTallyDto> {
    await this.actors.authorize('governance.results.verify', 'governance.election.approve');
    const { row: plan } = await this.plans.visible(planId);
    const counted = COUNTABLE.includes(statusOf(plan));
    if (!counted && plan.status !== 'Voting Open') throw RuleException.conflict('Voting has not started for this election.');
    const [voters, voted] = await Promise.all([this.people.voters(plan), this.voted(planId)]);
    const dates = datesOf(plan);
    return {
      planId,
      title: plan.title,
      status: statusOf(plan),
      zone: plan.zone,
      votingStart: dates.votingStart,
      votingEnd: dates.votingEnd,
      eligible: voters.length,
      voted: voters.filter((person) => voted.has(person.id)),
      notVoted: voters.filter((person) => !voted.has(person.id)),
      positions: counted
        ? (await this.counts(this.db, plan)).map(({ position, candidates, abstain }) => ({
            positionId: position.id,
            title: position.title,
            seats: position.seats,
            abstain,
            candidates: candidates.map(({ row, votes }) => ({ applicationId: row.id, name: personOf(row).name, votes })),
          }))
        : null,
    };
  }

  /** Supervisory Committee: the count is final and goes to the Chair. */
  async requestResults(planId: string) {
    const actor = await this.actors.authorize('governance.results.verify');
    const ties = await this.plans.step(planId, actor, async (tx, plan) => {
      if (plan.status !== 'Voting Closed') throw RuleException.conflict('Results can be sent once voting is closed.');
      const open: string[] = [];
      for (const { position, candidates } of await this.counts(tx, plan)) {
        const { outcome, tied } = outcomes(candidates.map(({ row, votes }) => ({ id: row.id, votes })), position.seats);
        if (tied.length) open.push(position.title);
        for (const { row } of candidates) await tx.planApplication.update({ where: { id: row.id }, data: { outcome: outcome.get(row.id)! } });
      }
      const tie = open.length ? ` No single winner (a tie) for the last seat of: ${open.join(', ')}.` : '';
      await this.plans.move(tx, actor, plan, 'Results requested', `Counted the votes and asked the Chairperson to publish the results.${tie}`);
      await this.plans.tell(tx, actor, plan, 'governance.election.approve', {
        title: `Publish the results: ${plan.title}`,
        detail: `The Supervisory Committee checked the count.${tie}`,
      });
      return tie;
    });
    return this.plans.saved(planId, `Results sent to the Chairperson to publish.${ties}`);
  }

  /** Chair: publishes the elected team to every member. */
  async publishResults(planId: string) {
    const actor = await this.actors.authorize('governance.election.close');
    if (!['yes', 'all'].includes(this.actors.levelOf('governance.election.close') ?? '')) {
      throw RuleException.forbidden('Only the Board Chair publishes the results.');
    }
    const plan = await this.plans.step(planId, actor, async (tx, row) => {
      if (row.status !== 'Results requested') throw RuleException.conflict('The Supervisory Committee has not sent the results yet.');
      await this.plans.move(tx, actor, row, 'Results Published', 'Published the elected team');
      await this.plans.tell(tx, actor, row, 'governance.vote.cast', { title: `Results: ${row.title}`, detail: 'The elected team is published.' });
      return row;
    });
    const elected = await this.db.planApplication.findMany({ where: { planId, status: 'Qualified' } });
    void this.plans
      .email(plan, {
        subject: `Results: ${plan.title}`,
        lines: [
          `The results of "${plan.title}" are published.`,
          ...positionsOf(plan).map((position) => {
            const names = elected.filter((row) => row.positionId === position.id && (row.outcome as Outcome | null)?.passed).map((row) => personOf(row).name);
            return `${position.title}: ${names.join(', ') || 'nobody elected'}.`;
          }),
        ],
        action: { label: 'See the results', path: planPage(planId) },
      })
      .catch((error: unknown) => this.plans.failed(error));
    return this.plans.saved(planId, 'Results published to all members.');
  }

  /** For everyone once published; for the Supervisory Committee and the Chair once the Committee sent them. */
  async results(planId: string): Promise<PlanResultsDto> {
    const { row: plan } = await this.plans.visible(planId);
    const officer = (await this.actors.can('governance.results.verify')) || (await this.actors.can('governance.election.approve'));
    if (plan.status !== 'Results Published' && !(officer && plan.status === 'Results requested')) {
      throw RuleException.conflict('Results are not published yet.');
    }
    const [voters, voted, candidates] = await Promise.all([this.people.voters(plan), this.voted(planId), this.candidates(planId)]);
    const dates = datesOf(plan);
    const names = voters.filter((person) => voted.has(person.id)).map((person) => person.name);
    return {
      planId,
      title: plan.title,
      electionDate: dates.electionDate,
      closedAt: dates.votingEnd,
      venue: plan.venue,
      zone: plan.zone,
      eligible: voters.length,
      participation: names.length,
      positions: positionsOf(plan).map((position) => ({
        positionId: position.id,
        title: position.title,
        candidates: candidates
          .filter((row) => row.positionId === position.id && row.outcome)
          .map((row) => {
            const outcome = row.outcome as Outcome;
            return { applicationId: row.id, name: personOf(row).name, photoUrl: photoUrl(row), ...outcome, mark: outcome.percent };
          })
          .sort((a, b) => b.votes - a.votes),
      })),
      officer: officer ? { voted: names.length, notVoted: voters.length - names.length, voters: names } : null,
    };
  }

  // ── Shared ───────────────────────────────────────────────────────────

  private candidates(planId: string, db: Db = this.db) {
    return db.planApplication.findMany({ where: { planId, status: 'Qualified' }, orderBy: { submittedAt: 'asc' } });
  }

  /** The people who voted for at least one position. */
  private async voted(planId: string) {
    const rows = await this.db.planVote.findMany({ where: { planId }, select: { personId: true }, distinct: ['personId'] });
    return new Set(rows.map((row) => row.personId));
  }

  /** The votes of each candidate and the abstentions, most voted first. */
  private async counts(db: Db, plan: ElectionPlan) {
    const [candidates, tallies] = await Promise.all([this.candidates(plan.id, db), db.planTally.findMany({ where: { planId: plan.id } })]);
    return positionsOf(plan).map((position) => {
      const votes = (applicationId: string) => tallies.find((row) => row.positionId === position.id && row.applicationId === applicationId)?.votes ?? 0;
      return {
        position,
        abstain: votes(''),
        candidates: candidates
          .filter((row) => row.positionId === position.id)
          .map((row) => ({ row, votes: votes(row.id) }))
          .sort((a, b) => b.votes - a.votes),
      };
    });
  }
}
