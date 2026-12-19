import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, toDay } from '../common/dates.js';
import type { Ballot, Candidate, Election, ElectionParticipation, LeaderCriterion, Prisma } from '../generated/prisma/client.js';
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
  proposalsOpen,
  reference,
  scheduleProblems,
  votingPhase,
  votingWindow,
} from './election-rules.js';
import {
  POSITIONS,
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
};
type ElectionRow = Election & {
  candidates: Candidate[];
  ballots: Pick<Ballot, 'voterId' | 'voter' | 'position' | 'at' | 'receipt'>[];
  participations: Pick<ElectionParticipation, 'id' | 'memberId' | 'at'>[];
};

/** What the reader of an election may see. */
type Viewer = {
  id: string;
  name: string;
  /** Sees the candidate list before it is published (Board, RCA, Secretary). */
  seesCandidates: boolean;
  /** Prepares, plans or reviews elections: sees every stage and the notes. */
  prepares: boolean;
  /** Closes the vote or announces results: sees the counts once voting is closed, to check them. */
  checksResults: boolean;
  /** May apply or propose candidates. */
  nominates: boolean;
};

type Criterion = Pick<LeaderCriterion, 'id' | 'text' | 'required' | 'appliesTo'>;

export const AUTO_CLOSED = 'Closed automatically at the end of the voting window';

/** Who acts at each status of an election. */
export const ELECTION_STEP: Record<ElectionStatus, { who: string; what: string }> = {
  Planning: {
    who: 'BOD Secretary',
    what: "Sets the candidates for each position from the cooperative's members (members may apply or propose candidates), then sends the list to the Board.",
  },
  'Board review': {
    who: 'Board of Directors · BOD Chairperson decides',
    what: 'The Board reviews the list. The Chairperson returns it to the Secretary or sends it to RCA.',
  },
  'RCA review': { who: 'RCA staff', what: 'Approves each candidate or raises a claim with the reason.' },
  'Claims raised': {
    who: 'BOD Secretary replaces · BOD Chairperson resends',
    what: 'The Secretary replaces each candidate RCA raised a claim on; the Chairperson sends the list back to RCA.',
  },
  'Approved by RCA': { who: 'BOD Chairperson', what: 'Publishes the approved candidate list to all members.' },
  Published: { who: 'BOD Chairperson', what: 'Members can see the candidates and confirm they take part. Open the vote on voting day.' },
  Voting: {
    who: 'Members vote on voting day',
    what: 'Each member votes once per position. Voting closes on its own at the end of the voting window; the Chairperson can close it earlier.',
  },
  Closed: {
    who: 'BOD Chairperson',
    what: 'Voting is closed and the votes are counted. Check the counts, then publish the results to members.',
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
  ) {}

  toDto(row: ElectionRow, viewer: Viewer, criteria: Criterion[] = []): ElectionDto {
    const status = row.status as ElectionStatus;
    const published = (PUBLIC_STATUSES as readonly string[]).includes(status);
    const countsShown = status === 'Results published' || (status === 'Closed' && viewer.checksResults);
    const mine = (candidate: Candidate) => candidate.name === viewer.name || (candidate.addedById !== '' && candidate.addedById === viewer.id);
    const window = votingWindow(row);
    const own = row.participations.find((entry) => entry.memberId === viewer.id);
    return {
      ...meta(row),
      title: row.title,
      type: row.type as ElectionType,
      positions: row.positions,
      votingDay: day(row.votingDay),
      location: row.location,
      votingStart: row.votingStart,
      votingEnd: row.votingEnd,
      timeZone: ELECTION_TIME_ZONE,
      window: { opens: iso(window.opens), closes: iso(window.closes) },
      applicationDeadline: day(row.applicationDeadline),
      proposalsOpen: proposalsOpen(row, kigali().day),
      status,
      candidates: row.candidates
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
      note: viewer.prepares ? row.note : '',
      publishedBy: row.publishedBy,
      publishedAt: iso(row.publishedAt),
      openedAt: iso(row.openedAt),
      closedAt: iso(row.closedAt),
      closedBy: row.closedBy,
      resultsPublishedBy: row.resultsPublishedBy,
      resultsPublishedAt: iso(row.resultsPublishedAt),
      step: ELECTION_STEP[status],
    };
  }

  /**
   * Elections in scope. Those who prepare or review elections see every
   * stage; members see the published ones, those open for proposals (when
   * they may propose) and those they have an application or proposal in.
   * Polls past their voting window are closed first.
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
    await this.closeDue();
    const viewer = await this.viewer(actor);
    const visible: Prisma.ElectionWhereInput[] = [
      { status: { in: [...PUBLIC_STATUSES] } },
      { candidates: { some: { OR: [{ name: actor.name }, { addedById: actor.id }] } } },
      ...(viewer.nominates ? [{ status: 'Planning' }] : []),
    ];
    const [rows, criteria] = await Promise.all([
      this.db.election.findMany({
        where: { ...scopeWhere(actor.scope), ...(viewer.prepares ? {} : { OR: visible }) },
        include: WITH_ALL,
        // Members get them in date order; officials newest first.
        orderBy: { votingDay: viewer.prepares ? 'desc' : 'asc' },
      }),
      this.criteria(),
    ]);
    return rows.map((row) => this.toDto(row, viewer, criteria));
  }

  async create(input: SaveElectionDto) {
    const actor = await this.actors.authorize('governance.election.plan');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can plan its elections.');
    this.check(input);
    return this.db.$transaction(async (tx) => {
      const id = await nextRef(tx, 'EL', { year: Number(input.votingDay.slice(0, 4)) });
      const row = await tx.election.create({
        data: { ...created(actor, id), ...this.plan(input), status: 'Planning' },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Planned election ${row.id}: ${row.title}`, `${this.schedule(row)}${capacity(actor)}`);
      return { message: `Election ${row.id} planned. The BOD Secretary sets the candidates.`, election: await this.view(actor, row, tx) };
    });
  }

  async update(id: string, input: SaveElectionDto) {
    const actor = await this.actors.authorize('governance.election.update');
    this.check(input, false);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning', 'Board review');
      const removed = item.positions.filter((position) => !input.positions.includes(position));
      if (item.candidates.some((candidate) => isInPlay(candidate.status) && removed.includes(candidate.position))) {
        throw new RuleException('Remove the candidates and proposals of a position before removing the position.');
      }
      const row = await tx.election.update({
        where: { id },
        data: { ...this.plan(input), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Updated election ${row.id}: ${row.title}`, `${this.schedule(row)}${capacity(actor)}`);
      return { message: 'Election updated.', election: await this.view(actor, row, tx) };
    });
  }

  /** The BOD Secretary adds a candidate while planning. */
  async addCandidate(id: string, input: AddCandidateDto) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning');
      this.checkPosition(item, input.position);
      await this.checkCandidate(tx, item, input.name);
      const candidate = await this.newCandidate(tx, actor, item, { name: input.name, position: input.position, status: 'Proposed' });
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
      this.expect(item, 'Planning');
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Candidate not found.');
      if (candidate.status === 'Nominated') {
        throw new RuleException('Answer a member’s proposal (accept or decline) instead of removing it.');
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
    return this.propose(id, { name: '', position: input.position, reason: input.statement, criteria: input.criteria, files: input.files }, true);
  }

  /**
   * A member proposes a candidate: themself (an application) or another
   * member, who is notified and must consent before the Secretary can accept.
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
      if (!proposalsOpen(item, kigali().day)) {
        throw RuleException.conflict(
          item.status === 'Planning' && item.applicationDeadline
            ? `Applications closed on ${day(item.applicationDeadline)}.`
            : 'Applications and proposals are closed: the candidate list is no longer being prepared.',
        );
      }
      const people = await this.roster.roster(item.cooperativeId, {}, tx);
      if (!people.includes(actor.name)) throw RuleException.forbidden('Only members of the cooperative can propose candidates.');
      this.checkPosition(item, input.position);
      if (!own && !people.includes(name)) {
        throw new RuleException('Candidates must be members of the cooperative.', { name: 'Not a member.' });
      }
      const same = item.candidates.find((entry) => entry.name === name && entry.position === input.position && isInPlay(entry.status));
      if (same) {
        throw RuleException.conflict(
          own ? `You already applied for ${input.position} in this election.` : `${name} is already proposed for ${input.position}.`,
          { position: 'Already proposed for this position.' },
        );
      }
      const onList = standing(item).find((entry) => entry.name === name);
      if (onList) {
        throw RuleException.conflict(`${own ? 'You are' : `${name} is`} already a candidate in this election (${onList.position}).`, {
          name: 'Already a candidate.',
        });
      }
      await this.checkTerms(tx, item, name);
      const criteria = own ? await this.confirmedCriteria(tx, item, input.criteria) : [];
      const files = own ? await this.files.attach(tx, actor, input.files) : [];
      const candidate = await this.newCandidate(tx, actor, item, {
        name,
        position: input.position,
        status: 'Nominated',
        statement: input.reason,
        criteria,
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
        own ? `${criteria.length} criteria confirmed · ${files.length} documents` : 'Waiting for the nominee’s consent',
      );
      return {
        message: own
          ? `Your application for ${candidate.position} was sent. The BOD Secretary answers it.`
          : `${candidate.name} was proposed for ${candidate.position}. They confirm they accept, then the BOD Secretary answers.`,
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
      this.expect(item, 'Planning');
      let data: Prisma.CandidateUpdateInput;
      if (input.accept) {
        const criteria = await this.confirmedCriteria(tx, item, input.criteria);
        const files = await this.files.attach(tx, actor, input.files);
        data = { consent: 'Given', consentAt: new Date(), criteria, files: files as Prisma.InputJsonValue };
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
          ? `You accepted to stand for ${candidate.position}. The BOD Secretary answers the proposal.`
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

  /** The BOD Secretary accepts a proposal onto the list (the nominee must have consented) or declines it. */
  async decideNomination(id: string, candidateId: string, input: DecideNominationDto) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    if (input.decision === 'decline' && input.reason.length < 5) {
      throw new RuleException('Say why you decline the proposal.', { reason: 'Required (the member sees it).' });
    }
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning');
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate || candidate.status !== 'Nominated') throw RuleException.conflict('This proposal is not waiting for an answer.');
      if (input.decision === 'accept') {
        if (candidate.consent === 'Pending') {
          throw RuleException.conflict(`${candidate.name} has not yet accepted to stand. Wait for their answer.`);
        }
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
        `${input.decision === 'accept' ? 'Accepted' : 'Declined'} the proposal of ${candidate.name} for ${candidate.position} in ${row.id}`,
        input.decision === 'decline' ? `Reason: ${input.reason}` : `Proposed by ${candidate.addedBy}`,
      );
      return {
        message: input.decision === 'accept' ? `${candidate.name} is on the list for ${candidate.position}.` : 'Proposal declined.',
        election: await this.view(actor, row, tx),
        people: [...new Set([candidate.addedBy, candidate.name])],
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
    await this.closeDue(id);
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

  // ── The list's way: Secretary → Board → RCA → publication ────────────

  async moveList(id: string, step: 'to-board' | 'return' | 'to-rca' | 'publish', note = '') {
    const actor = await this.actors.authorize(
      step === 'to-board' ? 'governance.candidates.prepare' : 'governance.candidates.submit',
    );
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const list = standing(item);
      let data: Prisma.ElectionUpdateInput;
      let message: string;
      switch (step) {
        case 'to-board': {
          this.expect(item, 'Planning');
          const empty = item.positions.filter((position) => !list.some((c) => c.position === position));
          if (empty.length) throw new RuleException(`Add at least one candidate for: ${empty.join(', ')}.`);
          const waiting = item.candidates.filter((c) => c.status === 'Nominated').length;
          if (waiting) {
            throw new RuleException(`Answer the ${waiting} proposal${waiting === 1 ? '' : 's'} from members first (accept or decline).`);
          }
          data = { status: 'Board review', note: '' };
          message = 'Candidate list sent to the Board.';
          break;
        }
        case 'return':
          this.expect(item, 'Board review');
          if (note.length < 5) throw new RuleException('Say what the Secretary must change.', { note: 'Required.' });
          data = { status: 'Planning', note };
          message = 'List returned to the Secretary.';
          break;
        case 'to-rca':
          this.expect(item, 'Board review', 'Claims raised');
          if (list.some((candidate) => candidate.status === 'Claim')) {
            throw new RuleException('Replace every candidate with a claim before sending the list again.');
          }
          data = { status: 'RCA review', note: '' };
          message = 'Candidate list sent to RCA for review.';
          break;
        case 'publish': {
          this.expect(item, 'Approved by RCA');
          const empty = item.positions.filter((position) => !list.some((c) => c.position === position));
          if (empty.length) throw new RuleException(`No candidate is left for: ${empty.join(', ')}. Return the list to the Secretary.`);
          data = { status: 'Published', publishedBy: actor.name, publishedAt: new Date() };
          message = 'Candidate list published to all members.';
          break;
        }
      }
      const row = await tx.election.update({ where: { id }, data: { ...data, ...touched(actor) }, include: WITH_ALL });
      await this.log(tx, actor, row, `${message.replace(/\.$/, '')} (${row.id})`, `${note ? `Note: ${note}` : ''}${capacity(actor)}`);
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

  /** Opens the vote within its window on voting day; the members eligible are counted then. */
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
      return { message: `Voting is open for ${eligible} eligible members until ${kigaliLabel(window.closes)}.`, election: await this.view(actor, row, tx), voters };
    });
    // "Invite members for election notification": every eligible member with an account is emailed.
    void this.notifier
      .votingOpen(result.election.cooperativeId, voters, { title: result.election.title, positions: result.election.positions })
      .catch(() => undefined);
    return result;
  }

  /**
   * One secret vote per member and position, inside the voting window. A
   * retry of a vote already recorded answers with the same receipt and
   * changes nothing.
   */
  async vote(id: string, { choices }: CastVoteDto) {
    const actor = await this.actors.authorize('governance.vote.cast');
    await this.closeDue(id);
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
      const mine = item.ballots.filter((ballot) => ballot.voterId === actor.id);
      const done = new Set(mine.map((ballot) => ballot.position));
      const receipt = reference('BAL');
      const cast: string[] = [];
      const already: string[] = [];
      for (const [position, candidateId] of Object.entries(choices)) {
        if (!candidateId) continue;
        if (done.has(position)) {
          already.push(position);
          continue;
        }
        const candidate = standing(item).find((entry) => entry.id === candidateId && entry.position === position);
        if (!candidate) throw new RuleException(`Choose a candidate for ${position}.`);
        await tx.candidate.update({ where: { id: candidate.id }, data: { votes: { increment: 1 } } });
        await tx.ballot.create({ data: { electionId: id, voterId: actor.id, voter: actor.name, position, receipt } });
        cast.push(position);
      }
      if (!cast.length) {
        if (!already.length) throw new RuleException('Choose at least one candidate.');
        // A retry: the vote is already in, nothing changes.
        const first = mine.find((ballot) => already.includes(ballot.position))!;
        return {
          message: `Your vote for ${already.join(', ')} was already recorded; it cannot be changed. Receipt ${first.receipt || '—'}.`,
          election: await this.view(actor, item, tx),
          receipt: { reference: first.receipt, positions: already, at: iso(first.at) },
        };
      }
      const row = await this.touch(tx, actor, id);
      // The log says that the member voted, never for whom.
      await this.log(tx, actor, row, `Cast a vote in ${row.id}`, `Positions: ${cast.join(', ')}`);
      const at = row.ballots.find((ballot) => ballot.receipt === receipt)?.at ?? new Date();
      return {
        message: `Your vote for ${cast.join(', ')} was recorded. Receipt ${receipt}.${already.length ? ` (${already.join(', ')} already voted.)` : ''}`,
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
      return { message: 'Voting closed. Check the counts, then publish the results to members.', election: await this.view(actor, row, tx) };
    });
  }

  /** Releases the checked results to members; candidates are told whether they were elected. */
  async publishResults(id: string) {
    const actor = await this.actors.authorize('governance.election.announce', 'governance.election.close');
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Closed');
      const row = await tx.election.update({
        where: { id },
        data: { status: 'Results published', resultsPublishedBy: actor.name, resultsPublishedAt: new Date(), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Published the results of ${row.id}: ${row.title}`, `${winnersText(row)}${capacity(actor)}`);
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

  // ── Automatic closing ────────────────────────────────────────────────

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
      return true;
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private plan(input: SaveElectionDto) {
    return {
      title: input.title,
      type: input.type,
      positions: input.positions,
      votingDay: toDay(input.votingDay),
      location: input.location,
      votingStart: input.votingStart,
      votingEnd: input.votingEnd,
      applicationDeadline: input.applicationDeadline ? toDay(input.applicationDeadline) : null,
    };
  }

  private schedule(row: Election) {
    const window = row.votingStart || row.votingEnd ? ` ${row.votingStart || '00:00'}–${row.votingEnd || '24:00'}` : '';
    return `${row.positions.join(', ')} · voting day ${day(row.votingDay)}${window}${row.location ? ` · ${row.location}` : ''}`;
  }

  private check(input: SaveElectionDto, creating = true) {
    const allowed = POSITIONS[input.type];
    const unknown = input.positions.filter((position) => !allowed.includes(position));
    const fields = scheduleProblems(input, kigali().day);
    if (!creating) delete fields['applicationDeadline'];
    if (input.applicationDeadline && input.applicationDeadline > input.votingDay) {
      fields['applicationDeadline'] = 'Applications must close by the voting day.';
    }
    if (unknown.length) fields['positions'] = `Not a position of ${input.type}: ${unknown.join(', ')}.`;
    if (Object.keys(fields).length) throw new RuleException('Check the highlighted fields.', fields);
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

  /** The texts of the criteria confirmed; every required one for the election must be among them. */
  private async confirmedCriteria(db: Db, item: Election, ids: string[]) {
    const applying = (await this.criteria(db)).filter((criterion) => criterionApplies(criterion.appliesTo, item.type));
    const missing = applying.filter((criterion) => criterion.required && !ids.includes(criterion.id));
    if (missing.length) {
      throw new RuleException('Confirm that the candidate meets every required criterion.', {
        criteria: `Required: ${missing.map((criterion) => criterion.text).join('; ')}.`,
      });
    }
    return applying.filter((criterion) => ids.includes(criterion.id)).map((criterion) => criterion.text);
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
        consent: input.consent ?? '',
        consentAt: input.consentAt ?? null,
      },
    });
  }

  private expect(item: Election, ...statuses: ElectionStatus[]) {
    if (!statuses.includes(item.status as ElectionStatus)) {
      throw new RuleException(`Not possible while the election is “${item.status}”.`);
    }
  }

  private async find(tx: Tx, actor: Actor, id: string): Promise<ElectionRow> {
    await lockRow(tx, 'Election', id);
    const item = await tx.election.findUnique({ where: { id }, include: WITH_ALL });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Election not found.');
    return item;
  }

  private touch(tx: Tx, actor: Actor, id: string) {
    return tx.election.update({ where: { id }, data: touched(actor), include: WITH_ALL });
  }

  private async viewer(actor: Actor): Promise<Viewer> {
    const can = (key: string) => this.actors.can(key);
    const [view, prepare, review, submit, plan, update, close, announce, nominate] = await Promise.all([
      can('governance.candidates.view'),
      can('governance.candidates.prepare'),
      can('governance.candidates.review'),
      can('governance.candidates.submit'),
      can('governance.election.plan'),
      can('governance.election.update'),
      can('governance.election.close'),
      can('governance.election.announce'),
      can('governance.candidates.nominate'),
    ]);
    return {
      id: actor.id,
      name: actor.name,
      seesCandidates: view || prepare || review,
      prepares: view || prepare || review || submit || plan || update,
      checksResults: close || announce,
      nominates: nominate,
    };
  }

  private async view(actor: Actor, row: ElectionRow, db: Db = this.db) {
    const [viewer, criteria] = await Promise.all([this.viewer(actor), this.criteria(db)]);
    return this.toDto(row, viewer, criteria);
  }

  private log(tx: Tx, actor: Actor, row: Election, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}

