import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { capacity, type Actor } from '../common/actor.js';
import { daysBetween, day, iso, toDay } from '../common/dates.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { Prisma, type Candidate, type LeadersSubmission } from '../generated/prisma/client.js';
import { electionResults, ElectionsService, notice, type ElectionRow } from './elections.service.js';
import { kigali } from './election-rules.js';
import {
  applicationPhase,
  beforePublication,
  missingFromPlan,
  momentLabel,
  nextStatuses,
  SCREENING,
  screeningOutcome,
  MEETS,
  shiftMoment,
  type StatusTarget,
} from './election-plan.js';
import type {
  CandidatesByPositionDto,
  DecideLeadersDto,
  ElectionStatusChangeDto,
  LeadersSubmissionDto,
  SaveRequirementsDto,
  ScreenCandidateDto,
  SubmitLeadersDto,
} from './dto/election.dto.js';

/** Enough to say what is wrong, in every reason and note of the workflow. */
const REASON_MIN = 5;
const SCREEN_NOTE_MIN = 3;

const PUBLISHED_LIST = ['Published', 'Voting', 'Closed', 'Results published'];

/** How each stored status reads in the list of applications (docs: #2). */
const APPLICATION_STATUS: Record<string, CandidatesByPositionDto['candidates'][number]['status']> = {
  Nominated: 'Applied',
  Proposed: 'Applied',
  Approved: 'Approved',
  Declined: 'Rejected',
  Claim: 'Rejected',
  Replaced: 'Withdrawn',
  Withdrawn: 'Withdrawn',
};

type StepText = {
  /** What the history says. */
  action: string;
  message: string;
  detail?: string;
  /** Who acts next, or who is told. */
  tell?: { permission: string; title: string; detail: string; page: 'view' | 'candidates' | 'verify' | 'list' };
};

/**
 * The steps of an election plan and of its applications before voting
 * (owner's plan-first flow), and the elected leaders sent to RCA after it.
 * Each step belongs to one office; the next one is told.
 */
@Injectable()
export class ElectionStepsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly elections: ElectionsService,
    private readonly notices: NoticesService,
  ) {}

  // ── The plan ─────────────────────────────────────────────────────────

  async setStatus(id: string, input: ElectionStatusChangeDto) {
    const actor = await this.actors.authorize(
      'governance.candidates.prepare',
      'governance.election.verify',
      'governance.election.approve',
      'governance.election.update',
      'governance.election.close',
    );
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      const { to } = input;
      if (!nextStatuses(item.status).includes(to)) {
        throw RuleException.conflict(`This step is not possible while the election is “${item.status}”.`);
      }
      await this.mayMove(item, to);
      this.checkMove(item, input);
      const text = this.describe(actor, item, input);
      const row = await this.elections.save(tx, actor, id, { status: to, ...this.changes(actor, item, input) });
      await this.elections.log(tx, actor, row, `${text.action} (${row.id})`, `${text.detail ?? ''}${capacity(actor)}`);
      if (text.tell) {
        const { permission, title, detail, page } = text.tell;
        await this.notices.toHolders(tx, row.cooperativeId, permission, notice(row, title, `${row.title}: ${detail}`, page), { except: actor.name });
      }
      return { message: text.message, election: await this.elections.view(actor, row, tx) };
    });
  }

  /** Each step of the plan belongs to one office; the Chair's decisions are not a stand-in's. */
  private async mayMove(item: ElectionRow, to: StatusTarget) {
    const full = (key: string) => this.elections.full(key);
    const refuse = (message: string) => {
      throw RuleException.forbidden(message);
    };
    const prepares = await this.actors.can('governance.candidates.prepare');
    switch (to) {
      case 'Committee review':
        if (item.status === 'Planning') {
          if (!prepares) refuse('Only the BOD Secretary sends the election plan to the Supervisory Committee.');
        } else if (!full('governance.election.approve')) refuse('Only the Board Chair sends the plan back.');
        return;
      case 'Plan review':
        if (!full('governance.election.verify')) refuse('Only the Supervisory Committee verifies the plan and sends it to the Chair.');
        return;
      case 'Nominations open':
        if (!full('governance.election.approve')) refuse('Only the Board Chair approves and publishes the plan.');
        return;
      case 'Nominations closed':
        // The Chair at any time, the Secretary once the deadline to apply has passed.
        if (full('governance.election.update')) return;
        if (!prepares) refuse('Only the Board Chair or the BOD Secretary closes applications.');
        if (applicationPhase(item) !== 'after') {
          throw RuleException.conflict(
            item.applicationsClose ? `Applications close on ${momentLabel(item.applicationsClose)}. Until then only the Chair closes them.` : 'Only the Chair closes applications that have no deadline.',
          );
        }
        return;
      case 'Planning':
        if (item.status === 'Postponed') {
          if (!full('governance.election.update')) refuse('Only the Board Chair resumes the election.');
        } else if (!full('governance.election.verify')) refuse('Only the Supervisory Committee sends the plan back to the Secretary.');
        return;
      case 'Postponed':
        if (!full('governance.election.update')) refuse('Only the Board Chair postpones the election.');
        return;
      case 'Cancelled':
        if (!full('governance.election.update') && !full('governance.election.close')) refuse('Only the Board Chair cancels the election.');
    }
  }

  private checkMove(item: ElectionRow, { to, reason, votingDay, verification }: ElectionStatusChangeDto) {
    const from = item.status;
    const today = kigali().day;
    const needsReason = to === 'Postponed' || to === 'Cancelled' || (from === 'Plan review' && to === 'Committee review');
    if (needsReason && reason.length < REASON_MIN) {
      throw new RuleException('Give the reason (5 characters or more).', { reason: 'Give the reason (5 characters or more).' });
    }
    if (to === 'Postponed' && !votingDay) throw new RuleException('Choose the new voting day.', { votingDay: 'Choose the new voting day.' });
    if (votingDay && votingDay <= today) throw new RuleException('The voting day must be after today.', { votingDay: 'The voting day must be after today.' });

    const forward = (from === 'Planning' && to === 'Committee review') || to === 'Plan review' || to === 'Nominations open';
    if (forward) {
      const missing = missingFromPlan(item);
      if (missing.length) throw RuleException.conflict(`Complete the calendar of the plan first: ${missing.join(', ')}.`);
      if (day(item.votingDay) <= today) throw RuleException.conflict('The voting day has passed. Change the dates of the plan first.');
      if (applicationPhase(item) === 'after') {
        throw RuleException.conflict(`The deadline to apply (${momentLabel(item.applicationsClose)}) has passed. Change the dates of the plan first.`);
      }
    }
    if (from !== 'Committee review' || (to !== 'Plan review' && to !== 'Planning')) return;
    if (!verification) throw new RuleException('Check every point of the plan first.');
    const wrong = verification.checks.filter((check) => !check.ok);
    if (to === 'Plan review' && wrong.length) {
      throw new RuleException(`Send the plan back to the Secretary to change: ${wrong.map((check) => check.label).join(', ')}.`);
    }
    if (to === 'Planning' && !wrong.length) throw new RuleException('Mark the points the Secretary must change, or send the plan to the Chair.');
    assertFields(
      Object.fromEntries(wrong.filter((check) => check.note.length < REASON_MIN).map((check) => [`note-${check.id}`, 'Say what must change (5 characters or more).'])),
    );
  }

  /** What the step saves besides the status. */
  private changes(actor: Actor, item: ElectionRow, input: ElectionStatusChangeDto): Prisma.ElectionUpdateInput {
    const from = item.status;
    const now = new Date();
    switch (input.to) {
      case 'Committee review':
        return from === 'Planning' ? { note: '', planSentAt: item.planSentAt ?? now } : { note: input.reason };
      case 'Plan review':
        return { note: '', verification: this.verified(actor, input, 'Sent to the Chair') };
      case 'Nominations open':
        return { note: '', planPublishedBy: actor.name, planPublishedAt: now };
      case 'Nominations closed':
        return { note: '' };
      case 'Planning':
        // Resumed: a plan again, to be updated, verified and published once more.
        if (from === 'Postponed') {
          return {
            note: '',
            verification: Prisma.DbNull,
            planPublishedBy: '',
            planPublishedAt: null,
            publishedBy: '',
            publishedAt: null,
            listSentById: '',
            ...(input.votingDay ? this.newVotingDay(item, input.votingDay) : {}),
          };
        }
        return { note: toChange(input), verification: this.verified(actor, input, 'Sent back to the Secretary') };
      case 'Postponed':
        return { note: input.reason, ...this.newVotingDay(item, input.votingDay!) };
      case 'Cancelled':
        return { note: input.reason };
    }
  }

  /** The elected candidates are published as long after voting as first planned. */
  private newVotingDay(item: ElectionRow, votingDay: string) {
    return { votingDay: toDay(votingDay), resultsPublish: shiftMoment(item.resultsPublish, daysBetween(day(item.votingDay), votingDay)) };
  }

  private verified(actor: Actor, { verification }: ElectionStatusChangeDto, outcome: string): Prisma.InputJsonValue {
    return { by: actor.name, role: actor.roleShortName, at: new Date().toISOString(), outcome, checks: verification!.checks, note: verification!.note };
  }

  private describe(actor: Actor, item: ElectionRow, input: ElectionStatusChangeDto): StepText {
    const resumed = item.status === 'Postponed';
    const everyone = { permission: 'governance.candidates.nominate', page: 'view' as const };
    // Members hear only of an election they have seen.
    const published = Boolean(item.planPublishedAt);
    switch (input.to) {
      case 'Committee review':
        return item.status === 'Planning'
          ? {
              action: 'Sent the plan to the Supervisory Committee',
              message: 'The plan is sent to the Supervisory Committee.',
              tell: { permission: 'governance.election.verify', title: 'Election plan to verify', detail: `${actor.name} sent the plan. Verify its positions, dates and criteria.`, page: 'verify' },
            }
          : {
              action: 'Sent back to the Supervisory Committee',
              message: 'The plan is sent back to the Supervisory Committee.',
              detail: `Reason: ${input.reason}`,
              tell: { permission: 'governance.election.verify', title: 'The Chair sent an election plan back', detail: input.reason, page: 'verify' },
            };
      case 'Plan review':
        return {
          action: 'Verified the plan and sent it to the Chair',
          message: 'The plan is verified and sent to the Chair.',
          ...(input.verification?.note ? { detail: `Note: ${input.verification.note}` } : {}),
          tell: { permission: 'governance.election.approve', title: 'Election plan to approve', detail: 'the Supervisory Committee verified the plan. Approve it to publish it, or send it back.', page: 'view' },
        };
      case 'Nominations open':
        return {
          action: 'Approved and published the plan',
          message: 'The plan is approved and published to every member.',
          tell: {
            ...everyone,
            title: 'Election open for candidates',
            detail: `apply or suggest a member until ${momentLabel(item.applicationsClose)}. Voting is on ${momentLabel(day(item.votingDay))}.`,
          },
        };
      case 'Nominations closed':
        return {
          action: 'Closed applications',
          message: 'Applications are closed.',
          tell: { permission: 'governance.candidates.prepare', title: 'Applications to screen', detail: 'applications are closed. Check every requirement, then send them to the Supervisory Committee.', page: 'candidates' },
        };
      case 'Planning':
        return resumed
          ? {
              action: 'Resumed the election',
              message: 'The election is resumed. The BOD Secretary updates the plan and sends it again.',
              tell: { permission: 'governance.candidates.prepare', title: 'Election resumed', detail: 'update the dates of the plan, then send it to the Supervisory Committee.', page: 'view' },
            }
          : {
              action: 'Sent the plan back to the Secretary',
              message: 'The plan is sent back to the BOD Secretary.',
              detail: toChange(input),
              tell: { permission: 'governance.candidates.prepare', title: 'Election plan to correct', detail: toChange(input), page: 'view' },
            };
      case 'Postponed': {
        const on = momentLabel(input.votingDay!);
        return {
          action: 'Postponed the election',
          message: `The election was postponed to ${on}.`,
          detail: `To ${on}. Reason: ${input.reason}`,
          tell: { ...(published ? everyone : { permission: 'governance.candidates.prepare', page: 'view' }), title: 'Election postponed', detail: `voting moves to ${on}. ${input.reason}` },
        };
      }
      case 'Cancelled':
        return {
          action: 'Cancelled the election',
          message: 'The election was cancelled.',
          detail: `Reason: ${input.reason}`,
          tell: { ...(published ? everyone : { permission: 'governance.candidates.prepare', page: 'view' }), title: 'Election cancelled', detail: input.reason },
        };
    }
  }

  /** A draft is deleted for good; once it was sent it is cancelled instead, so its history stays. */
  async remove(id: string) {
    const actor = await this.elections.planner();
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      if (item.status !== 'Planning' || item.planSentAt) {
        throw RuleException.conflict('Only a draft that was never sent can be deleted. The Chair can cancel this election.');
      }
      await tx.election.delete({ where: { id } });
      await this.elections.log(tx, actor, item, `Deleted the draft election ${item.id}: ${item.title}`, `Voting day ${day(item.votingDay)}`);
      return { message: 'The draft is deleted.' };
    });
  }

  /** The documents and conditions asked of every candidate, on top of the national criteria. */
  async saveRequirements(id: string, { requirements }: SaveRequirementsDto) {
    const actor = await this.actors.authorize('governance.election.plan');
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      await this.elections.mayEdit(item);
      const scope = item.type === 'Board of Directors' ? 'board' : 'committee';
      const kept = requirements.filter((entry) => entry.appliesTo === 'both' || entry.appliesTo === scope);
      const row = await this.elections.save(tx, actor, id, { requirements: kept as unknown as Prisma.InputJsonValue });
      await this.elections.log(
        tx,
        actor,
        row,
        `Set the requirements for candidates in ${row.id}`,
        kept.map((entry) => `${entry.label} (${entry.required ? 'required' : 'advised'})`).join('; ') || 'No extra requirement',
      );
      return { message: 'Requirements saved.', election: await this.elections.view(actor, row, tx) };
    });
  }

  // ── Applications ─────────────────────────────────────────────────────

  /**
   * The Secretary checks one application, requirement by requirement. The
   * outcome follows from the answers; the Supervisory Committee then decides.
   */
  async screen(id: string, candidateId: string, input: ScreenCandidateDto) {
    const actor = await this.actors.authorize('governance.candidates.prepare');
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      if (!SCREENING.includes(item.status)) {
        throw RuleException.conflict(
          beforePublication(item.status) ? 'The plan is not published yet, so there is nothing to screen.' : 'The applications were already sent to the Supervisory Committee.',
        );
      }
      const candidate = item.candidates.find((entry) => entry.id === candidateId);
      if (!candidate) throw RuleException.notFound('Application not found.');
      if (candidate.status !== 'Nominated') throw RuleException.conflict('This application was already decided.');
      if (candidate.name === actor.name || candidate.addedById === actor.id) {
        throw RuleException.forbidden('This is your own application or suggestion: the Supervisory Committee checks it.');
      }
      const answers = new Map(input.checks.map((check) => [check.id, check]));
      const items = await this.elections.requirements(tx, item);
      const fields: Record<string, string> = {};
      const checks = items.map(({ id: key, label, required }) => {
        const answer = answers.get(key);
        if (!answer) fields[`check:${key}`] = 'Mark it fulfilled or not fulfilled.';
        else if (!answer.ok && answer.note.length < SCREEN_NOTE_MIN) fields[`note:${key}`] = 'Say what is wrong or missing.';
        return { id: key, label, required, ok: answer?.ok ?? false, note: answer?.note ?? '' };
      });
      if (Object.keys(fields).length) {
        throw new RuleException('Mark every requirement, and say what is wrong where it is not fulfilled.', fields);
      }
      const outcome = screeningOutcome(checks);
      if (outcome !== MEETS && input.note.length < REASON_MIN) {
        throw new RuleException('Say in a few words why the applicant does not qualify.', { note: 'Give the reason (5 characters or more).' });
      }
      await tx.candidate.update({
        where: { id: candidateId },
        data: { screening: { by: actor.name, role: actor.roleShortName, at: new Date().toISOString(), checks, outcome, note: input.note } },
      });
      const row = await this.elections.save(tx, actor, id, {});
      await this.elections.log(tx, actor, row, `Screened ${candidate.name} in ${row.id}`, `${candidate.position} · ${outcome}${input.note ? ` · ${input.note}` : ''}`);
      return { message: `${candidate.name}: ${outcome.toLowerCase()}.`, election: await this.elections.view(actor, row, tx) };
    });
  }

  /** Who applied for each position; members see only the published list. */
  async candidates(id: string): Promise<CandidatesByPositionDto[]> {
    const actor = await this.actors.authorize('governance.candidates.view', 'governance.candidates.check', 'governance.election.view', 'governance.vote.cast');
    const sees = (await this.actors.can('governance.candidates.view')) || (await this.actors.can('governance.candidates.check'));
    const { item, register } = await this.db.$transaction(async (tx) => {
      const found = await this.elections.find(tx, actor, id);
      return { item: found, register: await this.register(tx, found.cooperativeId, found.candidates) };
    });
    const listed = PUBLISHED_LIST.includes(item.status);
    if (!sees && !listed) throw RuleException.forbidden('The candidates are shown once the Chair publishes the list.');
    const shown = beforePublication(item.status) ? [] : item.candidates.filter((entry) => sees || entry.status === 'Approved');
    return item.positions.map((position) => ({
      position,
      candidates: shown
        .filter((entry) => entry.position === position)
        .map((entry) => ({
          id: entry.id,
          memberId: register.get(entry.name) ?? '',
          memberNumber: register.get(entry.name) ?? '',
          name: entry.name,
          appliedAt: iso(entry.submittedAt),
          status: APPLICATION_STATUS[entry.status] ?? 'Applied',
          reason: entry.status === 'Withdrawn' ? entry.withdrawReason : ['Declined', 'Claim'].includes(entry.status) ? entry.claim : '',
        })),
    }));
  }

  // ── Elected leaders sent to RCA ──────────────────────────────────────

  async submission(id: string): Promise<LeadersSubmissionDto> {
    const actor = await this.actors.authorize('governance.candidates.submit', 'governance.election.view', 'governance.leaders.approve');
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      const saved = await tx.leadersSubmission.findUnique({ where: { electionId: id } });
      if (saved) return submissionDto(saved);
      return {
        electionId: id,
        status: 'Not submitted',
        leaders: item.status === 'Results published' ? await this.leaders(tx, item) : [],
        termStart: '',
        termEnd: '',
        note: '',
        submittedBy: '',
        submittedAt: '',
        reviewedBy: '',
        reviewedAt: '',
        comments: '',
      };
    });
  }

  /** Only the winners go to RCA, and only once the members have seen the results. */
  async submitLeaders(id: string, input: SubmitLeadersDto) {
    const actor = await this.actors.authorize('governance.candidates.submit');
    if (input.termEnd <= input.termStart) {
      throw new RuleException('The term must end after it starts.', { termEnd: 'The end must be after the start.' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      if (item.status !== 'Results published') {
        throw RuleException.conflict('The elected leaders are sent to RCA once the results are published.');
      }
      const saved = await tx.leadersSubmission.findUnique({ where: { electionId: id } });
      if (saved && saved.status !== 'Returned with comments') {
        throw RuleException.conflict(saved.status === 'Approved by RCA' ? 'RCA already approved these leaders.' : 'The leaders are already with RCA.');
      }
      const unresolved = electionResults(item).filter((result) => !result.winner);
      if (unresolved.length) {
        throw RuleException.conflict(`No single winner yet (a tie or no votes) for: ${unresolved.map((result) => result.position).join(', ')}.`);
      }
      const data = {
        cooperativeId: item.cooperativeId,
        status: 'Submitted to RCA',
        leaders: await this.leaders(tx, item),
        termStart: toDay(input.termStart),
        termEnd: toDay(input.termEnd),
        note: input.note,
        submittedBy: actor.name,
        submittedAt: new Date(),
        reviewedBy: '',
        reviewedAt: null,
        comments: '',
      };
      const row = await tx.leadersSubmission.upsert({ where: { electionId: id }, create: { electionId: id, ...data }, update: data });
      await this.elections.log(tx, actor, item, `Submitted the elected leaders to RCA (${item.id})`, `Term ${input.termStart} to ${input.termEnd}${capacity(actor)}`);
      await this.notices.toNational(tx, 'governance.leaders.approve', notice(item, 'Elected leaders to approve', `${item.title}: ${data.leaders.length} elected leaders to check.`));
      return { message: 'The elected leaders are submitted to RCA.', submission: submissionDto(row) };
    });
  }

  /** RCA approves the elected leaders, or returns them with comments for the Chair. */
  async decideLeaders(id: string, { decision, comments }: DecideLeadersDto) {
    const actor = await this.actors.authorize('governance.leaders.approve');
    if (decision === 'return' && comments.length < REASON_MIN) {
      throw new RuleException('Say what the cooperative must correct (5 characters or more).', { comments: 'Required to return the list.' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.elections.find(tx, actor, id);
      const saved = await tx.leadersSubmission.findUnique({ where: { electionId: id } });
      if (!saved) throw RuleException.notFound('The elected leaders were not submitted yet.');
      if (saved.status !== 'Submitted to RCA') throw RuleException.conflict('RCA already answered this submission.');
      const approved = decision === 'approve';
      const row = await tx.leadersSubmission.update({
        where: { electionId: id },
        data: { status: approved ? 'Approved by RCA' : 'Returned with comments', reviewedBy: actor.name, reviewedAt: new Date(), comments },
      });
      await this.elections.log(tx, actor, item, `${approved ? 'Approved' : 'Returned'} the elected leaders of ${item.id}`, comments ? `Comments: ${comments}` : '');
      await this.notices.toPerson(
        tx,
        item.cooperativeId,
        saved.submittedBy,
        approved
          ? notice(item, 'RCA approved the elected leaders', `${item.title}: the leaders are validated.`)
          : notice(item, 'RCA returned the elected leaders', `${item.title}: ${comments}`),
      );
      return { message: approved ? 'The elected leaders are approved.' : 'The elected leaders are returned to the cooperative.', submission: submissionDto(row) };
    });
  }

  /** The winner of each position, with their place in the members' register. */
  private async leaders(tx: Tx, item: ElectionRow): Promise<LeadersSubmissionDto['leaders']> {
    const won = electionResults(item).flatMap(({ position, winner, total }) => (winner ? [{ position, winner, total }] : []));
    const register = await this.register(
      tx,
      item.cooperativeId,
      won.map(({ winner }) => winner),
    );
    return won.map(({ position, winner, total }) => ({
      position,
      memberId: register.get(winner.name) ?? '',
      memberNumber: register.get(winner.name) ?? '',
      name: winner.name,
      votes: winner.votes,
      sharePercent: Math.round((winner.votes / total) * 100),
    }));
  }

  /** Membership numbers by name. */
  private async register(tx: Tx, cooperativeId: string, people: Pick<Candidate, 'name'>[]) {
    const names = [...new Set(people.map((person) => person.name))];
    if (!names.length) return new Map<string, string>();
    const rows = await tx.member.findMany({ where: { cooperativeId, name: { in: names } }, select: { id: true, name: true } });
    return new Map(rows.map((row) => [row.name, row.id]));
  }
}

/** The points the Committee asks to change, as the Secretary reads them. */
const toChange = ({ verification }: ElectionStatusChangeDto) =>
  [verification?.note ?? '', ...(verification?.checks ?? []).filter((check) => !check.ok).map((check) => `${check.label}: ${check.note}`)].filter(Boolean).join(' · ');

const submissionDto = (row: LeadersSubmission): LeadersSubmissionDto => ({
  electionId: row.electionId,
  status: row.status as LeadersSubmissionDto['status'],
  leaders: row.leaders as LeadersSubmissionDto['leaders'],
  termStart: day(row.termStart),
  termEnd: day(row.termEnd),
  note: row.note,
  submittedBy: row.submittedBy,
  submittedAt: iso(row.submittedAt),
  reviewedBy: row.reviewedBy,
  reviewedAt: iso(row.reviewedAt),
  comments: row.comments,
});
