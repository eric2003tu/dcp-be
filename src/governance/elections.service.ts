import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, today, toDay } from '../common/dates.js';
import type { Ballot, Candidate, Election } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RosterService } from './roster.service.js';
import {
  POSITIONS,
  type AddCandidateDto,
  type CastVoteDto,
  type ElectionDto,
  type ElectionStatus,
  type ElectionType,
  type ReviewCandidateDto,
  type SaveElectionDto,
} from './dto/election.dto.js';

const MODULE = 'Governance';
const WITH_ALL = {
  candidates: { orderBy: { seq: 'asc' as const } },
  ballots: { select: { voterId: true, voter: true, position: true, at: true } },
};
type ElectionRow = Election & {
  candidates: Candidate[];
  ballots: Pick<Ballot, 'voterId' | 'voter' | 'position' | 'at'>[];
};

/** Who acts at each status of an election. */
export const ELECTION_STEP: Record<ElectionStatus, { who: string; what: string }> = {
  Planning: {
    who: 'BOD Secretary',
    what: "Sets the candidates for each position from the cooperative's members, then sends the list to the Board.",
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
  Published: { who: 'BOD Chairperson', what: 'Members can see the candidates. Open the vote on voting day.' },
  Voting: {
    who: 'Members vote · BOD Chairperson closes',
    what: 'Each member votes once per position. The Chairperson closes the vote to count the results.',
  },
  Closed: { who: '—', what: 'Voting is closed and the results are counted.' },
};

/** Candidates still standing (replaced ones are left out). */
const standing = (row: { candidates: Candidate[] }) => row.candidates.filter((item) => item.status !== 'Replaced');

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

const PUBLIC_STATUSES: ElectionStatus[] = ['Published', 'Voting', 'Closed'];

@Injectable()
export class ElectionsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly roster: RosterService,
    private readonly notifier: Notifier,
  ) {}

  toDto(row: ElectionRow, viewer: { id: string; seesCandidates: boolean }): ElectionDto {
    const status = row.status as ElectionStatus;
    const showCandidates = viewer.seesCandidates || PUBLIC_STATUSES.includes(status);
    return {
      ...meta(row),
      title: row.title,
      type: row.type as ElectionType,
      positions: row.positions,
      votingDay: day(row.votingDay),
      status,
      candidates: showCandidates
        ? row.candidates.map((candidate) => ({
            id: candidate.id,
            name: candidate.name,
            position: candidate.position,
            status: candidate.status as ElectionDto['candidates'][number]['status'],
            claim: candidate.claim,
            replaces: candidate.replaces,
            addedBy: candidate.addedBy,
            reviewedBy: candidate.reviewedBy,
            // Counts stay hidden until the vote is closed.
            votes: status === 'Closed' ? candidate.votes : 0,
          }))
        : [],
      ballots: row.ballots
        .filter((ballot) => ballot.voterId === viewer.id)
        .map((ballot) => ({ voter: ballot.voter, position: ballot.position, at: iso(ballot.at) })),
      turnout: new Set(row.ballots.map((ballot) => ballot.voterId)).size,
      eligible: row.eligible,
      note: row.note,
      publishedBy: row.publishedBy,
      publishedAt: iso(row.publishedAt),
      step: ELECTION_STEP[status],
    };
  }

  async list(): Promise<ElectionDto[]> {
    const actor = await this.actors.authorize(
      'governance.election.view',
      'governance.election.plan',
      'governance.candidates.view',
      'governance.vote.cast',
      'governance.vote.results.view',
    );
    const rows = await this.db.election.findMany({
      where: scopeWhere(actor.scope),
      include: WITH_ALL,
      orderBy: { votingDay: 'desc' },
    });
    const viewer = await this.viewer(actor);
    return rows.map((row) => this.toDto(row, viewer));
  }

  async create(input: SaveElectionDto) {
    const actor = await this.actors.authorize('governance.election.plan');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can plan its elections.');
    this.check(input);
    return this.db.$transaction(async (tx) => {
      const id = await nextRef(tx, 'EL', { year: Number(input.votingDay.slice(0, 4)) });
      const row = await tx.election.create({
        data: { ...created(actor, id), ...input, votingDay: toDay(input.votingDay), status: 'Planning' },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Planned election ${row.id}: ${row.title}`, `${row.positions.join(', ')} · voting day ${input.votingDay}${capacity(actor)}`);
      return { message: `Election ${row.id} planned. The BOD Secretary sets the candidates.`, election: await this.view(actor, row) };
    });
  }

  async update(id: string, input: SaveElectionDto) {
    const actor = await this.actors.authorize('governance.election.update');
    this.check(input);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning', 'Board review');
      const removed = item.positions.filter((position) => !input.positions.includes(position));
      if (standing(item).some((candidate) => removed.includes(candidate.position))) {
        throw new RuleException('Remove the candidates of a position before removing the position.');
      }
      const row = await tx.election.update({
        where: { id },
        data: { ...input, votingDay: toDay(input.votingDay), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, `Updated election ${row.id}: ${row.title}`, `${row.positions.join(', ')} · voting day ${input.votingDay}${capacity(actor)}`);
      return { message: 'Election updated.', election: await this.view(actor, row) };
    });
  }

  /** The BOD Secretary adds a candidate while planning. */
  async addCandidate(id: string, input: AddCandidateDto) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning');
      if (!item.positions.includes(input.position)) {
        throw new RuleException('Choose a position of this election.', { position: 'Not in this election.' });
      }
      await this.checkCandidate(tx, item, input.name);
      const candidate = await this.newCandidate(tx, actor, item, input.name, input.position, '');
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Added candidate ${candidate.name} for ${candidate.position} in ${row.id}`, '');
      return { message: 'Candidate added.', election: await this.view(actor, row) };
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
      const candidate = await this.newCandidate(tx, actor, item, name, old.position, old.id);
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Replaced candidate ${old.name} with ${candidate.name} for ${candidate.position} in ${row.id}`, `RCA claim: ${old.claim}`);
      return { message: 'Candidate replaced.', election: await this.view(actor, row) };
    });
  }

  async removeCandidate(id: string, candidateId: string) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Planning');
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Candidate not found.');
      await tx.candidate.delete({ where: { id: candidateId } });
      const row = await this.touch(tx, actor, id);
      await this.log(tx, actor, row, `Removed candidate ${candidate.name} from ${row.id}`, candidate.position);
      return { message: 'Candidate removed.', election: await this.view(actor, row) };
    });
  }

  /** Moves the list along: Secretary → Board → RCA → publication. */
  async moveList(id: string, step: 'to-board' | 'return' | 'to-rca' | 'publish', note = '') {
    const actor = await this.actors.authorize(
      step === 'to-board' ? 'governance.candidates.prepare' : 'governance.candidates.submit',
    );
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const list = standing(item);
      let data: Partial<Election>;
      let message: string;
      switch (step) {
        case 'to-board': {
          this.expect(item, 'Planning');
          const empty = item.positions.filter((position) => !list.some((c) => c.position === position));
          if (empty.length) throw new RuleException(`Add at least one candidate for: ${empty.join(', ')}.`);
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
        case 'publish':
          this.expect(item, 'Approved by RCA');
          data = { status: 'Published', publishedBy: actor.name, publishedAt: new Date() };
          message = 'Candidate list published to all members.';
          break;
      }
      const row = await tx.election.update({ where: { id }, data: { ...data, ...touched(actor) }, include: WITH_ALL });
      await this.log(tx, actor, row, `${message.replace(/\.$/, '')} (${row.id})`, `${note ? `Note: ${note}` : ''}${capacity(actor)}`);
      return { message, election: await this.view(actor, row) };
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
      await tx.candidate.update({
        where: { id: candidateId },
        data: {
          status: input.decision === 'approve' ? 'Approved' : 'Claim',
          claim: input.decision === 'claim' ? input.reason : '',
          reviewedBy: actor.name,
        },
      });
      const after = item.candidates
        .filter((entry) => entry.status !== 'Replaced')
        .map((entry) => (entry.id === candidateId ? { ...entry, status: input.decision === 'approve' ? 'Approved' : 'Claim' } : entry));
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
        election: await this.view(actor, row),
      };
    });
  }

  /** Opens the vote on voting day; the members eligible are counted then. */
  async open(id: string) {
    const actor = await this.actors.authorize('governance.election.invite');
    const { voters, ...result } = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Published');
      if (day(item.votingDay) > today()) throw new RuleException(`Voting opens on voting day (${day(item.votingDay)}).`);
      const voters = await this.roster.roster(item.cooperativeId, {}, tx);
      const eligible = voters.length;
      const row = await tx.election.update({ where: { id }, data: { status: 'Voting', eligible, ...touched(actor) }, include: WITH_ALL });
      await this.log(tx, actor, row, `Opened voting in ${row.id}: ${row.title}`, `${eligible} eligible members${capacity(actor)}`);
      return { message: `Voting is open for ${eligible} eligible members.`, election: await this.view(actor, row), voters };
    });
    // "Invite members for election notification": every eligible member with an account is emailed.
    void this.notifier
      .votingOpen(result.election.cooperativeId, voters, { title: result.election.title, positions: result.election.positions })
      .catch(() => undefined);
    return result;
  }

  /** One secret vote per member and position. */
  async vote(id: string, { choices }: CastVoteDto) {
    const actor = await this.actors.authorize('governance.vote.cast');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Voting');
      if (!(await this.roster.roster(item.cooperativeId, {}, tx)).includes(actor.name)) {
        throw RuleException.forbidden('Only members of the cooperative can vote.');
      }
      const done = new Set(item.ballots.filter((ballot) => ballot.voterId === actor.id).map((ballot) => ballot.position));
      const cast: string[] = [];
      for (const [position, candidateId] of Object.entries(choices)) {
        if (!candidateId) continue;
        if (done.has(position)) throw RuleException.conflict(`You have already voted for ${position}.`);
        const candidate = standing(item).find((entry) => entry.id === candidateId && entry.position === position);
        if (!candidate) throw new RuleException(`Choose a candidate for ${position}.`);
        await tx.candidate.update({ where: { id: candidate.id }, data: { votes: { increment: 1 } } });
        await tx.ballot.create({ data: { electionId: id, voterId: actor.id, voter: actor.name, position } });
        cast.push(position);
      }
      if (!cast.length) throw new RuleException('Choose at least one candidate.');
      const row = await this.touch(tx, actor, id);
      // The log says that the member voted, never for whom.
      await this.log(tx, actor, row, `Cast a vote in ${row.id}`, `Positions: ${cast.join(', ')}`);
      return { message: `Your vote for ${cast.join(', ')} was recorded.`, election: await this.view(actor, row) };
    });
  }

  async close(id: string) {
    const actor = await this.actors.authorize('governance.election.close');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      this.expect(item, 'Voting');
      const row = await tx.election.update({ where: { id }, data: { status: 'Closed', ...touched(actor) }, include: WITH_ALL });
      const winners = electionResults(row)
        .map((result) => `${result.position}: ${result.winner?.name ?? 'no winner (tie or no votes)'}`)
        .join('; ');
      await this.log(tx, actor, row, `Closed voting in ${row.id}: ${row.title}`, `${winners}${capacity(actor)}`);
      return { message: 'Voting closed. The results are counted.', election: await this.view(actor, row) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private check(input: SaveElectionDto) {
    const allowed = POSITIONS[input.type];
    const unknown = input.positions.filter((position) => !allowed.includes(position));
    if (unknown.length) {
      throw new RuleException('Check the highlighted fields.', {
        positions: `Not a position of ${input.type}: ${unknown.join(', ')}.`,
      });
    }
    if (input.votingDay < today()) {
      throw new RuleException('Check the highlighted fields.', { votingDay: 'Choose a day from today on.' });
    }
  }

  private async checkCandidate(tx: Tx, item: ElectionRow, name: string) {
    if (!(await this.roster.roster(item.cooperativeId, {}, tx)).includes(name)) {
      throw new RuleException('Candidates must be members of the cooperative.', { name: 'Not a member.' });
    }
    if (standing(item).some((candidate) => candidate.name === name)) {
      throw new RuleException(`${name} is already a candidate in this election.`, { name: 'Already a candidate.' });
    }
  }

  private async newCandidate(tx: Tx, actor: Actor, item: ElectionRow, name: string, position: string, replaces: string) {
    const seq = Math.max(0, ...item.candidates.map((candidate) => candidate.seq)) + 1;
    return tx.candidate.create({
      data: { id: `${item.id}-C${seq}`, electionId: item.id, seq, name, position, status: 'Proposed', replaces, addedBy: actor.name },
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

  private async viewer(actor: Actor) {
    const seesCandidates =
      (await this.actors.can('governance.candidates.view')) ||
      (await this.actors.can('governance.candidates.prepare')) ||
      (await this.actors.can('governance.candidates.review'));
    return { id: actor.id, seesCandidates };
  }

  private async view(actor: Actor, row: ElectionRow) {
    return this.toDto(row, await this.viewer(actor));
  }

  private log(tx: Tx, actor: Actor, row: Election, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}
