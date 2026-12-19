import { day } from '../../common/dates.js';
import { applicationPhase } from '../../governance/election-plan.js';
import { meetingPage } from '../../governance/meeting-notices.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { encoded, OLDEST, source, type Decide, type Source, type WaitingContext } from '../waiting.js';

const ELECTIONS = '/governance/elections';
const MEETINGS = '/governance/meetings';
const COMMITTEE = '/governance/committee-review';

type About = Pick<Source, 'key' | 'permission' | 'one' | 'many' | 'todo' | 'detail' | 'ownOffice'> & { decide?: Decide; href?: string };

/** An election at one step. `page` is the page of the election the step is done on. */
const election = (
  about: About,
  where: (ctx: WaitingContext) => Prisma.ElectionWhereInput,
  { page = '', from = () => '' }: { page?: string; from?: (item: Prisma.ElectionModel) => string } = {},
): Source =>
  source({
    module: 'governance',
    href: ELECTIONS,
    ...about,
    where: (ctx) => ({ ...ctx.scope, ...where(ctx) }),
    count: (db, wanted) => db.election.count({ where: wanted }),
    find: (db, wanted, take) => db.election.findMany({ where: wanted, take, orderBy: OLDEST }),
    row: (item) => ({
      ref: item.id,
      title: item.title,
      from: from(item),
      at: item.updatedAt,
      due: item.votingDay,
      href: page ? `${ELECTIONS}/${encodeURIComponent(item.id)}/${page}` : ELECTIONS,
    }),
  });

/** The day of an election plan, '' while it is not chosen. */
const electionDate = (dates: Prisma.JsonValue) => (dates as { electionDate?: string } | null)?.electionDate || null;

/** An election plan (governance flow) at one step. */
const plan = (about: About, where: (ctx: WaitingContext) => Prisma.ElectionPlanWhereInput): Source =>
  source({
    module: 'governance',
    href: ELECTIONS,
    ...about,
    where: (ctx) => ({ ...ctx.scope, ...where(ctx) }),
    count: (db, wanted) => db.electionPlan.count({ where: wanted }),
    find: (db, wanted, take) => db.electionPlan.findMany({ where: wanted, take, orderBy: OLDEST }),
    row: (item) => {
      const date = electionDate(item.dates);
      return {
        ref: item.id,
        title: item.title,
        from: item.updatedBy,
        at: item.updatedAt,
        due: date ? new Date(date) : null,
        href: about.href ?? `${ELECTIONS}/${encodeURIComponent(item.id)}`,
      };
    },
  });

const onElection = (steps: string[]): Decide => ({ path: (row) => `${ELECTIONS}/${encoded(row)}/{decision}`, decisions: steps, field: '' });
const status = (decisions: string[]): Decide => ({ path: (row) => `${ELECTIONS}/${encoded(row)}/status`, decisions, method: 'PATCH', field: 'to' });
const onPlan = (steps: string[]): Decide => ({ path: (row) => `/governance/election-plans/${encoded(row)}/{decision}`, decisions: steps, field: '' });

/** People who may be shown the steps of members: those of a cooperative. */
const inCooperative = (ctx: WaitingContext) => Boolean(ctx.person.cooperativeId);

export const GOVERNANCE_SOURCES: Source[] = [
  // ── Meetings and minutes ──────────────────────────────────────────────
  source({
    key: 'meetings',
    module: 'governance',
    permission: 'governance.meeting.invite',
    one: 'Meeting',
    many: 'Meetings',
    todo: 'to convene',
    detail: 'Prepared by the Secretary: publish it, or send it back',
    href: MEETINGS,
    decide: { path: (row) => `${MEETINGS}/${encoded(row)}/convene`, decisions: ['approve', 'return'] },
    where: ({ scope }) => ({ ...scope, status: 'Pending' }),
    count: (db, where) => db.meeting.count({ where }),
    find: (db, where, take) => db.meeting.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.id, title: item.title, from: item.submittedBy || item.createdBy, at: item.submittedAt ?? item.updatedAt, due: item.date, href: meetingPage(item.id) }),
  }),
  source({
    key: 'meetings-correct',
    module: 'governance',
    permission: 'governance.meeting.schedule',
    one: 'Meeting',
    many: 'Meetings',
    todo: 'to correct',
    detail: 'Sent back by the Chairperson, with the reason',
    href: MEETINGS,
    where: ({ scope }) => ({ ...scope, status: 'Reverted' }),
    count: (db, where) => db.meeting.count({ where }),
    find: (db, where, take) => db.meeting.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.id, title: item.title, from: item.updatedBy, at: item.updatedAt, due: item.date, href: meetingPage(item.id) }),
  }),
  source({
    key: 'invitations',
    module: 'governance',
    permission: 'governance.invitation.accept',
    one: 'Meeting invitation',
    many: 'Meeting invitations',
    todo: 'to answer',
    detail: 'Accept or decline, with a reason',
    href: MEETINGS,
    where: ({ scope, person }) => ({
      name: person.name,
      response: 'Pending',
      meeting: { ...scope, status: 'Scheduled', invitationsSentBy: { not: person.name } },
    }),
    count: (db, where) => db.meetingInvitee.count({ where }),
    find: (db, where, take) => db.meetingInvitee.findMany({ where, take, include: { meeting: true }, orderBy: { meeting: { date: 'asc' } } }),
    row: ({ meeting }) => ({
      ref: meeting.id,
      title: `${meeting.title}, ${day(meeting.date)}${meeting.time ? ` at ${meeting.time}` : ''}`,
      from: meeting.invitationsSentBy,
      at: meeting.invitationsSentAt ?? meeting.updatedAt,
      due: meeting.answerDeadline ?? meeting.date,
      href: meetingPage(meeting.id, '/respond'),
    }),
  }),
  source({
    key: 'minutes',
    module: 'governance',
    permission: 'governance.minutes.validate',
    one: 'Minutes',
    many: 'Minutes',
    todo: 'to validate',
    detail: 'Meeting minutes waiting for validation',
    href: '/governance/minutes',
    decide: { path: (row) => `/governance/minutes/${encoded(row)}/decision`, decisions: ['validate', 'return'] },
    where: ({ scope, person }) => ({ ...scope, status: 'Pending validation', takenBy: { not: person.name } }),
    count: (db, where) => db.minutes.count({ where }),
    find: (db, where, take) => db.minutes.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.id, title: item.meetingTitle, from: item.takenBy, at: item.updatedAt }),
  }),
  source({
    key: 'my-tasks',
    module: 'governance',
    permission: 'governance.minutes.view',
    one: 'Task',
    many: 'Tasks',
    todo: 'to do',
    detail: 'Given to you in a meeting',
    href: '/governance/minutes',
    where: ({ scope, person }) => ({ owner: person.name, done: false, status: { not: 'Cancelled' }, minutes: { ...scope, status: 'Validated' } }),
    count: (db, where) => db.minutesActionItem.count({ where }),
    find: (db, where, take) => db.minutesActionItem.findMany({ where, take, include: { minutes: true }, orderBy: { due: 'asc' } }),
    row: ({ minutes, ...item }) => ({ ref: item.id, title: item.task, from: minutes.takenBy, at: minutes.validatedAt ?? minutes.updatedAt, due: item.due }),
  }),

  // ── Elections: the plan, the candidates and the count ─────────────────
  election(
    {
      key: 'elections-correct',
      permission: 'governance.candidates.prepare',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to correct',
      detail: 'Sent back by the Supervisory Committee',
    },
    () => ({ status: 'Planning', note: { not: '' } }),
    { page: 'view' },
  ),
  election(
    {
      key: 'elections-verify',
      permission: 'governance.election.verify',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to verify',
      detail: 'Check its positions, dates and requirements',
      decide: status(['Plan review', 'Planning']),
      ownOffice: true,
    },
    () => ({ status: 'Committee review' }),
    { page: 'verify', from: (item) => item.createdBy },
  ),
  election(
    {
      key: 'elections-approve',
      permission: 'governance.election.approve',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to approve',
      detail: 'Verified by the Supervisory Committee',
      decide: status(['Nominations open', 'Committee review']),
      ownOffice: true,
    },
    () => ({ status: 'Plan review' }),
    { page: 'view', from: (item) => item.updatedBy },
  ),
  election(
    {
      key: 'applications-screen',
      permission: 'governance.candidates.prepare',
      one: 'Applications',
      many: 'Elections with applications',
      todo: 'to screen',
      detail: 'Check every requirement, then send them to the Committee',
    },
    () => ({ status: 'Nominations closed' }),
    { page: 'candidates' },
  ),
  election(
    {
      key: 'candidates-check',
      permission: 'governance.candidates.check',
      one: 'Candidate list',
      many: 'Candidate lists',
      todo: 'to verify',
      detail: 'Approve or reject each candidate the Secretary screened',
      decide: onElection(['send-to-board', 'return-candidates']),
    },
    () => ({ status: 'Candidates review' }),
    { page: 'candidates', from: (item) => item.updatedBy },
  ),
  election(
    {
      key: 'candidates-publish',
      permission: 'governance.election.approve',
      one: 'Candidate list',
      many: 'Candidate lists',
      todo: 'to publish',
      detail: 'Verified by the Supervisory Committee',
      decide: onElection(['approve-list', 'return']),
    },
    () => ({ status: 'Board review' }),
    { page: 'candidates', from: (item) => item.updatedBy },
  ),
  source({
    key: 'candidates',
    module: 'governance',
    permission: 'governance.candidates.review',
    one: 'Candidate',
    many: 'Candidates',
    todo: 'to review',
    detail: 'Candidate lists sent for review',
    href: ELECTIONS,
    decide: { path: (row) => `${ELECTIONS}/${encodeURIComponent(row.of ?? '')}/candidates/${encoded(row)}/review`, decisions: ['approve', 'claim'] },
    where: ({ scope }) => ({ status: 'Proposed', election: { ...scope, status: 'RCA review' } }),
    count: (db, where) => db.candidate.count({ where }),
    find: (db, where, take) => db.candidate.findMany({ where, take, include: { election: true }, orderBy: { submittedAt: 'asc' } }),
    row: ({ election: of, ...item }) => ({
      ref: item.id,
      of: of.id,
      title: `${item.name} (${item.position}), ${of.title}`,
      from: of.updatedBy,
      at: of.updatedAt,
      due: of.votingDay,
      href: `${ELECTIONS}/${encodeURIComponent(of.id)}/candidates`,
    }),
  }),
  election(
    {
      key: 'candidates-approved',
      permission: 'governance.candidates.submit',
      one: 'Candidate list approved by RCA',
      many: 'Candidate lists approved by RCA',
      todo: 'to publish',
      detail: 'Publish it to the members',
      decide: onElection(['publish']),
    },
    () => ({ status: 'Approved by RCA' }),
    { page: 'candidates' },
  ),
  election(
    {
      key: 'count-check',
      permission: 'governance.results.verify',
      one: 'Count',
      many: 'Counts',
      todo: 'to check',
      detail: 'Voting closed: check the votes and send the results to the Chair',
      decide: onElection(['verify-results']),
    },
    () => ({ status: 'Closed', resultsCheckedAt: null }),
  ),
  election(
    {
      key: 'results-publish',
      permission: 'governance.election.close',
      one: 'Results',
      many: 'Results',
      todo: 'to publish',
      detail: 'Checked by the Supervisory Committee',
      decide: onElection(['publish-results']),
      ownOffice: true,
    },
    () => ({ status: 'Closed', resultsCheckedAt: { not: null } }),
    { from: (item) => item.resultsCheckedBy },
  ),
  source({
    key: 'leaders',
    module: 'governance',
    permission: 'governance.leaders.approve',
    one: 'Elected leaders',
    many: 'Lists of elected leaders',
    todo: 'to approve',
    detail: 'Sent to RCA after the results',
    href: ELECTIONS,
    decide: { path: (row) => `${ELECTIONS}/${encoded(row)}/rca-submission/decision`, decisions: ['approve', 'return'] },
    where: ({ scope }) => ({ ...scope, status: 'Submitted to RCA' }),
    count: (db, where) => db.leadersSubmission.count({ where }),
    find: (db, where, take) => db.leadersSubmission.findMany({ where, take, include: { election: true }, orderBy: { submittedAt: 'asc' } }),
    row: ({ election: of, ...item }) => ({ ref: item.electionId, title: of.title, from: item.submittedBy, at: item.submittedAt }),
  }),

  // ── Election plans (governance flow) ──────────────────────────────────
  plan(
    {
      key: 'plans-verify',
      permission: 'governance.election.verify',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to verify and forward',
      detail: 'Check it, change what must change, then forward it to the Chair',
      decide: onPlan(['forward']),
      ownOffice: true,
    },
    () => ({ status: { in: ['Committee review', 'Reverted'] } }),
  ),
  plan(
    {
      key: 'plans-approve',
      permission: 'governance.election.approve',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to approve',
      detail: 'Verified by the Supervisory Committee',
      decide: onPlan(['approve', 'revert']),
      ownOffice: true,
    },
    () => ({ status: 'Pending' }),
  ),
  plan(
    {
      key: 'plans-publish',
      permission: 'governance.election.approve',
      one: 'Election plan',
      many: 'Election plans',
      todo: 'to publish',
      detail: 'Approved: publish it to invite the members',
      decide: onPlan(['publish', 'revert']),
      ownOffice: true,
    },
    () => ({ status: 'Approved' }),
  ),
  plan(
    {
      key: 'plan-candidates',
      permission: 'governance.candidates.check',
      one: 'Candidates',
      many: 'Elections with candidates',
      todo: 'to review',
      detail: 'Applications are closed: decide on each candidate',
      href: COMMITTEE,
    },
    () => ({ status: 'Applications Closed' }),
  ),
  plan(
    {
      key: 'plan-candidates-publish',
      permission: 'governance.candidates.submit',
      one: 'Candidates',
      many: 'Candidate lists',
      todo: 'to publish',
      detail: 'Confirmed by the Supervisory Committee',
      decide: onPlan(['publish-candidates']),
      ownOffice: true,
    },
    () => ({ status: 'Candidates confirmed' }),
  ),
  plan(
    {
      key: 'plan-results-check',
      permission: 'governance.results.verify',
      one: 'Count',
      many: 'Counts',
      todo: 'to check',
      detail: 'Voting closed: check the votes and send the results to the Chair',
      decide: onPlan(['results/request']),
    },
    () => ({ status: 'Voting Closed' }),
  ),
  plan(
    {
      key: 'plan-results-publish',
      permission: 'governance.election.close',
      one: 'Results',
      many: 'Results',
      todo: 'to publish',
      detail: 'Checked by the Supervisory Committee',
      decide: onPlan(['results/publish']),
      ownOffice: true,
    },
    () => ({ status: 'Results requested' }),
  ),
  source({
    key: 'appeals',
    module: 'governance',
    permission: 'governance.appeal.decide',
    one: 'Appeal',
    many: 'Appeals',
    todo: 'to decide',
    detail: 'Candidates the Supervisory Committee did not accept',
    href: '/governance/appeals',
    decide: { path: (row) => `/governance/appeals/${encoded(row)}/decision`, decisions: ['Upheld', 'Dismissed'] },
    where: ({ scope, person }) => ({ ...scope, status: 'Submitted', accountId: { not: person.id } }),
    count: (db, where) => db.planAppeal.count({ where }),
    find: (db, where, take) => db.planAppeal.findMany({ where, take, include: { application: { include: { plan: true } } }, orderBy: { submittedAt: 'asc' } }),
    row: ({ application, ...item }) => ({
      ref: item.id,
      title: application.plan.title,
      from: (application.person as { name?: string } | null)?.name ?? '',
      at: item.submittedAt,
      href: `/governance/appeals/${encodeURIComponent(item.id)}`,
    }),
  }),

  // ── What members do ───────────────────────────────────────────────────
  source({
    key: 'votes',
    module: 'governance',
    permission: 'governance.vote.cast',
    one: 'Election',
    many: 'Elections',
    todo: 'to vote in',
    detail: 'Voting is open: you vote once, for every position',
    href: ELECTIONS,
    where: (ctx) => (inCooperative(ctx) ? { ...ctx.scope, status: 'Voting', ballots: { none: { voterId: ctx.person.id } } } : null),
    count: (db, where) => db.election.count({ where }),
    find: (db, where, take) => db.election.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.id, title: item.title, from: '', at: item.openedAt ?? item.updatedAt, due: item.votingDay, href: `${ELECTIONS}/${encodeURIComponent(item.id)}/vote` }),
  }),
  source({
    key: 'plan-votes',
    module: 'governance',
    permission: 'governance.vote.cast',
    one: 'Election',
    many: 'Elections',
    todo: 'to vote in',
    detail: 'Voting is open: one vote for each position',
    href: ELECTIONS,
    where: (ctx) =>
      inCooperative(ctx)
        ? { ...ctx.scope, status: 'Voting Open', voters: { array_contains: [{ name: ctx.person.name }] }, votes: { none: { accountId: ctx.person.id } } }
        : null,
    count: (db, where) => db.electionPlan.count({ where }),
    find: (db, where, take) => db.electionPlan.findMany({ where, take, orderBy: OLDEST }),
    row: (item) => ({ ref: item.id, title: item.title, from: '', at: item.updatedAt, href: `${ELECTIONS}/${encodeURIComponent(item.id)}/vote` }),
  }),
  source({
    key: 'apply',
    module: 'governance',
    permission: 'governance.candidates.nominate',
    one: 'Election',
    many: 'Elections',
    todo: 'to apply for',
    detail: 'Apply as a candidate, or suggest a member',
    href: `${ELECTIONS}?tab=apply`,
    where: (ctx) =>
      inCooperative(ctx)
        ? { ...ctx.scope, status: 'Nominations open', candidates: { none: { addedById: ctx.person.id, name: ctx.person.name } } }
        : null,
    count: async (db, where) => (await db.election.findMany({ where })).filter((item) => applicationPhase(item) === 'open').length,
    find: async (db, where, take) => (await db.election.findMany({ where, orderBy: OLDEST })).filter((item) => applicationPhase(item) === 'open').slice(0, take),
    row: (item) => ({ ref: item.id, title: item.title, from: '', at: item.planPublishedAt ?? item.updatedAt, due: item.votingDay }),
  }),
  plan(
    {
      key: 'plan-apply',
      permission: 'governance.candidates.nominate',
      one: 'Election',
      many: 'Elections',
      todo: 'to apply for',
      detail: 'Apply as a candidate, or suggest a member',
    },
    ({ person }) => ({ status: 'Applications Open', applications: { none: { accountId: person.id } } }),
  ),
];
