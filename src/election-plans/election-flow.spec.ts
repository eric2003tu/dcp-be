import type { AccessService } from '../access/access.service.js';
import type { ActorService } from '../access/actor.service.js';
import { activities } from '../access/permissions.js';
import { roles, type BuiltInRoleId } from '../access/roles.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { AppealsService } from './appeals.service.js';
import { CandidatesService } from './candidates.service.js';
import type { ElectionPlanInputDto } from './dto/election-plan.dto.js';
import { ElectionPlansService } from './election-plans.service.js';
import { memoryTable, type Row } from '../../test/memory-table.js';
import { PlanPeopleService } from './plan-people.service.js';
import { DEFAULT_SETS, RequirementsService } from './requirements.service.js';
import { VotingService } from './voting.service.js';

const COOP = 'coop-1';
/** Everyone of the cooperative: [account, name, role]; the nth one is member ABK-n. */
const PEOPLE: [string, string, BuiltInRoleId][] = [
  ['secretary', 'Eric', 'bod-secretary'],
  ['chair', 'Emmanuel', 'bod-chairperson'],
  ['vice', 'Claudine', 'bod-vice-chairperson'],
  ['committee', 'Jean', 'sc-chairperson'],
  ['member', 'Jeanne', 'member'],
  ['other', 'Damascene', 'member'],
  ['third', 'Odette', 'member'],
];

const START = new Date('2027-01-04T08:00:00.000Z');
/** An instant `days` after the start. */
const at = (days: number, hour = 8) => new Date(Date.UTC(2027, 0, 4 + days, hour)).toISOString();
const goTo = (days: number, hour = 8) => vi.setSystemTime(new Date(at(days, hour)));

const input = (data: Partial<ElectionPlanInputDto> = {}): ElectionPlanInputDto => ({
  title: 'Board election 2027',
  description: '',
  cooperativeId: '',
  venue: 'Cooperative hall',
  zone: 'Africa/Kigali',
  positions: [{ id: 'p1', title: 'Chairperson of the Board', seats: 1, maxCandidates: null, requirementIds: ['r-id', 'r-shares', 'r-cv'] }],
  dates: {
    invitation: at(1),
    applicationDeadline: at(5),
    verificationDeadline: at(8),
    electionDate: at(12).slice(0, 10),
    votingStart: at(12),
    votingEnd: at(12, 15),
  },
  boardMemberIds: [],
  quorumRule: '2/3 of the members',
  snapshotDate: '',
  instructions: '',
  allowAbstain: true,
  nominationsEnabled: false,
  requirementsVersion: 1,
  ...data,
});

function setup({ paid = 1 } = {}) {
  const electionPlan = memoryTable(() => ({
    createdAt: new Date(),
    updatedAt: new Date(),
    status: 'Planning',
    version: 1,
    revertReason: '',
    seen: null,
    previous: null,
    invitationMessage: '',
    lockedPositions: [],
    voters: null,
  }));
  const planOf = (row: Row) => ({ plan: electionPlan.rows.find((plan) => plan['id'] === row['planId']) });
  const planAppeal: ReturnType<typeof memoryTable> = memoryTable(
    () => ({ status: 'Submitted', submittedAt: new Date(), decidedAt: null, decidedBy: '', decisionReason: '' }),
    (row) => {
      const application = planApplication.rows.find((item) => item['id'] === row['applicationId'])!;
      return { application: { ...application, ...planOf(application) } };
    },
  );
  const planApplication: ReturnType<typeof memoryTable> = memoryTable(
    () => ({ status: 'Submitted', reason: '', submittedAt: new Date(), decision: null, outcome: null, photo: null }),
    (row) => ({ ...planOf(row), appeals: planAppeal.rows.filter((item) => item['applicationId'] === row['id'] && item['status'] === 'Submitted') }),
  );
  const account = memoryTable();
  for (const [id, name, role] of [...PEOPLE, ['cashier', 'Alice', 'cashier']] as typeof PEOPLE) {
    account.rows.push({ id, name, role, cooperativeId: COOP, status: 'Active', phone: '', email: `${id}@dcs.test`, unit: '' });
  }
  const member = memoryTable();
  PEOPLE.forEach(([, name], index) =>
    member.rows.push({ id: `ABK-${index + 1}`, cooperativeId: COOP, name, status: 'Active', joined: new Date('2025-01-01'), nida: 'Verified', shares: 10, phone: '', email: '' }),
  );
  let sequence = 0;
  const db = {
    // Row locks, the reference counter, and roles held in other cooperatives (none).
    $queryRaw: vi.fn((sql: readonly string[] | { sql: string }) => {
      const text = JSON.stringify(sql);
      if (text.includes('regexp_replace')) return Promise.resolve([]);
      return Promise.resolve([{ found: 1, value: text.includes('Counter') ? ++sequence : 1 }]);
    }),
    $executeRaw: vi.fn(),
    $transaction: (work: (tx: unknown) => unknown): Promise<unknown> => Promise.resolve(work(db)),
    electionPlan,
    planApplication,
    planAppeal,
    planSuggestion: memoryTable(() => ({ at: new Date() })),
    planInvitation: memoryTable(() => ({ at: new Date() })),
    planVote: memoryTable(() => ({ at: new Date() })),
    planTally: memoryTable(),
    electionRequirementVersion: memoryTable(() => ({ savedAt: new Date() })),
    account,
    member,
    cooperative: {
      findMany: () => Promise.resolve([{ id: COOP, name: 'Abahuzamugambi' }]),
      findUniqueOrThrow: () => Promise.resolve({ shareValue: 1000 }),
    },
    sharePayment: { groupBy: () => Promise.resolve(PEOPLE.map(([, name]) => ({ member: name, _sum: { amount: 10_000 * paid } }))) },
  };

  // The real matrix decides who may do what.
  let who: { id: string; name: string; role: BuiltInRoleId } = { id: 'secretary', name: 'Eric', role: 'bod-secretary' };
  const level = (key: string) => activities.find((activity) => activity.key === key)?.access[who.role] ?? null;
  const actors = {
    authorize: (...keys: string[]) => {
      const held = keys.map(level).find(Boolean);
      if (!held) return Promise.reject(RuleException.forbidden('Not allowed.'));
      const { shortName, group, scope } = roles[who.role];
      const national = scope === 'national';
      return Promise.resolve({ ...who, roleShortName: shortName, group, cooperativeId: national ? '' : COOP, scope: national ? 'all' : [COOP], level: held });
    },
    can: (key: string) => Promise.resolve(level(key) !== null),
    levelOf: level,
  } as unknown as ActorService;
  const audit = { log: vi.fn(), record: vi.fn(), historyFor: () => Promise.resolve({}) } as unknown as AuditService;
  const notices = { toHolders: vi.fn(), toPerson: vi.fn(), toOverseers: vi.fn().mockResolvedValue([{ name: 'Grace', role: 'RCA Staff' }]) };
  const notifier = { people: vi.fn().mockResolvedValue(undefined) };
  const files = {
    attach: (_tx: unknown, _actor: unknown, { added }: { added: string[] }) =>
      Promise.resolve(added.map((id) => ({ id, name: `${id}.pdf`, mime: 'application/pdf', size: 10, docType: 'Document', uploadedBy: who.name, uploadedAt: '' }))),
  };
  const access = { hasRole: () => true, role: (id: BuiltInRoleId) => roles[id] } as unknown as AccessService;

  const [prisma, notes, mail, documents] = [db, notices, notifier, files] as unknown as [PrismaService, NoticesService, Notifier, FilesService];
  const people = new PlanPeopleService(prisma, access);
  const requirements = new RequirementsService(prisma, actors, audit);
  const plans = new ElectionPlansService(prisma, actors, audit, people, requirements, notes, mail);
  const candidates = new CandidatesService(prisma, actors, audit, plans, people, requirements, documents, notes, mail);
  const appeals = new AppealsService(prisma, actors, audit, plans, candidates, documents, notes, mail);
  const voting = new VotingService(prisma, actors, audit, plans, people);

  const as = (id: string) => {
    const found = PEOPLE.find(([key]) => key === id);
    who = found ? { id, name: found[1], role: found[2] } : { id, name: 'Grace', role: id as BuiltInRoleId };
  };
  /** A plan of the Secretary, known as EP. */
  const draft = async (data: Partial<ElectionPlanInputDto> = {}) => {
    as('secretary');
    await plans.create(input(data));
    electionPlan.rows[0]!['id'] = 'EP';
  };
  /** The published plan, with applications open. */
  const open = async (data: Partial<ElectionPlanInputDto> = {}) => {
    await draft(data);
    await plans.send('EP');
    as('committee');
    await plans.forward('EP');
    as('chair');
    await plans.approve('EP');
    await plans.publish('EP', 'Please come and take part.');
    goTo(2);
  };
  const apply = async (id: string, { key = null, documents: given = { cv: `cv-${id}` } }: { key?: string | null; documents?: { cv?: string } } = {}) => {
    as(id);
    return (await candidates.apply({ planId: 'EP', positionId: 'p1', documents: given, photoFileId: null }, key)).application;
  };
  const decide = (applicationId: string, decision: 'Qualified' | 'Not qualified', failedRequirementIds: string[] = []) => {
    as('committee');
    return candidates.decide(applicationId, { applicationId, decision, failedRequirementIds });
  };
  /** From applications open to voting open, with these people accepted. */
  const openVoting = async (accepted: string[]) => {
    const ids: string[] = [];
    for (const id of accepted) ids.push((await apply(id)).id);
    goTo(6);
    for (const id of ids) await decide(id, 'Qualified');
    await candidates.submit('EP', 'p1');
    await candidates.confirm('EP');
    as('chair');
    await plans.publishCandidates('EP');
    goTo(12, 9);
    return ids;
  };
  const vote = (applicationId: string | null, key: string | null = null) => voting.vote('EP', { positionId: 'p1', applicationId }, key);
  return { as, draft, open, apply, decide, openVoting, vote, plans, candidates, appeals, voting, requirements, people, db, notices, notifier, plan: () => electionPlan.rows[0]! };
}

describe('election plan flow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('goes from the Secretary to the Committee, the Chair and the members', async () => {
    const { open, plans, as, notices } = setup();
    await open();
    as('member');
    const [plan] = await plans.list();
    expect(plan).toMatchObject({ status: 'Applications Open', invitationMessage: 'Please come and take part.', cooperativeName: 'Abahuzamugambi', audit: [] });
    expect(plan!.statusDates['Applications Open']).toBe(at(1));
    expect(notices.toHolders.mock.calls.map((call) => call[2] as string)).toEqual([
      'governance.election.verify',
      'governance.election.approve',
      'governance.vote.cast',
      'governance.candidates.nominate',
    ]);
  });

  it('refuses each step to anyone else and out of turn', async () => {
    const { draft, plans, as } = setup();
    as('chair');
    await expect(plans.create(input())).rejects.toMatchObject({ status: 403 });
    await draft();
    as('member');
    await expect(plans.get('EP')).rejects.toMatchObject({ status: 404 });
    as('committee');
    await expect(plans.update('EP', input())).rejects.toMatchObject({ status: 409 });
    await expect(plans.forward('EP')).rejects.toMatchObject({ status: 409 });
    as('chair');
    await expect(plans.approve('EP')).rejects.toMatchObject({ status: 409 });
  });

  it('names the problems of an incomplete plan, and refuses it after the invitation date', async () => {
    const { draft, plans } = setup();
    await draft({ venue: '', positions: [] });
    await expect(plans.send('EP')).rejects.toMatchObject({ status: 422, fields: { venue: 'Venue is required.', positions: 'Add at least one position.' } });
    await plans.update('EP', input());
    goTo(1);
    await expect(plans.send('EP')).rejects.toMatchObject({ status: 409 });
  });

  it('keeps what the Chair saw when a reverted plan is forwarded again', async () => {
    const { draft, plans, as } = setup();
    await draft();
    await plans.send('EP');
    as('committee');
    expect((await plans.forward('EP')).plan).toMatchObject({ version: 1, previous: null });
    as('chair');
    await expect(plans.revert('EP', ' no ')).rejects.toMatchObject({ status: 422 });
    await plans.revert('EP', 'Use the sector hall.');
    as('committee');
    expect((await plans.get('EP')).revertReason).toBe('Use the sector hall.');
    await plans.update('EP', input({ venue: 'Sector hall' }));
    const { plan } = await plans.forward('EP');
    expect(plan).toMatchObject({ version: 2, venue: 'Sector hall', previous: { venue: 'Cooperative hall' } });
    expect(plan.revertReason).toBeUndefined();
  });

  it('takes one application per position, and gives a repeated request the same one', async () => {
    const { open, apply, db } = setup();
    await open();
    await expect(apply('member', { documents: {} })).rejects.toMatchObject({ status: 422, fields: { cv: 'Required.' } });
    const application = await apply('member', { key: 'first' });
    expect(application).toMatchObject({ status: 'Submitted', candidate: { number: 'ABK-5' }, documents: [{ docType: 'CV' }] });
    expect(application.checks.map((check) => `${check.requirementId} ${check.result}`)).toEqual(['r-id pass', 'r-cv pending', 'r-shares pass']);
    expect((await apply('member', { key: 'first' })).id).toBe(application.id);
    await expect(apply('member', { key: 'second' })).rejects.toMatchObject({ status: 422 });
    expect(db.planApplication.rows).toHaveLength(1);
  });

  it('refuses a candidate whose share capital is not paid', async () => {
    const { open, apply, candidates, as } = setup({ paid: 0.5 });
    await open();
    as('member');
    expect((await candidates.checks('EP')).find((check) => check.requirementId === 'r-shares')).toMatchObject({ result: 'fail' });
    await expect(apply('member')).rejects.toMatchObject({ status: 422 });
  });

  it('counts suggestions without saying who made them', async () => {
    const { open, as, candidates, apply, notices } = setup();
    const suggest = (personId: string, key: string | null = null) => candidates.suggest('EP', { positionId: 'p1', personId }, key);
    await open();
    as('member');
    await expect(suggest('ABK-5')).rejects.toMatchObject({ status: 409 });
    await suggest('ABK-6', 'tap');
    expect(await suggest('ABK-6', 'tap')).toMatchObject({ count: 1 });
    await expect(suggest('ABK-7', 'other')).rejects.toMatchObject({ status: 409 });
    expect(notices.toPerson).toHaveBeenCalledWith(
      expect.anything(),
      COOP,
      'Damascene',
      expect.objectContaining({ title: 'You were suggested for Chairperson of the Board' }),
    );
    expect((await apply('other')).suggestions).toBe(1);
    await apply('third');
    expect(await candidates.suggestions('EP')).toEqual([expect.objectContaining({ count: 1, mine: false, applied: true })]);
    await expect(suggest('ABK-6')).rejects.toMatchObject({ status: 409 });
  });

  it('makes the decisions of a position final and tells each member why', async () => {
    const { open, apply, decide, candidates, as, notices, db } = setup();
    await open();
    const first = await apply('member');
    const second = await apply('other');
    const own = await apply('committee');
    await expect(decide(own.id, 'Qualified')).rejects.toMatchObject({ status: 403 });
    await candidates.withdraw(own.id, 'I stay in the Committee.');
    await decide(first.id, 'Qualified');
    await expect(decide(second.id, 'Not qualified')).rejects.toMatchObject({ status: 422 });
    await expect(candidates.submit('EP', 'p1')).rejects.toMatchObject({ status: 422 });
    goTo(6);
    await expect(candidates.submit('EP', 'p1')).rejects.toThrow('Decide every candidate first (1 left).');
    await decide(second.id, 'Not qualified', ['r-cv']);
    await expect(candidates.confirm('EP')).rejects.toMatchObject({ status: 409 });
    as('committee');
    await candidates.submit('EP', 'p1');
    expect(db.planApplication.rows.map((row) => [row['status'], row['reason']])).toEqual([
      ['Qualified', ''],
      ['Not qualified', 'Not met: CV.'],
      ['Withdrawn', 'I stay in the Committee.'],
    ]);
    expect(notices.toPerson.mock.calls.map((call) => [call[2] as string, (call[3] as { title: string }).title])).toEqual([
      ['Jeanne', 'You are a candidate for Chairperson of the Board'],
      ['Damascene', 'You are not a candidate for Chairperson of the Board'],
    ]);
    await expect(decide(second.id, 'Qualified')).rejects.toMatchObject({ status: 409 });
    expect((await candidates.confirm('EP')).plan.status).toBe('Candidates confirmed');
  });

  it('shows members the accepted candidates only, once published, without their documents', async () => {
    const { open, apply, openVoting, candidates, as } = setup();
    await open();
    const changed = await apply('third');
    expect(await candidates.forPlan('EP')).toEqual([]);
    await candidates.withdraw(changed.id, 'Changed my mind.');
    await openVoting(['member']);
    as('other');
    expect(await candidates.forPlan('EP')).toEqual([
      expect.objectContaining({ status: 'Qualified', candidate: expect.objectContaining({ name: 'Jeanne' }), documents: [], checks: [] }),
    ]);
    // Those who check candidates or decide appeals read the documents.
    for (const reader of ['committee', 'chair'] as const) {
      as(reader);
      expect((await candidates.forPlan('EP')).map((row) => row.documents.length)).toEqual([1, 1]);
    }
  });

  it('makes a candidate of a member whose appeal is upheld before voting', async () => {
    const { open, apply, decide, candidates, appeals, as, db } = setup();
    await open();
    const application = await apply('member');
    goTo(6);
    await decide(application.id, 'Not qualified', ['r-cv']);
    await candidates.submit('EP', 'p1');
    as('member');
    const request = { applicationId: application.id, reason: 'My CV was complete.', fileIds: [] };
    const { appeal } = await appeals.create(request);
    expect(appeal).toMatchObject({ status: 'Submitted', committeeReasons: ['Not met: CV.'], notified: [{ name: 'Grace', role: 'RCA Staff' }] });
    await expect(appeals.create(request)).rejects.toMatchObject({ status: 409 });
    as('other');
    await expect(appeals.get(appeal.id)).rejects.toMatchObject({ status: 404 });
    const upheld = { decision: 'Upheld' as const, reason: 'The CV is complete.' };
    as('committee');
    await expect(appeals.decide(appeal.id, upheld)).rejects.toMatchObject({ status: 403 });
    as('rca-staff');
    expect((await appeals.decide(appeal.id, upheld)).appeal).toMatchObject({ status: 'Upheld', decidedBy: 'Grace' });
    expect(db.planApplication.rows[0]).toMatchObject({ status: 'Qualified', reason: '', decision: null });
    await expect(appeals.decide(appeal.id, upheld)).rejects.toMatchObject({ status: 409 });
  });

  it('counts each member once and never keeps what they chose', async () => {
    const { open, openVoting, vote, voting, as, db } = setup();
    await open();
    const [first, second] = await openVoting(['member', 'other']);
    as('third');
    expect((await voting.ballot('EP')).positions[0]).toMatchObject({ voted: false, candidates: [{ name: 'Jeanne' }, { name: 'Damascene' }] });
    const receipt = await vote(first!, 'tap');
    expect(await vote(second!, 'tap')).toEqual(receipt);
    await expect(vote(second!, 'again')).rejects.toMatchObject({ status: 409 });
    expect(JSON.stringify(db.planVote.rows)).not.toContain(first);
    expect(db.planTally.rows).toEqual([{ planId: 'EP', positionId: 'p1', applicationId: first, votes: 1 }]);
    as('committee');
    expect(await voting.tally('EP')).toMatchObject({ eligible: 7, voted: [{ name: 'Odette' }], positions: null });
    await expect(voting.requestResults('EP')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a vote for nobody when abstaining is off, from outside the voters list, and after the end', async () => {
    const { open, openVoting, vote, as, db, plan } = setup();
    await open({ allowAbstain: false });
    const [candidate] = await openVoting(['member']);
    as('other');
    await expect(vote(null)).rejects.toMatchObject({ status: 400 });
    await expect(vote('APP-OTHER')).rejects.toMatchObject({ status: 400 });
    plan()['voters'] = (plan()['voters'] as { name: string }[]).filter((person) => person.name !== 'Damascene');
    await expect(vote(candidate!)).rejects.toMatchObject({ status: 403 });
    as('third');
    goTo(12, 15);
    await expect(vote(candidate!)).rejects.toMatchObject({ status: 409 });
    expect(db.planVote.rows).toEqual([]);
  });

  it('has the Committee count and the Chair publish the elected team', async () => {
    const { open, openVoting, vote, voting, as, notifier } = setup();
    await open();
    const [first, second] = (await openVoting(['member', 'other'])) as [string, string];
    for (const [id, choice] of [['member', first], ['third', first], ['other', second], ['vice', null]] as const) {
      as(id);
      await vote(choice);
    }
    goTo(13);
    as('member');
    await expect(voting.results('EP')).rejects.toMatchObject({ status: 409 });
    as('committee');
    expect((await voting.tally('EP')).positions).toEqual([
      expect.objectContaining({ abstain: 1, candidates: [expect.objectContaining({ votes: 2 }), expect.objectContaining({ votes: 1 })] }),
    ]);
    await voting.requestResults('EP');
    await expect(voting.publishResults('EP')).rejects.toMatchObject({ status: 403 });
    as('chair');
    expect((await voting.results('EP')).officer).toMatchObject({ voted: 4, notVoted: 3 });
    expect((await voting.publishResults('EP')).plan.status).toBe('Results Published');
    as('member');
    const results = await voting.results('EP');
    expect(results).toMatchObject({ eligible: 7, participation: 4, officer: null });
    expect(results.positions[0]!.candidates).toEqual([
      expect.objectContaining({ name: 'Jeanne', votes: 2, percent: 66.7, passed: true }),
      expect.objectContaining({ name: 'Damascene', votes: 1, passed: false }),
    ]);
    await vi.waitFor(() =>
      expect(notifier.people).toHaveBeenLastCalledWith(COOP, expect.anything(), expect.objectContaining({ subject: 'Results: Board election 2027' })),
    );
    expect((notifier.people.mock.lastCall![2] as { lines: string[] }).lines).toContain('Chairperson of the Board: Jeanne.');
  });

  it('keeps the first answer to an invitation and gives the Chair counts only', async () => {
    const { open, voting, as } = setup();
    await open();
    as('member');
    await expect(voting.answer('EP', { answer: 'Declined', reason: '' })).rejects.toMatchObject({ status: 422 });
    const first = await voting.answer('EP', { answer: 'Accepted', reason: '' });
    expect(await voting.answer('EP', { answer: 'Declined', reason: 'Travelling that day' })).toEqual(first);
    as('other');
    await voting.answer('EP', { answer: 'Declined', reason: 'Travelling that day' });
    await expect(voting.invitationSummary('EP')).rejects.toMatchObject({ status: 403 });
    as('chair');
    expect(await voting.invitationSummary('EP')).toEqual({
      planId: 'EP',
      invited: 7,
      accepted: 1,
      declined: 1,
      noAction: 5,
      reasons: [{ reason: 'Travelling that day', count: 1 }],
      quorum: { rule: '2/3 of the members', required: 5, confirmed: 1 },
    });
  });

  it('lists as voters the active members on the register on the snapshot date', async () => {
    const { people, db } = setup();
    db.member.rows[4]!['joined'] = new Date('2027-01-03');
    db.member.rows[5]!['status'] = 'Inactive';
    const voters = await people.voters({ cooperativeId: COOP, snapshotDate: new Date('2027-01-01'), voters: null });
    expect(voters.map((person) => person.name)).toEqual(['Claudine', 'Emmanuel', 'Eric', 'Jean', 'Odette']);
  });

  it('saves requirements as a new version and keeps the one plans were made with', async () => {
    const { requirements, as, db } = setup();
    const sets = structuredClone(DEFAULT_SETS.slice(0, 1));
    as('chair');
    await expect(requirements.save({ sets })).rejects.toMatchObject({ status: 403 });
    as('system-admin');
    // What DCS checks itself follows from the kind, whatever is sent.
    Object.assign(sets[0]!.requirements.find((item) => item.id === 'r-shares')!, { automatic: false, document: 'cv' });
    const { version } = await requirements.save({ sets });
    expect(version.version).toBe(2);
    expect(version.sets).toEqual(DEFAULT_SETS.slice(0, 1));
    expect(db.electionRequirementVersion.rows.map((row) => row['version'])).toEqual([1, 2]);
  });
});
