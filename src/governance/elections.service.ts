import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, toDay } from '../common/dates.js';
import type { Ballot, Candidate, Election, ElectionParticipation, LeaderCriterion, Prisma } from '../generated/prisma/client.js';
import type { FileRef } from '../common/schemas.js';
import { NoticesService } from '../accounts/notices.service.js';
import { FilesService } from '../files/files.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RosterService } from './roster.service.js';
import {
  canWithdraw,
  consecutiveTerms,
  criterionApplies,
  ELECTION_TIME_ZONE,
  isInPlay,
  isOnList,
  kigali,
  kigaliLabel,
  PUBLIC_STATUSES,
  reference,
  scheduleProblems,
  votingPhase,
  votingWindow,
} from './election-rules.js';
import {
  applicationPhase,
  beforePublication,
  calendarProblems,
  DECIDING,
  evidenceField,
  MEETS,
  missingEvidence,
  momentLabel,
  PLAN_MOMENTS,
  requirementItems,
  SCREENING,
  type Evidence,
  type PlanMoments,
  type PlanRequirement,
} from './election-plan.js';
import {
  type AddCandidateDto,
  type ApplyDto,
  type CastVoteDto,
  type ConsentDto,
  type DecideNominationDto,
  type ElectionDto,
  type ElectionStatus,
  type ElectionType,
  type NominateDto,
  type ReviewCandidateDto,
  type SaveElectionDto,
} from './dto/election.dto.js';

const MODULE = 'Governance';
const WITH_ALL = {
  candidates: { orderBy: { seq: 'asc' as const } },
  ballots: { select: { voterId: true, voter: true, position: true, at: true, receipt: true } },
  participations: { select: { id: true, memberId: true, at: true } },
  leadersSubmission: { select: { status: true } },
};
export type ElectionRow = Election & {
  candidates: Candidate[];
  ballots: Pick<Ballot, 'voterId' | 'voter' | 'position' | 'at' | 'receipt'>[];
  participations: Pick<ElectionParticipation, 'id' | 'memberId' | 'at'>[];
  leadersSubmission?: { status: string } | null;
};

/** What the reader of an election may see. */
type Viewer = {
  id: string;
  name: string;
  /** Sees the candidates before the list is published (Secretary, Supervisory Committee, Board, RCA). */
  seesCandidates: boolean;
  /** Prepares, plans or reviews elections: sees the notes of each step. */
  prepares: boolean;
  /** Writes the plan: sees the drafts too. */
  drafts: boolean;
  /** Verifies or approves the plan: sees it from the moment it is sent. */
  checksPlan: boolean;
  /** Closes the vote or announces results: sees the counts once voting is closed, to check them. */
  checksResults: boolean;
};

type Criterion = Pick<LeaderCriterion, 'id' | 'text' | 'required' | 'appliesTo'>;

export const AUTO_CLOSED = 'Closed automatically at the end of the voting window';

/** Who acts at each status of an election. */
export const ELECTION_STEP: Record<ElectionStatus, { who: string; what: string }> = {
  Planning: {
    who: 'BOD Secretary',
    what: 'Prepares the plan (positions, calendar, voting hours, requirements) and sends it to the Supervisory Committee.',
  },
  'Committee review': {
    who: 'Supervisory Committee',
    what: 'Verifies the positions, the dates and the criteria, then sends the plan to the Chair, or back to the Secretary with the points to change.',
  },
  'Plan review': {
    who: 'BOD Chairperson',
    what: 'Approves the plan, which publishes it to members and opens it for candidates, or sends it back to the Supervisory Committee with a reason.',
  },
  'Nominations open': {
    who: 'Members',
    what: 'Every member can apply for a position or suggest another member. The Secretary may already screen the applications and the Supervisory Committee decide on them.',
  },
  'Nominations closed': {
    who: 'BOD Secretary',
    what: 'Checks every requirement of each application, then sends the screened applications to the Supervisory Committee.',
  },
  'Candidates review': {
    who: 'Supervisory Committee',
    what: 'Approves or rejects each candidate, then sends the list to the Chair, or the applications back to the Secretary.',
  },
  Postponed: { who: 'BOD Chairperson', what: 'The election moved to a new voting day. The Chair resumes it; the plan is then updated and verified again.' },
  Cancelled: { who: '—', what: 'The election was cancelled and will not take place.' },
  'Board review': {
    who: 'BOD Chairperson',
    what: 'Publishes the candidate list the Supervisory Committee approved, or returns it to the Committee with a reason.',
  },
  'RCA review': { who: 'RCA staff', what: 'Approves each candidate or raises a claim with the reason.' },
  'Claims raised': {
    who: 'BOD Secretary replaces · BOD Chairperson resends',
    what: 'The Secretary replaces each candidate RCA raised a claim on; the Chairperson sends the list back to RCA.',
  },
  'Approved by RCA': { who: 'BOD Chairperson', what: 'Publishes the approved candidate list to all members.' },
  Published: { who: 'Members', what: 'Members see the candidates and confirm they take part. Voting opens by itself on voting day.' },
  Voting: {
    who: 'Members vote on voting day',
    what: 'Each member votes once: one ballot with a candidate for every position. Voting closes on its own at the end of the voting hours; the Chairperson can close it earlier.',
  },
  Closed: {
    who: 'Supervisory Committee checks · BOD Chairperson publishes',
    what: 'The votes are counted. The Supervisory Committee checks the count, then the Chairperson publishes the results to members.',
  },
  'Results published': { who: '—', what: 'The results were checked and published to members.' },
};

/** Candidates on the list (replaced, withdrawn and members' proposals not accepted are left out). */
const standing = (row: { candidates: Candidate[] }) => row.candidates.filter((item) => isOnList(item.status));

/** Winner of each position by votes, `null` on a tie or no votes. */
export function electionResults(election: { positions: string[]; candidates: Candidate[] }) {
  return election.positions.map((position) => {
    const list = standing(election)
      .filter((item) => item.position === position)
      .sort((a, b) => b.votes - a.votes);
    const total = list.reduce((sum, item) => sum + item.votes, 0);
    const [first, second] = list;
    const winner = first && first.votes > 0 && first.votes !== second?.votes ? first : null;
    return { position, candidates: list, total, winner };
  });
}

/** Steps of the candidate list, and who takes each one. */
type ListStep = 'to-committee' | 'return-candidates' | 'to-board' | 'return' | 'approve-list' | 'to-rca' | 'publish';
const LIST_STEP_PERMISSION: Record<ListStep, string[]> = {
  'to-committee': ['governance.candidates.prepare'],
  'return-candidates': ['governance.candidates.check'],
  'to-board': ['governance.candidates.check'],
  return: ['governance.election.approve', 'governance.candidates.submit'],
  'approve-list': ['governance.election.approve'],
  'to-rca': ['governance.candidates.submit'],
  publish: ['governance.candidates.submit'],
};

const momentsOf = (row: Election) => Object.fromEntries(PLAN_MOMENTS.map((key) => [key, row[key]])) as PlanMoments;

/** What the Secretary asks candidates on top of the national criteria. */
export const requirementsOf = (row: Pick<Election, 'requirements'>) =>
  Array.isArray(row.requirements) ? (row.requirements as unknown as PlanRequirement[]) : [];

const evidenceOf = (candidate: Pick<Candidate, 'evidence'>) =>
  Array.isArray(candidate.evidence) ? (candidate.evidence as unknown as Evidence<FileRef>[]) : [];

type Screening = NonNullable<ElectionDto['candidates'][number]['screening']>;
const screeningOf = (candidate: Pick<Candidate, 'screening'>) => (candidate.screening ?? null) as unknown as Screening | null;

/** A suggested member has given nothing yet: no list rather than an empty one. */
function evidenceDto(candidate: Candidate) {
  const evidence = evidenceOf(candidate);
  return evidence.length ? { evidence } : {};
}

/** Published, and its voting hours are today and not over yet. */
const isVotingDay = (row: Pick<Election, 'status' | 'votingDay' | 'votingStart' | 'votingEnd'>, now: Date) =>
  row.status === 'Published' && day(row.votingDay) === kigali(now).day && votingPhase(row, now) !== 'after';

const hours = (row: Pick<Election, 'votingStart' | 'votingEnd'>) => (row.votingStart && row.votingEnd ? `, ${row.votingStart}–${row.votingEnd}` : '');

/** Whether the calendar members follow changed. */
const moved = (before: Election, after: Election) =>
  day(before.votingDay) !== day(after.votingDay) ||
  before.votingStart !== after.votingStart ||
  before.votingEnd !== after.votingEnd ||
  PLAN_MOMENTS.some((key) => before[key] !== after[key]);

/** An in-app notice about an election, opening the page where the reader acts. */
export const notice = (row: Pick<Election, 'id'>, title: string, detail: string, page: 'view' | 'candidates' | 'verify' | 'list' = 'list') => ({
  kind: 'update' as const,
  title,
  detail,
  about: row.id,
  href: page === 'list' ? '/governance/elections' : `/governance/elections/${row.id}/${page}`,
});

const votingNotice = (row: Election) =>
  notice(row, 'Voting is open', `${row.title}: vote today${hours(row)}. You have one ballot, with a candidate for every position.`);
const countNotice = (row: Election) =>
  notice(row, 'Count to check', `${row.title}: voting is closed. Check the count, then send the results to the Chair.`);

const winnersText = (row: ElectionRow) =>
  electionResults(row)
    .map((result) => `${result.position}: ${result.winner?.name ?? 'no winner (tie or no votes)'}`)
    .join('; ');

@Injectable()
export class ElectionsService {
  private readonly logger = new Logger(ElectionsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly roster: RosterService,
    private readonly notifier: Notifier,
    private readonly files: FilesService,
    private readonly notices: NoticesService,
  ) {}

  toDto(row: ElectionRow, viewer: Viewer, criteria: Criterion[] = []): ElectionDto {
    const status = row.status as ElectionStatus;
    const published = (PUBLIC_STATUSES as readonly string[]).includes(status);
    const countsShown = status === 'Results published' || (status === 'Closed' && viewer.checksResults);
    const mine = (candidate: Candidate) => candidate.name === viewer.name || (candidate.addedById !== '' && candidate.addedById === viewer.id);
    const window = votingWindow(row);
    const own = row.participations.find((entry) => entry.memberId === viewer.id);
    const stopped = status === 'Postponed' || status === 'Cancelled';
    return {
      ...meta(row),
      title: row.title,
      type: row.type as ElectionType,
      positions: row.positions,
      votingDay: day(row.votingDay),
      location: row.location,
      votingStart: row.votingStart,
      votingEnd: row.votingEnd,
      votingOpens: row.votingStart,
      votingCloses: row.votingEnd,
      ...momentsOf(row),
      timeZone: ELECTION_TIME_ZONE,
      window: { opens: iso(window.opens), closes: iso(window.closes) },
      applicationDeadline: day(row.applicationDeadline),
      proposalsOpen: status === 'Nominations open' && applicationPhase(row) === 'open',
      requirements: requirementsOf(row),
      ...(viewer.prepares && row.verification ? { verification: row.verification as NonNullable<ElectionDto['verification']> } : {}),
      status,
      // A plan that is not published shows no candidates (a resumed one keeps its own for later).
      candidates: (beforePublication(status) ? [] : row.candidates)
        .filter(
          (candidate) =>
            viewer.seesCandidates ||
            mine(candidate) ||
            // Members see the list once published, not other members' proposals.
            (published && candidate.status !== 'Nominated' && candidate.status !== 'Declined'),
        )
        .map((candidate) => ({
          id: candidate.id,
          name: candidate.name,
          position: candidate.position,
          status: candidate.status as ElectionDto['candidates'][number]['status'],
          claim: candidate.claim,
          replaces: candidate.replaces,
          addedBy: candidate.addedBy,
          reviewedBy: candidate.reviewedBy,
          votes: countsShown ? candidate.votes : 0,
          statement: candidate.statement,
          files: viewer.seesCandidates || mine(candidate) ? FilesService.refs(candidate.files) : [],
          criteria: candidate.criteria,
          consent: candidate.consent as ElectionDto['candidates'][number]['consent'],
          submittedAt: iso(candidate.submittedAt),
          withdrawnAt: iso(candidate.withdrawnAt),
          withdrawReason: candidate.withdrawReason,
          ...(viewer.seesCandidates || mine(candidate) ? evidenceDto(candidate) : {}),
          ...(viewer.seesCandidates && candidate.screening ? { screening: screeningOf(candidate)! } : {}),
        })),
      ballots: row.ballots
        .filter((ballot) => ballot.voterId === viewer.id)
        .map((ballot) => ({ voter: ballot.voter, position: ballot.position, at: iso(ballot.at), receipt: ballot.receipt })),
      turnout: new Set(row.ballots.map((ballot) => ballot.voterId)).size,
      eligible: row.eligible,
      participants: row.participations.length,
      participation: own ? { reference: own.id, at: iso(own.at) } : null,
      criteria: criteria
        .filter((criterion) => criterionApplies(criterion.appliesTo, row.type))
        .map(({ id, text, required }) => ({ id, text, required })),
      note: viewer.prepares || stopped ? row.note : '',
      planPublishedBy: row.planPublishedBy,
      planPublishedAt: iso(row.planPublishedAt),
      publishedBy: row.publishedBy,
      publishedAt: iso(row.publishedAt),
      openedAt: iso(row.openedAt),
      closedAt: iso(row.closedAt),
      closedBy: row.closedBy,
      resultsCheckedBy: row.resultsCheckedBy,
      resultsCheckedAt: iso(row.resultsCheckedAt),
      resultsNote: viewer.prepares || viewer.checksResults ? row.resultsNote : '',
      resultsPublishedBy: row.resultsPublishedBy,
      resultsPublishedAt: iso(row.resultsPublishedAt),
      leadersStatus: (row.leadersSubmission?.status ?? 'Not submitted') as ElectionDto['leadersStatus'],
      step: ELECTION_STEP[status],
    };
  }

  /**
   * Elections in scope. A plan is the Secretary's until it is sent; then the
   * Supervisory Committee and the Chair see it too; everyone else sees it once
   * the Chair has published it. Polls due are opened or closed first.
   */
  async list(): Promise<ElectionDto[]> {
    const actor = await this.actors.authorize(
      'governance.election.view',
      'governance.election.plan',
      'governance.candidates.view',
      'governance.vote.cast',
      'governance.vote.results.view',
      'governance.candidates.nominate',
    );
    await this.advanceDue();
    const viewer = await this.viewer(actor);
    const visible: Prisma.ElectionWhereInput[] = [
      { planPublishedAt: { not: null } },
      { status: { in: [...PUBLIC_STATUSES] } },
      // Plans on their way, for those who verify or approve them (never a draft not sent yet).
      ...(viewer.checksPlan ? [{ planSentAt: { not: null } }] : []),
    ];
    const [rows, criteria] = await Promise.all([
      this.db.election.findMany({
        where: { ...scopeWhere(actor.scope), ...(viewer.drafts ? {} : { OR: visible }) },
        include: WITH_ALL,
        // Members get them in date order; officials newest first.
        orderBy: { votingDay: viewer.prepares ? 'desc' : 'asc' },
      }),
      this.criteria(),
    ]);
    return rows.map((row) => this.toDto(row, viewer, criteria));
  }

  /** Only the BOD Secretary plans: the Committee verifies the plan and the Chair publishes it. */
  async create(input: SaveElectionDto) {
    const actor = await this.planner();
    this.check(input);
    return this.db.$transaction(async (tx) => {
      const id = await nextRef(tx, 'EL', { year: Number(input.votingDay.slice(0, 4)) });
      const row = await tx.election.create({
        data: { ...created(actor, id), ...this.plan(input), status: 'Planning' },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Planned election ${row.id}: ${row.title}`, `${this.schedule(row)}${capacity(actor)}`);
      return { message: `Election ${row.id} planned. Send it to the Supervisory Committee when it is ready.`, election: await this.view(actor, row, tx) };
    });
  }

  async update(id: string, input: SaveElectionDto) {
    const actor = await this.actors.authorize('governance.election.update', 'governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      await this.mayEdit(item, input);
      this.check(input, item);
      const removed = item.positions.filter((position) => !input.positions.includes(position));
      if (item.candidates.some((candidate) => isInPlay(candidate.status) && removed.includes(candidate.position))) {
        throw new RuleException('Remove the candidates and proposals of a position before removing the position.');
      }
      const row = await tx.election.update({
        where: { id },
        data: { ...this.plan(input, item), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Updated election ${row.id}: ${row.title}`, `${this.schedule(row)}${capacity(actor)}`);
      // Members plan around a published calendar: they are told when it moves.
      if (row.planPublishedAt && moved(item, row)) {
        await this.notices.toHolders(
          tx,
          row.cooperativeId,
          'governance.candidates.nominate',
          notice(row, 'The election calendar changed', `${row.title}: voting is on ${momentLabel(day(row.votingDay))}${hours(row)}. Open it to see every date.`),
          { except: actor.name },
        );
      }
      return { message: 'Election updated.', election: await this.view(actor, row, tx) };
    });
  }

  /** The BOD Secretary puts a member forward; the Supervisory Committee decides, as on any other. */
  async addCandidate(id: string, input: AddCandidateDto) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, ...SCREENING);
      this.checkPosition(item, input.position);
      if (item.candidates.some((entry) => entry.name === input.name && entry.position === input.position && isInPlay(entry.status))) {
        throw RuleException.conflict(`${input.name} is already proposed for ${input.position}.`, { name: 'Already proposed for this position.' });
      }
      await this.checkCandidate(tx, item, input.name);
      const candidate = await this.newCandidate(tx, actor, item, {
        name: input.name,
        position: input.position,
        status: 'Nominated',
        consent: input.name === actor.name ? 'Given' : 'Pending',
      });
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Added candidate ${candidate.name} for ${candidate.position} in ${row.id}`, '');
      return { message: 'Candidate added.', election: await this.view(actor, row, tx) };
    });
  }

  /** The BOD Secretary replaces a candidate RCA raised a claim on. */
  async replaceCandidate(id: string, candidateId: string, name: string) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Claims raised');
      const old = item.candidates.find((candidate) => candidate.id === candidateId);
      if (!old || old.status !== 'Claim') throw new RuleException('Only a candidate with a claim can be replaced.');
      await this.checkCandidate(tx, item, name);
      await tx.candidate.update({ where: { id: old.id }, data: { status: 'Replaced' } });
      const candidate = await this.newCandidate(tx, actor, item, { name, position: old.position, status: 'Proposed', replaces: old.id });
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Replaced candidate ${old.name} with ${candidate.name} for ${candidate.position} in ${row.id}`, `RCA claim: ${old.claim}`);
      return { message: 'Candidate replaced.', election: await this.view(actor, row, tx) };
    });
  }

  async removeCandidate(id: string, candidateId: string) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, ...SCREENING);
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Candidate not found.');
      if (candidate.status !== 'Nominated' || candidate.addedById !== actor.id) {
        throw RuleException.conflict('Remove only a candidate you added and nobody decided on. The Supervisory Committee answers the others.');
      }
      await tx.candidate.delete({ where: { id: candidateId } });
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Removed candidate ${candidate.name} from ${row.id}`, candidate.position);
      return { message: 'Candidate removed.', election: await this.view(actor, row, tx) };
    });
  }

  // ── Members: applications, proposals, consent, withdrawal ────────────

  /** A member applies for a position (their own candidacy), while proposals are open. */
  apply(id: string, input: ApplyDto) {
    return this.propose(
      id,
      { name: '', position: input.position, reason: input.statement, criteria: input.criteria, evidence: input.evidence, files: input.files },
      true,
    );
  }

  /**
   * A member proposes a candidate: themself (an application, with an answer to
   * every requirement) or another member, who is told and may refuse.
   */
  nominate(id: string, input: NominateDto) {
    return this.propose(id, input, false);
  }

  private async propose(id: string, input: NominateDto, self: boolean) {
    const actor = await this.actors.authorize('governance.candidates.nominate');
    const name = self ? actor.name : input.name;
    const own = name === actor.name;
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.applicationsOpen(item);
      const people = await this.roster.roster(item.cooperativeId, {}, tx);
      if (!people.includes(actor.name)) throw RuleException.forbidden('Only members of the cooperative can propose candidates.');
      this.checkPosition(item, input.position);
      if (!own && !people.includes(name)) {
        throw new RuleException('Candidates must be members of the cooperative.', { name: 'Not a member.' });
      }
      // One application of one's own per election, whatever its position or answer.
      const applied = item.candidates.find((entry) => entry.name === actor.name && entry.addedById === actor.id);
      if (own && applied) {
        throw RuleException.conflict(`You have already applied in this election, for ${applied.position}. A member applies only once.`, {
          position: 'Already applied in this election.',
        });
      }
      if (!own && applied?.position === input.position && isInPlay(applied.status)) {
        throw RuleException.conflict(`You applied for ${input.position}, so you cannot suggest someone else for that position.`, {
          position: 'You applied for this position.',
        });
      }
      const same = item.candidates.find((entry) => entry.name === name && entry.position === input.position && isInPlay(entry.status));
      if (same) {
        throw RuleException.conflict(`${own ? 'You are' : `${name} is`} already proposed for ${input.position}.`, {
          position: 'Already proposed for this position.',
        });
      }
      const onList = standing(item).find((entry) => entry.name === name);
      if (onList) {
        throw RuleException.conflict(`${own ? 'You are' : `${name} is`} already a candidate in this election (${onList.position}).`, {
          name: 'Already a candidate.',
        });
      }
      await this.checkTerms(tx, item, name);
      const { criteria, evidence, files } = own ? await this.answers(tx, actor, item, input) : { criteria: [], evidence: [], files: [] };
      const candidate = await this.newCandidate(tx, actor, item, {
        name,
        position: input.position,
        status: 'Nominated',
        statement: input.reason,
        criteria,
        evidence,
        files,
        consent: own ? 'Given' : 'Pending',
        consentAt: own ? new Date() : null,
      });
      const row = await this.touch(tx, actor, id);
      await this.log(
        tx,
        actor,
        row,
        own ? `Applied for ${candidate.position} in ${row.id}` : `Proposed ${candidate.name} for ${candidate.position} in ${row.id}`,
        own ? `${evidence.filter((entry) => entry.confirmed).length} requirements answered · ${files.length} documents` : '',
      );
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'governance.candidates.prepare',
        notice(
          row,
          own ? 'New application' : 'New candidate suggested',
          own ? `${name} applied for ${candidate.position}. Screen the application.` : `${actor.name} suggested ${name} for ${candidate.position}.`,
          'candidates',
        ),
        { except: actor.name },
      );
      return {
        message: own
          ? `Your application for ${candidate.position} was sent. The BOD Secretary checks it, then the Supervisory Committee decides.`
          : `${candidate.name} was suggested for ${candidate.position}. The BOD Secretary checks the suggestion, then the Supervisory Committee decides.`,
        election: await this.view(actor, row, tx),
        notify: own ? null : { cooperativeId: row.cooperativeId, title: row.title, position: candidate.position },
      };
    });
    const { notify, ...response } = result;
    if (notify) {
      void this.notifier
        .nominated(notify.cooperativeId, name, { title: notify.title, position: notify.position, by: actor.name })
        .catch(() => undefined);
    }
    return response;
  }

  /** The member proposed accepts (confirming the criteria) or refuses to stand. */
  async consent(id: string, candidateId: string, input: ConsentDto) {
    const actor = await this.actors.authorize('governance.candidates.nominate', 'governance.vote.cast');
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Proposal not found.');
      if (candidate.name !== actor.name) throw RuleException.forbidden('Only the member proposed can answer this proposal.');
      if (candidate.status !== 'Nominated' || candidate.consent !== 'Pending') {
        throw RuleException.conflict('This proposal was already answered.');
      }
      this.expect(item, ...DECIDING);
      let data: Prisma.CandidateUpdateInput;
      if (input.accept) {
        const { criteria, evidence, files } = await this.answers(tx, actor, item, input);
        data = {
          consent: 'Given',
          consentAt: new Date(),
          criteria,
          evidence: evidence as unknown as Prisma.InputJsonValue,
          files: files as Prisma.InputJsonValue,
        };
      } else {
        data = {
          consent: 'Refused',
          consentAt: new Date(),
          status: 'Declined',
          claim: input.reason ? `${actor.name} refused: ${input.reason}` : `${actor.name} refused to stand.`,
        };
      }
      await tx.candidate.update({ where: { id: candidateId }, data });
      const row = await this.touch(tx, actor, id);
      await this.log(
        tx,
        actor,
        row,
        `${input.accept ? 'Accepted' : 'Refused'} the proposal to stand for ${candidate.position} in ${row.id}`,
        input.accept ? '' : input.reason,
      );
      return {
        message: input.accept
          ? `You accepted to stand for ${candidate.position}. The Supervisory Committee decides.`
          : 'You refused the proposal. It will not go on the list.',
        election: await this.view(actor, row, tx),
        proposer: candidate.addedBy,
        cooperativeId: row.cooperativeId,
        title: row.title,
        position: candidate.position,
      };
    });
    const { proposer, cooperativeId, title, position, ...response } = result;
    void this.notifier
      .proposalAnswered(cooperativeId, proposer, { title, position, candidate: actor.name, outcome: input.accept ? 'consented' : 'refused', reason: input.reason })
      .catch(() => undefined);
    return response;
  }

  /**
   * The Supervisory Committee approves a candidate, with every requirement
   * fulfilled, or rejects them. Nobody decides on their own application or
   * suggestion. A suggested member who has not answered yet can still be
   * approved: they may refuse or withdraw until voting starts.
   */
  async decideNomination(id: string, candidateId: string, input: DecideNominationDto) {
    const actor = await this.actors.authorize('governance.candidates.check');
    if (input.decision === 'decline' && input.reason.length < 5) {
      throw new RuleException('Give the reason the member reads (5 characters or more).', { reason: 'Required (the member sees it).' });
    }
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, ...DECIDING);
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate || candidate.status !== 'Nominated') throw RuleException.conflict('This application was already decided.');
      if (candidate.name === actor.name || candidate.addedById === actor.id) {
        throw RuleException.forbidden('This is your own application or suggestion: another member of the Committee decides on it.');
      }
      if (input.decision === 'accept') {
        await this.checkRequirements(tx, item, candidate);
        await this.checkCandidate(tx, item, candidate.name, candidate.id);
        await tx.candidate.update({ where: { id: candidateId }, data: { status: 'Proposed', claim: '', reviewedBy: actor.name } });
      } else {
        await tx.candidate.update({ where: { id: candidateId }, data: { status: 'Declined', claim: input.reason, reviewedBy: actor.name } });
      }
      const row = await this.touch(tx, actor, id);
      await this.log(
        tx,
        actor,
        row,
        `${input.decision === 'accept' ? 'Approved' : 'Turned down'} ${candidate.name} for ${candidate.position} in ${row.id}`,
        input.decision === 'decline' ? `Reason: ${input.reason}` : `Proposed by ${candidate.addedBy}`,
      );
      const people = [...new Set([candidate.addedBy, candidate.name])];
      await this.notices.toPeople(
        tx,
        row.cooperativeId,
        people,
        input.decision === 'accept'
          ? notice(row, 'Candidate approved', `${candidate.name} is a candidate for ${candidate.position}. The Chair publishes the list.`)
          : notice(row, 'Candidate not approved', `${candidate.name} for ${candidate.position}: ${input.reason}`),
      );
      return {
        message:
          input.decision === 'accept'
            ? `${candidate.name} is a candidate for ${candidate.position}.`
            : `${candidate.name} is not a candidate. The member is told why.`,
        election: await this.view(actor, row, tx),
        people,
        cooperativeId: row.cooperativeId,
        title: row.title,
        candidate,
      };
    });
    const { people, cooperativeId, title, candidate, ...response } = result;
    for (const person of people) {
      void this.notifier
        .proposalAnswered(cooperativeId, person, {
          title,
          position: candidate.position,
          candidate: candidate.name,
          outcome: input.decision === 'accept' ? 'accepted' : 'declined',
          reason: input.reason,
        })
        .catch(() => undefined);
    }
    return response;
  }

  /** A candidate withdraws their own candidacy (or a proposer their proposal) before voting starts. */
  async withdraw(id: string, candidateId: string, reason: string) {
    const actor = await this.actors.authorize('governance.candidates.nominate', 'governance.vote.cast');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Candidacy not found.');
      const proposer = candidate.status === 'Nominated' && candidate.addedById === actor.id;
      if (candidate.name !== actor.name && !proposer) {
        throw RuleException.forbidden('You can withdraw only your own candidacy.');
      }
      if (!isInPlay(candidate.status)) throw RuleException.conflict('This candidacy is no longer active.');
      if (!canWithdraw(item)) {
        throw RuleException.conflict('Voting has started: candidacies can no longer be withdrawn.');
      }
      await tx.candidate.update({
        where: { id: candidateId },
        data: { status: 'Withdrawn', withdrawnAt: new Date(), withdrawReason: reason },
      });
      // While RCA reviews, the list moves on when nothing is left to review.
      let status = item.status;
      if (item.status === 'RCA review') {
        const left = standing(item).filter((entry) => entry.id !== candidateId);
        if (!left.some((entry) => entry.status === 'Proposed')) {
          status = left.some((entry) => entry.status === 'Claim') ? 'Claims raised' : 'Approved by RCA';
        }
      }
      const row = await tx.election.update({ where: { id }, data: { status, ...touched(actor) }, include: WITH_ALL });
      await this.log(
        tx,
        actor,
        row,
        candidate.name === actor.name
          ? `Withdrew the candidacy for ${candidate.position} in ${row.id}`
          : `Withdrew the proposal of ${candidate.name} for ${candidate.position} in ${row.id}`,
        reason ? `Reason: ${reason}` : '',
      );
      return { message: 'Candidacy withdrawn.', election: await this.view(actor, row, tx) };
    });
  }

  /** A member confirms once that they take part (the participation register). A repeat returns the first confirmation. */
  async participate(id: string) {
    const actor = await this.actors.authorize('governance.vote.cast');
    await this.advanceDue(id);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const existing = item.participations.find((entry) => entry.memberId === actor.id);
      if (existing) {
        return {
          message: `You already confirmed your participation on ${kigaliLabel(existing.at)}. It counts once.`,
          reference: existing.id,
          at: iso(existing.at),
          election: await this.view(actor, item, tx),
        };
      }
      if (!['Published', 'Voting'].includes(item.status)) {
        throw RuleException.conflict(
          item.status === 'Closed' || item.status === 'Results published'
            ? 'Voting is closed: participation can no longer be confirmed.'
            : 'Participation opens once the candidate list is published.',
        );
      }
      if (!(await this.roster.roster(item.cooperativeId, {}, tx)).includes(actor.name)) {
        throw RuleException.forbidden('Only members of the cooperative can take part.');
      }
      const entry = await tx.electionParticipation.create({
        data: { id: reference('ELC'), electionId: id, memberId: actor.id, member: actor.name },
      });
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Confirmed participation in ${row.id}`, `Reference ${entry.id}`);
      return {
        message: `Your participation is recorded (reference ${entry.id}). This is not your vote.`,
        reference: entry.id,
        at: iso(entry.at),
        election: await this.view(actor, row, tx),
      };
    });
  }

  // ── The list's way: Secretary → Supervisory Committee → Chair → members ──

  async moveList(id: string, step: ListStep, note = '') {
    const actor = await this.actors.authorize(...LIST_STEP_PERMISSION[step]);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const list = standing(item);
      const waiting = item.candidates.filter((entry) => entry.status === 'Nominated');
      const empty = item.positions.filter((position) => !list.some((entry) => entry.position === position));
      const named = (entries: Candidate[]) => entries.map((entry) => entry.name).join(', ');
      let data: Prisma.ElectionUpdateInput;
      let action = '';
      let message: string;
      let tell: { permission: string; title: string; detail: string };
      switch (step) {
        case 'to-committee': {
          if (item.status === 'Nominations open') throw RuleException.conflict('Applications are still open. Close them first, then send the screened applications.');
          this.expect(item, 'Nominations closed');
          // The Secretary screens every application but their own: the Committee checks those itself.
          const left = waiting.filter((entry) => !entry.screening && entry.name !== actor.name && entry.addedById !== actor.id);
          if (left.length) throw RuleException.conflict(`Screen every application first: ${named(left)}.`);
          data = { status: 'Candidates review', note: '' };
          action = 'Sent the screened applications to the Supervisory Committee';
          message = 'Applications sent to the Supervisory Committee.';
          tell = {
            permission: 'governance.candidates.check',
            title: 'Candidates to check',
            detail: `${actor.name} sent the screened applications. Approve or reject each candidate.`,
          };
          break;
        }
        case 'return-candidates':
          this.expect(item, 'Candidates review');
          if (note.length < 5) throw new RuleException('Say what the Secretary must check again (5 characters or more).', { note: 'Required.' });
          data = { status: 'Nominations closed', note };
          action = 'Sent the applications back to the Secretary';
          message = 'Applications sent back to the Secretary.';
          tell = { permission: 'governance.candidates.prepare', title: 'Applications sent back to you', detail: note };
          break;
        case 'to-board':
          if (item.status === 'Nominations open') throw RuleException.conflict('Applications are still open. The list goes to the Chair once they close.');
          this.expect(item, 'Candidates review');
          if (waiting.length) throw RuleException.conflict(`Approve or reject every application first: ${named(waiting)}.`);
          if (empty.length) throw RuleException.conflict(`No approved candidate yet for: ${empty.join(', ')}.`);
          data = { status: 'Board review', note: '', listSentById: actor.id };
          action = 'Sent the candidate list to the Chair';
          message = 'Candidate list sent to the Chair.';
          tell = {
            permission: 'governance.election.approve',
            title: 'Candidate list to publish',
            detail: 'The Supervisory Committee approved the candidates. Publish the list, or return it with a reason.',
          };
          break;
        case 'return':
          this.expect(item, 'Board review');
          if (note.length < 5) throw new RuleException('Say what must change (5 characters or more).', { note: 'Required.' });
          data = { status: 'Candidates review', note };
          action = 'Returned the candidate list to the Committee';
          message = 'List returned to the Supervisory Committee.';
          tell = { permission: 'governance.candidates.check', title: 'The Chair returned the candidate list', detail: note };
          break;
        case 'approve-list':
          this.expect(item, 'Board review');
          if (empty.length) throw RuleException.conflict(`No candidate for: ${empty.join(', ')}. Return the list to the Committee.`);
          if (item.listSentById === actor.id) throw RuleException.forbidden('You sent this list to the Chair, so someone else approves it.');
          if (votingPhase(item) === 'after') throw RuleException.conflict('The voting day has passed. Postpone the election to a new day first.');
          await tx.candidate.updateMany({ where: { electionId: id, status: 'Proposed' }, data: { status: 'Approved' } });
          data = { status: 'Published', note: '', publishedBy: actor.name, publishedAt: new Date() };
          action = 'Approved and published the candidate list';
          message = 'Candidates published to all members.';
          tell = {
            permission: 'governance.vote.cast',
            title: 'The candidates are published',
            detail: `See who stands for each position. Voting is on ${momentLabel(day(item.votingDay))}${hours(item)}.`,
          };
          break;
        // Only elections whose list was already with RCA before the owner's
        // rule of 2026-12-10: candidates are no longer sent to RCA.
        case 'to-rca':
          this.expect(item, 'Claims raised');
          if (list.some((candidate) => candidate.status === 'Claim')) {
            throw new RuleException('Replace every candidate with a claim before sending the list again.');
          }
          data = { status: 'RCA review', note: '' };
          message = 'Candidate list sent to RCA for review.';
          tell = { permission: 'governance.candidates.review', title: 'Candidates to review', detail: 'The Chair sent the corrected candidate list.' };
          break;
        case 'publish':
          this.expect(item, 'Approved by RCA');
          if (empty.length) throw new RuleException(`No candidate is left for: ${empty.join(', ')}. Postpone the election and take new applications.`);
          data = { status: 'Published', publishedBy: actor.name, publishedAt: new Date() };
          message = 'Candidate list published to all members.';
          tell = { permission: 'governance.vote.cast', title: 'The candidates are published', detail: 'See who stands for each position.' };
          break;
      }
      const row = await tx.election.update({ where: { id }, data: { ...data, ...touched(actor) }, include: WITH_ALL });
      await this.log(tx, actor, row, `${action || message.replace(/\.$/, '')} (${row.id})`, `${note ? `Note: ${note}` : ''}${capacity(actor)}`);
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        tell.permission,
        notice(row, tell.title, `${row.title}: ${tell.detail}`, row.status === 'Published' ? 'view' : 'candidates'),
        { except: actor.name },
      );
      return { message, election: await this.view(actor, row, tx) };
    });
  }

  /** RCA approves a candidate or raises a claim; the list status follows. */
  async reviewCandidate(id: string, candidateId: string, input: ReviewCandidateDto) {
    const actor = await this.actors.authorize('governance.candidates.review');
    if (input.decision === 'claim' && input.reason.length < 5) {
      throw new RuleException('Give the reason for the claim.', { reason: 'Required.' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'RCA review');
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate || candidate.status !== 'Proposed') {
        throw new RuleException('This candidate is not waiting for review.');
      }
      const next = input.decision === 'approve' ? 'Approved' : 'Claim';
      await tx.candidate.update({
        where: { id: candidateId },
        data: { status: next, claim: input.decision === 'claim' ? input.reason : '', reviewedBy: actor.name },
      });
      const after = standing(item).map((entry) => (entry.id === candidateId ? { ...entry, status: next } : entry));
      const status = after.some((entry) => entry.status === 'Proposed')
        ? item.status
        : after.some((entry) => entry.status === 'Claim')
          ? 'Claims raised'
          : 'Approved by RCA';
      const row = await tx.election.update({ where: { id }, data: { status, ...touched(actor) }, include: WITH_ALL });
      await this.log(
        tx,
        actor,
        row,
        `${input.decision === 'approve' ? 'Approved' : 'Raised a claim on'} candidate ${candidate.name} (${candidate.position}) in ${row.id}`,
        input.decision === 'claim' ? `Claim: ${input.reason}` : '',
      );
      return {
        message: input.decision === 'approve' ? 'Candidate approved.' : 'Claim raised. The BOD Secretary replaces the candidate.',
        election: await this.view(actor, row, tx),
      };
    });
  }

  // ── Voting ───────────────────────────────────────────────────────────

  /** Opens the vote by hand within its window on voting day; it also opens by itself that day. */
  async open(id: string) {
    const actor = await this.actors.authorize('governance.election.invite');
    const { voters, ...result } = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Published');
      const window = votingWindow(item);
      const phase = votingPhase(item);
      if (phase === 'before') throw new RuleException(`Voting opens on ${kigaliLabel(window.opens)} (Kigali time).`);
      if (phase === 'after') {
        throw RuleException.conflict(`The voting window ended on ${kigaliLabel(window.closes)}. Change the voting day first.`);
      }
      const voters = await this.roster.roster(item.cooperativeId, {}, tx);
      const eligible = voters.length;
      const row = await tx.election.update({
        where: { id },
        data: { status: 'Voting', eligible, openedAt: new Date(), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Opened voting in ${row.id}: ${row.title}`, `${eligible} eligible members · closes ${kigaliLabel(window.closes)}${capacity(actor)}`);
      await this.notices.toHolders(tx, row.cooperativeId, 'governance.vote.cast', votingNotice(row), { except: actor.name });
      return { message: `Voting is open for ${eligible} eligible members until ${kigaliLabel(window.closes)}.`, election: await this.view(actor, row, tx), voters };
    });
    // "Invite members for election notification": every eligible member with an account is emailed.
    void this.notifier
      .votingOpen(result.election.cooperativeId, voters, { title: result.election.title, positions: result.election.positions })
      .catch(() => undefined);
    return result;
  }

  /**
   * One secret ballot per member, inside the voting hours: a candidate for
   * every position, cast once and never changed.
   */
  async vote(id: string, { choices }: CastVoteDto) {
    const actor = await this.actors.authorize('governance.vote.cast');
    await this.advanceDue(id);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Closed' || item.status === 'Results published') {
        const closed = item.closedAt ? ` on ${kigaliLabel(item.closedAt)}` : '';
        throw RuleException.conflict(`Voting closed${closed}. Late votes are not accepted.`);
      }
      this.expect(item, 'Voting');
      if (votingPhase(item) === 'before') {
        throw new RuleException(`Voting opens on ${kigaliLabel(votingWindow(item).opens)} (Kigali time).`);
      }
      if (!(await this.roster.roster(item.cooperativeId, {}, tx)).includes(actor.name)) {
        throw RuleException.forbidden('Only members of the cooperative can vote.');
      }
      const mine = item.ballots.find((ballot) => ballot.voterId === actor.id);
      if (mine) {
        throw RuleException.conflict(`You have already voted in this election${mine.receipt ? ` (receipt ${mine.receipt})` : ''}. A member votes only once.`);
      }
      const list = standing(item);
      // A position whose candidates all withdrew is not on the ballot.
      const ballot = item.positions
        .filter((position) => list.some((entry) => entry.position === position))
        .map((position) => ({ position, candidate: list.find((entry) => entry.id === choices[position] && entry.position === position) }));
      const missing = ballot.filter((entry) => !entry.candidate).map((entry) => entry.position);
      if (missing.length) {
        throw RuleException.unprocessable(
          `Choose a candidate for every position: ${missing.join(', ')}.`,
          Object.fromEntries(missing.map((position) => [position, 'Choose a candidate.'])),
        );
      }
      const receipt = reference('BAL');
      const cast = ballot.map((entry) => entry.position);
      for (const { position, candidate } of ballot) {
        await tx.candidate.update({ where: { id: candidate!.id }, data: { votes: { increment: 1 } } });
        await tx.ballot.create({ data: { electionId: id, voterId: actor.id, voter: actor.name, position, receipt } });
      }
      const row = await this.touch(tx, actor, id);
      // The log says that the member voted, never for whom.
      await this.log(tx, actor, row, `Cast a vote in ${row.id}`, `Positions: ${cast.join(', ')}`);
      const at = row.ballots.find((ballot) => ballot.receipt === receipt)?.at ?? new Date();
      return {
        message: `Your vote for ${cast.join(', ')} was recorded. Receipt ${receipt}.`,
        election: await this.view(actor, row, tx),
        receipt: { reference: receipt, positions: cast, at: iso(at) },
      };
    });
  }

  /** The Chairperson closes the vote early. Results stay hidden from members until published. */
  async close(id: string) {
    const actor = await this.actors.authorize('governance.election.close');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Voting');
      const row = await tx.election.update({
        where: { id },
        data: { status: 'Closed', closedAt: new Date(), closedBy: actor.name, ...touched(actor) },
        include: WITH_ALL,
      });
      const turnout = new Set(row.ballots.map((ballot) => ballot.voterId)).size;
      await this.log(tx, actor, row, `Closed voting in ${row.id}: ${row.title}`, `${turnout} of ${row.eligible} members voted${capacity(actor)}`);
      await this.notices.toHolders(tx, row.cooperativeId, 'governance.results.verify', countNotice(row), { except: actor.name });
      return { message: 'Voting closed. The Supervisory Committee checks the count, then the Chair publishes the results.', election: await this.view(actor, row, tx) };
    });
  }

  /** The Supervisory Committee checks the count and sends the results to the Chair. */
  async verifyResults(id: string, note: string) {
    const actor = await this.actors.authorize('governance.results.verify');
    await this.advanceDue(id);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Voting') throw RuleException.conflict('Voting is still open. Check the count once it closes.');
      this.expect(item, 'Closed');
      if (item.resultsCheckedAt) throw RuleException.conflict(`${item.resultsCheckedBy} already checked the count.`);
      const row = await this.save(tx, actor, id, { resultsCheckedBy: actor.name, resultsCheckedAt: new Date(), resultsNote: note });
      await this.log(tx, actor, row, `Checked the count and sent the results to the Chair (${row.id})`, note ? `Note: ${note}` : '');
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'governance.election.approve',
        notice(row, 'Results to publish', `${row.title}: ${actor.name} checked the count. Publish the results to members.`),
        { except: actor.name },
      );
      return { message: 'Count checked. The results are with the Chair.', election: await this.view(actor, row, tx) };
    });
  }

  /**
   * The Chair releases the results the Supervisory Committee checked;
   * candidates are told whether they were elected.
   */
  async publishResults(id: string) {
    const actor = await this.actors.authorize('governance.election.announce', 'governance.election.close');
    if (!this.full('governance.election.close') && !this.full('governance.election.announce')) {
      throw RuleException.forbidden('The Supervisory Committee checks the count; the Board Chair publishes the results.');
    }
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Closed');
      if (!item.resultsCheckedAt) {
        throw RuleException.conflict('The Supervisory Committee checks the count before the results are published.');
      }
      const row = await tx.election.update({
        where: { id },
        data: { status: 'Results published', resultsPublishedBy: actor.name, resultsPublishedAt: new Date(), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Published the results of ${row.id}: ${row.title}`, `${winnersText(row)}${capacity(actor)}`);
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'governance.vote.cast',
        notice(row, 'Election results published', `${row.title}: see who was elected for each position.`),
        { except: actor.name },
      );
      return { message: 'Results published to members.', election: await this.view(actor, row, tx), row };
    });
    const { row, ...response } = result;
    const results = electionResults(row);
    void this.notifier
      .electionResults(
        row.cooperativeId,
        results.flatMap((entry) =>
          entry.candidates.map((candidate) => ({
            name: candidate.name,
            position: entry.position,
            elected: entry.winner?.id === candidate.id,
            votes: candidate.votes,
            total: entry.total,
          })),
        ),
        { title: row.title },
      )
      .catch(() => undefined);
    return response;
  }

  // ── Automatic opening and closing ────────────────────────────────────

  /** Opens the polls of today and closes those whose hours ended (or only `onlyId`). Safe to run at any time. */
  async advanceDue(onlyId?: string, now = new Date()) {
    const opened = await this.openDue(onlyId, now);
    return { opened, closed: await this.closeDue(onlyId, now) };
  }

  /**
   * Voting opens by itself on voting day, once the Chair published the list:
   * nobody presses a button. Votes are still refused outside the voting hours.
   */
  private async openDue(onlyId: string | undefined, now: Date): Promise<number> {
    const due = await this.db.election.findMany({
      where: { status: 'Published', votingDay: toDay(kigali(now).day), ...(onlyId ? { id: onlyId } : {}) },
      select: { id: true, status: true, votingDay: true, votingStart: true, votingEnd: true },
    });
    let opened = 0;
    for (const item of due.filter((entry) => isVotingDay(entry, now))) {
      try {
        const poll = await this.openOne(item.id, now);
        if (!poll) continue;
        opened++;
        void this.notifier.votingOpen(poll.cooperativeId, poll.voters, { title: poll.title, positions: poll.positions }).catch(() => undefined);
      } catch (error) {
        this.logger.warn(`Could not open ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return opened;
  }

  private openOne(id: string, now: Date) {
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Election', id);
      const row = await tx.election.findUnique({ where: { id } });
      if (!row || !isVotingDay(row, now)) return null;
      const voters = await this.roster.roster(row.cooperativeId, {}, tx);
      await tx.election.update({ where: { id }, data: { status: 'Voting', eligible: voters.length, openedAt: now } });
      await this.audit.record(
        {
          actor: 'DCS',
          action: `Voting opened on voting day (${row.id})`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${voters.length} eligible members${row.votingStart ? ` · voting hours ${row.votingStart}–${row.votingEnd || '24:00'}` : ''}`,
        },
        tx,
      );
      await this.notices.toHolders(tx, row.cooperativeId, 'governance.vote.cast', votingNotice(row));
      return { ...row, voters };
    });
  }

  /**
   * Closes every poll whose voting window has ended (or only `onlyId`).
   * Safe to run at any time and on several instances: each election is
   * locked and checked again before it is closed.
   */
  async closeDue(onlyId?: string, now = new Date()): Promise<number> {
    const open = await this.db.election.findMany({
      where: { status: 'Voting', ...(onlyId ? { id: onlyId } : {}) },
      select: { id: true, votingDay: true, votingStart: true, votingEnd: true },
    });
    let closed = 0;
    for (const item of open.filter((entry) => votingPhase(entry, now) === 'after')) {
      try {
        if (await this.closeOne(item.id, now)) closed++;
      } catch (error) {
        this.logger.warn(`Could not close ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return closed;
  }

  private closeOne(id: string, now: Date) {
    return this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Election', id);
      const row = await tx.election.findUnique({ where: { id }, include: { ballots: { select: { voterId: true } } } });
      if (!row || row.status !== 'Voting' || votingPhase(row, now) !== 'after') return false;
      const { closes } = votingWindow(row);
      await tx.election.update({ where: { id }, data: { status: 'Closed', closedAt: closes, closedBy: AUTO_CLOSED } });
      const turnout = new Set(row.ballots.map((ballot) => ballot.voterId)).size;
      await this.audit.record(
        {
          actor: 'DCS',
          action: `Voting closed automatically in ${row.id}: ${row.title}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `The voting window ended on ${kigaliLabel(closes)} (Kigali time). ${turnout} of ${row.eligible} members voted.`,
        },
        tx,
      );
      await this.notices.toHolders(tx, row.cooperativeId, 'governance.results.verify', countNotice(row));
      return true;
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** The BOD Secretary of a cooperative: the only one who starts or deletes a plan. */
  async planner() {
    const actor = await this.actors.authorize('governance.election.plan');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can plan its elections.');
    if (!(await this.actors.can('governance.candidates.prepare'))) throw RuleException.forbidden('Only the BOD Secretary plans an election.');
    return actor;
  }

  /** The role holds a permission itself, not as a stand-in. */
  full(key: string) {
    return ['yes', 'all'].includes(this.actors.levelOf(key) ?? '');
  }

  /**
   * Who may change a plan: the Secretary while it is a draft and until the
   * Committee has verified it, the Committee while it verifies it. Afterwards
   * the Chair may still move the calendar (`input`), until voting starts.
   */
  async mayEdit(item: ElectionRow, input?: SaveElectionDto) {
    const [prepare, verify] = await Promise.all([this.actors.can('governance.candidates.prepare'), this.actors.can('governance.election.verify')]);
    if (item.status === 'Planning' || item.status === 'Committee review') {
      if (prepare || (verify && item.status === 'Committee review')) return;
      throw RuleException.forbidden(
        item.status === 'Planning'
          ? 'Only the BOD Secretary changes a plan being prepared.'
          : 'The Secretary or the Supervisory Committee changes a plan being verified.',
      );
    }
    const beforeVoting = ['Plan review', ...DECIDING, 'Board review', 'RCA review', 'Claims raised', 'Approved by RCA', 'Published'];
    if (!input || !beforeVoting.includes(item.status) || !this.full('governance.election.update')) {
      throw RuleException.conflict('The plan can be changed by the Secretary or the Supervisory Committee until the Committee has verified it.');
    }
    const samePositions = input.positions.length === item.positions.length && input.positions.every((entry) => item.positions.includes(entry));
    if (input.title !== item.title || input.type !== item.type || !samePositions) {
      throw RuleException.conflict('Once the plan is verified only its calendar changes: the title, the body and the positions stay.');
    }
  }

  private plan(input: SaveElectionDto, saved?: Election) {
    const moments = this.moments(input, saved);
    return {
      title: input.title,
      type: input.type,
      positions: input.positions,
      votingDay: toDay(input.votingDay),
      location: input.location || (saved?.location ?? ''),
      votingStart: input.votingOpens ?? input.votingStart,
      votingEnd: input.votingCloses ?? input.votingEnd,
      ...moments,
      applicationDeadline: moments.applicationsClose ? toDay(moments.applicationsClose.slice(0, 10)) : null,
    };
  }

  /** The calendar as it will be saved: what was sent, else what the plan already had. */
  private moments(input: SaveElectionDto, saved?: Election): PlanMoments {
    const moments = Object.fromEntries(PLAN_MOMENTS.map((key) => [key, input[key] ?? saved?.[key] ?? ''])) as PlanMoments;
    // Older clients send the last day to apply without its hour.
    if (input.applicationsClose === undefined && input.applicationDeadline) moments.applicationsClose = `${input.applicationDeadline}T23:59`;
    return moments;
  }

  private schedule(row: Election) {
    const window = row.votingStart || row.votingEnd ? ` ${row.votingStart || '00:00'}–${row.votingEnd || '24:00'}` : '';
    return `${row.positions.join(', ')} · voting day ${day(row.votingDay)}${window}${row.location ? ` · ${row.location}` : ''}`;
  }

  private check(input: SaveElectionDto, saved?: Election) {
    const votingStart = input.votingOpens ?? input.votingStart;
    const votingEnd = input.votingCloses ?? input.votingEnd;
    const today = kigali().day;
    const fields: Record<string, string> = {
      ...scheduleProblems({ votingDay: input.votingDay, votingStart, votingEnd, applicationDeadline: '' }, today),
      ...calendarProblems({ ...this.moments(input, saved), votingDay: input.votingDay, votingEnd }, today, saved),
    };
    if (new Set(input.positions).size !== input.positions.length) fields['positions'] = 'List each position once.';
    assertFields(fields);
  }

  /** Applications are taken while nominations are open, from their start to their deadline (Kigali time). */
  private applicationsOpen(item: Election) {
    if (item.status !== 'Nominations open') {
      throw RuleException.conflict(
        beforePublication(item.status)
          ? 'Applications are not open: the Board Chair must first approve and publish the election plan.'
          : 'Applications are closed for this election.',
      );
    }
    const phase = applicationPhase(item);
    if (phase === 'before') throw RuleException.conflict(`Applications start on ${momentLabel(item.applicationsOpen)} (Rwanda time).`);
    if (phase === 'after') throw RuleException.conflict(`The deadline to apply passed on ${momentLabel(item.applicationsClose)} (Rwanda time).`);
  }

  /** Everything a candidate of this election must provide. */
  async requirements(db: Db, item: Election) {
    const [criteria, rules] = await Promise.all([this.criteria(db), db.governanceRules.findUnique({ where: { id: 1 } })]);
    return requirementItems(
      criteria.filter((criterion) => criterionApplies(criterion.appliesTo, item.type)),
      rules,
      requirementsOf(item),
    );
  }

  /**
   * An applicant's answer to every requirement, with the documents they
   * uploaded. A required one missing refuses the application (422), naming it.
   */
  private async answers(tx: Tx, actor: Actor, item: Election, input: Pick<NominateDto, 'criteria' | 'evidence' | 'files'>) {
    const items = await this.requirements(tx, item);
    const given = new Map(input.evidence.map((entry) => [entry.id, entry]));
    const added = [...new Set([...input.files.added, ...input.evidence.flatMap((entry) => (entry.file ? [entry.file.id] : []))])];
    const files = await this.files.attach(tx, actor, { keep: input.files.keep, added });
    const evidence = items.map(({ criterion, ...requirement }): Evidence<FileRef> => {
      const answer = given.get(requirement.id);
      if (requirement.kind === 'document') {
        const file = files.find((entry) => entry.id === answer?.file?.id);
        return { ...requirement, confirmed: Boolean(file), ...(file ? { file } : {}) };
      }
      // Clients that send only `criteria` do not confirm the term limit: the
      // past elections are checked for it in any case.
      const confirmed = Boolean(answer?.confirmed) || (criterion ? input.criteria.includes(criterion) : requirement.source === 'national' && !given.size);
      return { ...requirement, confirmed };
    });
    const missing = missingEvidence(items, evidence);
    if (missing.length) {
      throw RuleException.unprocessable(
        `Provide every requirement before you apply: ${missing.map((entry) => entry.label).join('; ')}.`,
        Object.fromEntries(
          missing.map((entry) => [evidenceField(entry), entry.kind === 'document' ? 'Attach this document.' : 'Confirm you meet this requirement.']),
        ),
      );
    }
    const criteria = items.flatMap((entry, index) => (entry.criterion && evidence[index]!.confirmed ? [entry.label] : []));
    return { evidence, files, criteria };
  }

  /**
   * A candidate is approved only with every requirement fulfilled: as the
   * Secretary's screening found or, for an application nobody screened (the
   * Secretary's own), with every required item given.
   */
  private async checkRequirements(tx: Tx, item: Election, candidate: Candidate) {
    const screening = screeningOf(candidate);
    const missing = screening ? [] : missingEvidence(await this.requirements(tx, item), evidenceOf(candidate));
    if (screening ? screening.outcome === MEETS : !missing.length) return;
    const problems = screening ? screening.checks.filter((check) => check.required && !check.ok) : missing;
    throw RuleException.unprocessable(
      `Approve a candidate only when every required item is fulfilled. ${screening ? 'Not fulfilled' : 'Missing'}: ${problems
        .map((entry) => entry.label)
        .join('; ')}. Reject it, or send the applications back to the Secretary.`,
    );
  }

  private checkPosition(item: Election, position: string) {
    if (!item.positions.includes(position)) {
      throw new RuleException('Choose a position of this election.', { position: 'Not in this election.' });
    }
  }

  /** A candidate for the list: a member, not already standing, within the term limit. */
  private async checkCandidate(tx: Tx, item: ElectionRow, name: string, except = '') {
    if (!(await this.roster.roster(item.cooperativeId, {}, tx)).includes(name)) {
      throw new RuleException('Candidates must be members of the cooperative.', { name: 'Not a member.' });
    }
    if (standing(item).some((candidate) => candidate.name === name && candidate.id !== except)) {
      throw new RuleException(`${name} is already a candidate in this election.`, { name: 'Already a candidate.' });
    }
    await this.checkTerms(tx, item, name);
  }

  /** The governance rules' limit of consecutive terms on the same body. */
  private async checkTerms(tx: Tx, item: Election, name: string) {
    const rules = await tx.governanceRules.findUnique({ where: { id: 1 } });
    const max = rules?.maxConsecutiveTerms ?? 0;
    if (max <= 0) return;
    const past = await tx.election.findMany({
      where: {
        cooperativeId: item.cooperativeId,
        type: item.type,
        id: { not: item.id },
        status: { in: ['Closed', 'Results published'] },
        votingDay: { lt: item.votingDay },
      },
      include: { candidates: true },
      orderBy: { votingDay: 'desc' },
      take: max + 1,
    });
    const served = consecutiveTerms(
      past.map((election) => electionResults(election).flatMap((result) => (result.winner ? [result.winner.name] : []))),
      name,
    );
    if (served >= max) {
      throw new RuleException(
        `${name} has served ${served} consecutive term${served === 1 ? '' : 's'} on the ${item.type}, the most the governance rules allow.`,
        { name: 'Term limit reached.' },
      );
    }
  }

  private criteria(db: Db = this.db): Promise<Criterion[]> {
    return db.leaderCriterion.findMany({
      orderBy: { updatedAt: 'asc' },
      select: { id: true, text: true, required: true, appliesTo: true },
    });
  }

  private async newCandidate(
    tx: Tx,
    actor: Actor,
    item: ElectionRow,
    input: {
      name: string;
      position: string;
      status: string;
      replaces?: string;
      statement?: string;
      criteria?: string[];
      evidence?: unknown[];
      files?: unknown[];
      consent?: string;
      consentAt?: Date | null;
    },
  ) {
    const seq = Math.max(0, ...item.candidates.map((candidate) => candidate.seq)) + 1;
    return tx.candidate.create({
      data: {
        id: `${item.id}-C${seq}`,
        electionId: item.id,
        seq,
        name: input.name,
        position: input.position,
        status: input.status,
        replaces: input.replaces ?? '',
        addedBy: actor.name,
        addedById: actor.id,
        statement: input.statement ?? '',
        criteria: input.criteria ?? [],
        files: (input.files ?? []) as Prisma.InputJsonValue,
        evidence: (input.evidence ?? []) as Prisma.InputJsonValue,
        consent: input.consent ?? '',
        consentAt: input.consentAt ?? null,
      },
    });
  }

  expect(item: Election, ...statuses: string[]) {
    if (!statuses.includes(item.status)) throw RuleException.conflict(`Not possible while the election is “${item.status}”.`);
  }

  async find(tx: Tx, actor: Actor, id: string): Promise<ElectionRow> {
    await lockRow(tx, 'Election', id);
    const item = await tx.election.findUnique({ where: { id }, include: WITH_ALL });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Election not found.');
    return item;
  }

  /** Saves a change made by a person, and returns the election as it is afterwards. */
  save(tx: Tx, actor: Actor, id: string, data: Prisma.ElectionUpdateInput) {
    return tx.election.update({ where: { id }, data: { ...data, ...touched(actor) }, include: WITH_ALL });
  }

  private touch(tx: Tx, actor: Actor, id: string) {
    return this.save(tx, actor, id, {});
  }

  private async viewer(actor: Actor): Promise<Viewer> {
    const can = (key: string) => this.actors.can(key);
    const [view, prepare, review, submit, plan, update, close, announce, check, verify, approve, count] = await Promise.all([
      can('governance.candidates.view'),
      can('governance.candidates.prepare'),
      can('governance.candidates.review'),
      can('governance.candidates.submit'),
      can('governance.election.plan'),
      can('governance.election.update'),
      can('governance.election.close'),
      can('governance.election.announce'),
      can('governance.candidates.check'),
      can('governance.election.verify'),
      can('governance.election.approve'),
      can('governance.results.verify'),
    ]);
    return {
      id: actor.id,
      name: actor.name,
      seesCandidates: view || prepare || review || check,
      prepares: view || prepare || review || submit || plan || update || check || verify || approve,
      drafts: prepare,
      checksPlan: verify || approve,
      checksResults: close || announce || count,
    };
  }

  async view(actor: Actor, row: ElectionRow, db: Db = this.db) {
    const [viewer, criteria] = await Promise.all([this.viewer(actor), this.criteria(db)]);
    return this.toDto(row, viewer, criteria);
  }

  log(tx: Tx, actor: Actor, row: Election, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}

