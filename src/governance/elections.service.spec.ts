import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { ElectionStepsService } from './election-steps.service.js';
import { AUTO_CLOSED, ElectionsService } from './elections.service.js';
import type { RosterService } from './roster.service.js';

const NOW = new Date('2026-12-12T08:00:00.000Z'); // 10:00 in Kigali

const member = { id: 'acc-jeanne', name: 'Jeanne Uwase', cooperativeId: 'coop', scope: ['coop'], level: 'yes', roleShortName: 'Member' };

type Row = Record<string, unknown> & { candidates: Record<string, unknown>[]; ballots: Record<string, unknown>[]; participations: Record<string, unknown>[] };

const candidate = (data: Record<string, unknown>) => ({
  electionId: 'EL-2026-001',
  seq: 1,
  status: 'Approved',
  claim: '',
  replaces: '',
  addedBy: 'Eric Niyonzima',
  addedById: 'acc-eric',
  reviewedBy: '',
  votes: 0,
  statement: '',
  files: [],
  criteria: [],
  consent: '',
  consentAt: null,
  submittedAt: NOW,
  withdrawnAt: null,
  withdrawReason: '',
  evidence: [],
  screening: null,
  ...data,
});

/** A plan whose applications are open today (12 Dec 2026), with voting in January. */
const PLAN = {
  votingDay: new Date('2027-01-20T00:00:00.000Z'),
  applicationsOpen: '2026-12-01T08:00',
  applicationsClose: '2026-12-31T17:00',
  candidatesPublish: '2027-01-04T09:00',
  appealsOpen: '2027-01-04T09:00',
  appealsClose: '2027-01-08T17:00',
  officialListPublish: '2027-01-12T09:00',
  resultsPublish: '2027-01-21T10:00',
};

const election = (data: Partial<Row> = {}): Row => ({
  id: 'EL-2026-001',
  cooperativeId: 'coop',
  createdBy: 'Emmanuel Habimana',
  createdAt: NOW,
  updatedBy: 'Emmanuel Habimana',
  updatedAt: NOW,
  source: 'Entered in DCS',
  title: 'Board of Directors renewal',
  type: 'Board of Directors',
  positions: ['Chairperson', 'Secretary'],
  votingDay: new Date('2026-12-12T00:00:00.000Z'),
  status: 'Voting',
  eligible: 3,
  note: 'Internal: check Ana’s shares.',
  publishedBy: 'Emmanuel Habimana',
  publishedAt: NOW,
  location: '',
  votingStart: '09:00',
  votingEnd: '15:00',
  applicationDeadline: null,
  applicationsOpen: '',
  applicationsClose: '',
  candidatesPublish: '',
  appealsOpen: '',
  appealsClose: '',
  officialListPublish: '',
  resultsPublish: '',
  requirements: [],
  verification: null,
  planSentAt: NOW,
  planPublishedBy: 'Emmanuel Habimana',
  planPublishedAt: NOW,
  listSentById: '',
  resultsCheckedBy: '',
  resultsCheckedAt: null,
  resultsNote: '',
  openedAt: NOW,
  closedAt: null,
  closedBy: '',
  resultsPublishedBy: '',
  resultsPublishedAt: null,
  candidates: [
    candidate({ id: 'EL-2026-001-C1', seq: 1, name: 'Claudine Mukamana', position: 'Chairperson', votes: 2 }),
    candidate({ id: 'EL-2026-001-C2', seq: 2, name: 'Damascene Nsengiyumva', position: 'Chairperson', votes: 1 }),
    candidate({ id: 'EL-2026-001-C3', seq: 3, name: 'Vestine Ingabire', position: 'Secretary', votes: 1 }),
  ],
  ballots: [],
  participations: [],
  ...data,
});

/** An ElectionsService over a fake database holding one election. */
function setup({
  row = election(),
  can = [] as string[],
  /** Permissions held as a stand-in only. */
  deputy = [] as string[],
  submission = null as Record<string, unknown> | null,
  roster = ['Jeanne Uwase', 'Claudine Mukamana', 'Damascene Nsengiyumva', 'Vestine Ingabire', 'Aline Uwamahoro'],
  criteria = [] as { id: string; text: string; required: boolean; appliesTo: string }[],
  past = [] as Row[],
  maxTerms = 0,
} = {}) {
  const state = { row: structuredClone(row), submission, deleted: false };
  const apply = (data: Record<string, unknown>) => {
    state.row = { ...state.row, ...data } as Row;
    return state.row;
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    election: {
      findUnique: vi.fn(() => Promise.resolve(state.row)),
      findMany: vi.fn(() => Promise.resolve(past)),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve(apply(data))),
      delete: vi.fn(() => Promise.resolve((state.deleted = true))),
    },
    member: { findMany: vi.fn(() => Promise.resolve([{ id: 'ABK-0204', name: 'Claudine Mukamana' }])) },
    leadersSubmission: {
      findUnique: vi.fn(() => Promise.resolve(state.submission)),
      upsert: vi.fn(({ create }: { create: Record<string, unknown> }) => Promise.resolve((state.submission = create))),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve((state.submission = { ...state.submission, ...data }))),
    },
    candidate: {
      updateMany: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        for (const entry of state.row.candidates.filter((item) => item['status'] === 'Proposed')) Object.assign(entry, data);
        return Promise.resolve({ count: 1 });
      }),
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        const created = candidate(data);
        state.row.candidates.push(created);
        return Promise.resolve(created);
      }),
      update: vi.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = state.row.candidates.find((entry) => entry['id'] === where.id)!;
        Object.assign(found, 'votes' in data ? { votes: (found['votes'] as number) + 1 } : data);
        return Promise.resolve(found);
      }),
    },
    ballot: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        state.row.ballots.push({ ...data, at: NOW });
        return Promise.resolve(data);
      }),
    },
    electionParticipation: {
      create: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        const created = { ...data, at: NOW };
        state.row.participations.push(created);
        return Promise.resolve(created);
      }),
    },
    governanceRules: { findUnique: vi.fn().mockResolvedValue({ maxConsecutiveTerms: maxTerms }) },
    leaderCriterion: { findMany: vi.fn().mockResolvedValue(criteria) },
  };
  const db = {
    ...tx,
    election: { ...tx.election, findMany: vi.fn(() => Promise.resolve([state.row])) },
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaService;
  const actors = {
    authorize: vi.fn().mockResolvedValue(member),
    can: vi.fn((key: string) => Promise.resolve(can.includes(key) || deputy.includes(key))),
    levelOf: vi.fn((key: string) => (can.includes(key) ? 'yes' : deputy.includes(key) ? 'deputy' : null)),
  };
  const notices = { toHolders: vi.fn(), toPeople: vi.fn(), toPerson: vi.fn(), toNational: vi.fn() };
  const audit = { log: vi.fn(), record: vi.fn() };
  const notifier = {
    votingOpen: vi.fn().mockResolvedValue(undefined),
    nominated: vi.fn().mockResolvedValue(undefined),
    proposalAnswered: vi.fn().mockResolvedValue(undefined),
    electionResults: vi.fn().mockResolvedValue(undefined),
  };
  const files = {
    attach: vi.fn((_tx: unknown, _actor: unknown, input: { added: string[] }) => Promise.resolve(input.added.map((id) => ({ id, name: `${id}.pdf` })))),
  };
  const service = new ElectionsService(
    db,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    { roster: vi.fn().mockResolvedValue(roster) } as unknown as RosterService,
    notifier as unknown as Notifier,
    files as unknown as FilesService,
    notices as unknown as NoticesService,
  );
  const steps = new ElectionStepsService(db, actors as unknown as ActorService, service, notices as unknown as NoticesService);
  return { service, steps, tx, audit, notifier, notices, actors, state };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('voting', () => {
  it('records one ballot with every position and a receipt, and never logs the choice', async () => {
    const { service, tx, audit } = setup();
    const result = await service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1', Secretary: 'EL-2026-001-C3' } });

    expect(result.receipt.reference).toMatch(/^BAL-/);
    expect(result.receipt.positions).toEqual(['Chairperson', 'Secretary']);
    expect(tx.ballot.create).toHaveBeenCalledTimes(2);
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'Cast a vote in EL-2026-001', detail: 'Positions: Chairperson, Secretary' }),
      tx,
    );
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain('Claudine');
  });

  it('needs a candidate for every position, of that position', async () => {
    const { service, tx } = setup();
    await expect(service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1' } })).rejects.toMatchObject({
      status: 422,
      response: { fields: { Secretary: 'Choose a candidate.' } },
    });
    await expect(service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1', Secretary: 'EL-2026-001-C2' } })).rejects.toMatchObject({ status: 422 });
    expect(tx.ballot.create).not.toHaveBeenCalled();
  });

  it('refuses a second ballot and changes nothing (AT-09)', async () => {
    const { service, tx } = setup({
      row: election({ ballots: [{ voterId: member.id, voter: member.name, position: 'Chairperson', at: NOW, receipt: 'BAL-7K2Q9M4D' }] }),
    });
    await expect(service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C2', Secretary: 'EL-2026-001-C3' } })).rejects.toMatchObject({ status: 409 });
    expect(tx.ballot.create).not.toHaveBeenCalled();
    expect(tx.candidate.update).not.toHaveBeenCalled();
  });

  it('opens by itself on voting day once the list is published, and refuses votes before the voting hours', async () => {
    vi.setSystemTime(new Date('2026-12-11T22:30:00.000Z')); // 00:30 on the 12th in Kigali
    const { service, state, audit, notifier, notices } = setup({ row: election({ status: 'Published' }) });
    await expect(service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1', Secretary: 'EL-2026-001-C3' } })).rejects.toThrow('Voting opens on 12 Dec 2026, 09:00');
    expect(state.row).toMatchObject({ status: 'Voting', eligible: 5 });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actor: 'DCS', action: 'Voting opened on voting day (EL-2026-001)' }), expect.anything());
    expect(notices.toHolders).toHaveBeenCalledWith(expect.anything(), 'coop', 'governance.vote.cast', expect.objectContaining({ title: 'Voting is open' }));
    expect(notifier.votingOpen).toHaveBeenCalled();
  });

  it('does not open a poll of another day, or one whose hours are over', async () => {
    vi.setSystemTime(new Date('2026-12-12T13:30:00.000Z'));
    const { service, state } = setup({ row: election({ status: 'Published' }) });
    expect(await service.advanceDue()).toEqual({ opened: 0, closed: 0 });
    vi.setSystemTime(new Date('2026-12-11T10:00:00.000Z'));
    expect(await service.advanceDue()).toEqual({ opened: 0, closed: 0 });
    expect(state.row['status']).toBe('Published');
  });

  it('closes the poll at the end of the window and refuses a late vote (AT-11)', async () => {
    vi.setSystemTime(new Date('2026-12-12T13:00:01.000Z')); // 15:00:01 in Kigali
    const { service, tx, audit } = setup();

    await expect(service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1' } })).rejects.toMatchObject({ status: 409 });
    expect(tx.election.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'Closed', closedAt: new Date('2026-12-12T13:00:00.000Z'), closedBy: AUTO_CLOSED } }),
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ actor: 'DCS', action: expect.stringMatching(/^Voting closed automatically/) }), tx);
    expect(tx.ballot.create).not.toHaveBeenCalled();
  });

  it('leaves open polls alone', async () => {
    const { service, tx } = setup();
    expect(await service.closeDue()).toBe(0);
    expect(tx.election.update).not.toHaveBeenCalled();
  });

  it('refuses to open before the window', async () => {
    vi.setSystemTime(new Date('2026-12-11T06:00:00.000Z'));
    const { service } = setup({ row: election({ status: 'Published' }) });
    await expect(service.open('EL-2026-001')).rejects.toThrow('Voting opens on 12 Dec 2026, 09:00 (Kigali time).');
  });
});

describe('results', () => {
  it('hides counts from members until the results are published', async () => {
    const { service } = setup({ row: election({ status: 'Closed' }) });
    const [view] = await service.list();
    expect(view!.candidates.map((entry) => entry.votes)).toEqual([0, 0, 0]);
    expect(view!.note).toBe('');
  });

  it('shows the counts to the officials who check them once voting is closed', async () => {
    const { service } = setup({ row: election({ status: 'Closed' }), can: ['governance.election.close'] });
    const [view] = await service.list();
    expect(view!.candidates.map((entry) => entry.votes)).toEqual([2, 1, 1]);
  });

  it('are published by the Chair only once the Supervisory Committee checked the count', async () => {
    const { service, state, notices } = setup({ row: election({ status: 'Closed' }), can: ['governance.election.close'] });
    await expect(service.publishResults('EL-2026-001')).rejects.toMatchObject({ status: 409 });

    await service.verifyResults('EL-2026-001', 'Counted twice.');
    expect(state.row).toMatchObject({ status: 'Closed', resultsCheckedBy: 'Jeanne Uwase', resultsNote: 'Counted twice.' });
    expect(notices.toHolders).toHaveBeenCalledWith(
      expect.anything(),
      'coop',
      'governance.election.approve',
      expect.objectContaining({ title: 'Results to publish' }),
      { except: 'Jeanne Uwase' },
    );
    await expect(service.verifyResults('EL-2026-001', '')).rejects.toMatchObject({ status: 409 });
    await service.publishResults('EL-2026-001');
    expect(state.row['status']).toBe('Results published');
  });

  it('are not published by a stand-in', async () => {
    const { service } = setup({ row: election({ status: 'Closed', resultsCheckedAt: NOW }), deputy: ['governance.election.close'] });
    await expect(service.publishResults('EL-2026-001')).rejects.toMatchObject({ status: 403 });
  });

  it('publishes the results, logs the winners and tells each candidate', async () => {
    const { service, audit, notifier, state } = setup({ row: election({ status: 'Closed', resultsCheckedAt: NOW }), can: ['governance.election.close'] });
    const result = await service.publishResults('EL-2026-001');

    expect(state.row['status']).toBe('Results published');
    expect(state.row['resultsPublishedBy']).toBe('Jeanne Uwase');
    expect(result.election.candidates.map((entry) => entry.votes)).toEqual([2, 1, 1]);
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ detail: expect.stringContaining('Chairperson: Claudine Mukamana; Secretary: Vestine Ingabire') }),
      expect.anything(),
    );
    expect(notifier.electionResults).toHaveBeenCalledWith(
      'coop',
      expect.arrayContaining([
        { name: 'Claudine Mukamana', position: 'Chairperson', elected: true, votes: 2, total: 3 },
        { name: 'Damascene Nsengiyumva', position: 'Chairperson', elected: false, votes: 1, total: 3 },
      ]),
      { title: 'Board of Directors renewal' },
    );
  });

  it('publishes only closed polls', async () => {
    const { service } = setup({ can: ['governance.election.close'] });
    await expect(service.publishResults('EL-2026-001')).rejects.toThrow('Not possible while the election is “Voting”.');
  });
});

describe('participation', () => {
  it('records one confirmation per member; a repeat returns the first (AT-04)', async () => {
    const { service, tx } = setup({ row: election({ status: 'Published' }) });
    const first = await service.participate('EL-2026-001');
    const second = await service.participate('EL-2026-001');

    expect(first.reference).toMatch(/^ELC-/);
    expect(second.reference).toBe(first.reference);
    expect(second.message).toContain('already confirmed');
    expect(second.election.participants).toBe(1);
    expect(tx.electionParticipation.create).toHaveBeenCalledTimes(1);
  });

  it('opens once the list is published', async () => {
    const { service } = setup({ row: election({ status: 'Nominations open', ...PLAN }) });
    await expect(service.participate('EL-2026-001')).rejects.toMatchObject({ status: 409 });
  });
});

describe('applications and nominations', () => {
  const open = (data: Partial<Row> = {}) => election({ status: 'Nominations open', ...PLAN, candidates: [], note: '', ...data });
  const FILES = { keep: [], added: [] };
  const application = { position: 'Secretary', statement: '', criteria: [] as string[], evidence: [] as { id: string; confirmed: boolean; file?: { id: string } }[], files: FILES };

  it('proposes another member, waiting for their consent, and emails them (AT-07)', async () => {
    const { service, notifier, state } = setup({ row: open() });
    await service.nominate('EL-2026-001', { name: 'Aline Uwamahoro', position: 'Secretary', reason: 'Good with records.', criteria: [], evidence: [], files: FILES });

    expect(state.row.candidates[0]).toMatchObject({ name: 'Aline Uwamahoro', status: 'Nominated', consent: 'Pending', statement: 'Good with records.' });
    expect(notifier.nominated).toHaveBeenCalledWith('coop', 'Aline Uwamahoro', { title: 'Board of Directors renewal', position: 'Secretary', by: 'Jeanne Uwase' });
  });

  it('takes applications only between their start and their deadline, in Kigali time', async () => {
    const { service } = setup({ row: open({ applicationsOpen: '2026-12-12T10:01' }) });
    await expect(service.apply('EL-2026-001', application)).rejects.toThrow('Applications start on 12 Dec 2026, 10:01 (Rwanda time).');
    const late = setup({ row: open({ applicationsClose: '2026-12-12T10:00' }) });
    await expect(late.service.apply('EL-2026-001', application)).rejects.toMatchObject({ status: 409 });
    const draft = setup({ row: open({ status: 'Planning' }) });
    await expect(draft.service.apply('EL-2026-001', application)).rejects.toThrow('the Board Chair must first approve');
  });

  it('refuses a second application, for any position, even after the first was declined (AT-06)', async () => {
    const { service, state } = setup({ row: open() });
    await service.apply('EL-2026-001', application);
    state.row.candidates[0]!['status'] = 'Declined';
    await expect(service.apply('EL-2026-001', { ...application, position: 'Chairperson' })).rejects.toMatchObject({ status: 409 });
  });

  it('does not let an applicant suggest someone else for the same position', async () => {
    const { service } = setup({ row: open() });
    await service.apply('EL-2026-001', application);
    const suggestion = { name: 'Aline Uwamahoro', reason: '', criteria: [], evidence: [], files: FILES };
    await expect(service.nominate('EL-2026-001', { ...suggestion, position: 'Secretary' })).rejects.toMatchObject({ status: 409 });
    await service.nominate('EL-2026-001', { ...suggestion, position: 'Chairperson' });
  });

  it('keeps which document answers which requirement, and refuses an application that lacks one', async () => {
    const { service, state } = setup({
      row: open({
        requirements: [
          { kind: 'document', code: 'cv', label: 'CV', required: true, appliesTo: 'both' },
          { kind: 'condition', code: 'custom', label: 'Lives in the sector', required: false, appliesTo: 'both' },
        ],
      }),
      maxTerms: 2,
    });
    const answers = [{ id: 'n:terms', confirmed: true }, { id: 'p:0', confirmed: true }];
    await expect(service.apply('EL-2026-001', { ...application, evidence: answers })).rejects.toMatchObject({
      status: 422,
      response: { fields: { 'doc:p:0': 'Attach this document.' } },
    });
    await service.apply('EL-2026-001', { ...application, evidence: [answers[0]!, { id: 'p:0', confirmed: true, file: { id: 'file-cv' } }] });
    expect(state.row.candidates[0]!['evidence']).toEqual([
      expect.objectContaining({ id: 'n:terms', confirmed: true }),
      { id: 'p:0', kind: 'document', label: 'CV', required: true, source: 'plan', confirmed: true, file: { id: 'file-cv', name: 'file-cv.pdf' } },
      expect.objectContaining({ id: 'p:1', confirmed: false }),
    ]);
  });

  it('needs every required criterion confirmed', async () => {
    const { service } = setup({
      row: open(),
      criteria: [
        { id: 'c1', text: 'All shares fully paid', required: true, appliesTo: 'both' },
        { id: 'c2', text: 'Member for 2 years', required: true, appliesTo: 'committee' },
      ],
    });
    await expect(service.apply('EL-2026-001', application)).rejects.toMatchObject({
      status: 422,
      response: { fields: { 'req:n:0': 'Confirm you meet this requirement.' } },
    });
    const result = await service.apply('EL-2026-001', { ...application, criteria: ['c1'] });
    expect(result.election.candidates[0]).toMatchObject({ status: 'Nominated', consent: 'Given', criteria: ['All shares fully paid'] });
  });

  it('refuses a member past the consecutive term limit', async () => {
    const past = election({ id: 'EL-2021-001', status: 'Results published', votingDay: new Date('2021-12-10T00:00:00.000Z') });
    const { service } = setup({ row: open(), past: [past], maxTerms: 1 });
    await expect(
      service.nominate('EL-2026-001', { name: 'Claudine Mukamana', position: 'Chairperson', reason: '', criteria: [], evidence: [], files: FILES }),
    ).rejects.toMatchObject({ response: { fields: { name: 'Term limit reached.' } } });
  });

  it('lets the Committee approve only a candidate who fulfils every requirement', async () => {
    const row = open();
    row.candidates.push(candidate({ id: 'EL-2026-001-C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated' }));
    const { service, state, notices } = setup({ row, criteria: [{ id: 'c1', text: 'Shares paid', required: true, appliesTo: 'both' }] });
    const accept = () => service.decideNomination('EL-2026-001', 'EL-2026-001-C1', { decision: 'accept', reason: '' });

    // Nobody screened it and the applicant gave nothing.
    await expect(accept()).rejects.toMatchObject({ status: 422 });
    const checks = [{ id: 'n:0', label: 'Shares paid', required: true, ok: false, note: 'Two unpaid' }];
    state.row.candidates[0]!['screening'] = { by: 'S', role: 'S', at: '', checks, outcome: 'Does not meet the requirements', note: 'Unpaid' };
    await expect(accept()).rejects.toThrow('Not fulfilled: Shares paid.');
    state.row.candidates[0]!['screening'] = { by: 'S', role: 'S', at: '', checks: [], outcome: 'Meets the requirements', note: '' };
    await accept();
    expect(state.row.candidates[0]).toMatchObject({ status: 'Proposed', reviewedBy: 'Jeanne Uwase' });
    expect(notices.toPeople).toHaveBeenCalled();
  });

  it('never lets someone decide on their own application or suggestion', async () => {
    const row = open();
    row.candidates.push(candidate({ id: 'EL-2026-001-C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated', addedById: member.id }));
    const { service } = setup({ row });
    await expect(service.decideNomination('EL-2026-001', 'EL-2026-001-C1', { decision: 'decline', reason: 'Not now.' })).rejects.toMatchObject({ status: 403 });
  });

  it('only the nominee answers a proposal; refusing declines it', async () => {
    const row = open();
    row.candidates.push(candidate({ id: 'EL-2026-001-C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated', consent: 'Pending' }));
    const { service, actors, state } = setup({ row });
    const consent = { accept: false, reason: 'No time this year.', criteria: [], evidence: [], files: FILES };

    await expect(service.consent('EL-2026-001', 'EL-2026-001-C1', consent)).rejects.toMatchObject({ status: 403 });
    actors.authorize.mockResolvedValue({ ...member, id: 'acc-aline', name: 'Aline Uwamahoro' });
    await service.consent('EL-2026-001', 'EL-2026-001-C1', consent);
    expect(state.row.candidates[0]).toMatchObject({ status: 'Declined', consent: 'Refused', claim: 'Aline Uwamahoro refused: No time this year.' });
  });

  it('shows members only their own proposals while the list is prepared', async () => {
    const row = open();
    row.candidates.push(
      candidate({ id: 'EL-2026-001-C1', name: 'Jeanne Uwase', position: 'Secretary', status: 'Nominated', addedById: member.id }),
      candidate({ id: 'EL-2026-001-C2', name: 'Damascene Nsengiyumva', position: 'Chairperson', status: 'Proposed', files: [{ id: 'f' }] }),
    );
    const { service } = setup({ row, can: ['governance.candidates.nominate'] });
    const [view] = await service.list();
    expect(view!.candidates.map((entry) => entry.id)).toEqual(['EL-2026-001-C1']);
  });
});

describe('the candidate list', () => {
  const withList = (status: string, data: Partial<Row> = {}) =>
    election({
      status,
      ...PLAN,
      candidates: [
        candidate({ id: 'C1', name: 'Claudine Mukamana', position: 'Chairperson', status: 'Proposed' }),
        candidate({ id: 'C2', name: 'Vestine Ingabire', position: 'Secretary', status: 'Proposed' }),
      ],
      ...data,
    });

  it('goes from the Secretary to the Committee once every application is screened', async () => {
    const { service, state } = setup({ row: withList('Nominations closed') });
    state.row.candidates[0]!['status'] = 'Nominated';
    await expect(service.moveList('EL-2026-001', 'to-committee')).rejects.toThrow('Screen every application first: Claudine Mukamana.');
    state.row.candidates[0]!['screening'] = { outcome: 'Meets the requirements', checks: [] };
    await service.moveList('EL-2026-001', 'to-committee');
    expect(state.row['status']).toBe('Candidates review');
    // An application still undecided stops the list.
    await expect(service.moveList('EL-2026-001', 'to-board')).rejects.toMatchObject({ status: 409 });
  });

  it('is published by the Chair, not by whoever sent it', async () => {
    const { service, state, notices } = setup({ row: withList('Candidates review') });
    await service.moveList('EL-2026-001', 'to-board');
    expect(state.row).toMatchObject({ status: 'Board review', listSentById: member.id });
    await expect(service.moveList('EL-2026-001', 'approve-list')).rejects.toMatchObject({ status: 403 });
    state.row['listSentById'] = 'acc-committee';
    await service.moveList('EL-2026-001', 'approve-list');
    expect(state.row['status']).toBe('Published');
    expect(state.row.candidates.map((entry) => entry['status'])).toEqual(['Approved', 'Approved']);
    expect(notices.toHolders).toHaveBeenLastCalledWith(
      expect.anything(),
      'coop',
      'governance.vote.cast',
      expect.objectContaining({ title: 'The candidates are published' }),
      { except: 'Jeanne Uwase' },
    );
  });

  it('goes back to the Committee with a reason', async () => {
    const { service, state } = setup({ row: withList('Board review') });
    await expect(service.moveList('EL-2026-001', 'return', 'no')).rejects.toMatchObject({ status: 400 });
    await service.moveList('EL-2026-001', 'return', 'Check the shares of Vestine.');
    expect(state.row).toMatchObject({ status: 'Candidates review', note: 'Check the shares of Vestine.' });
  });
});

describe('the plan', () => {
  const draft = (data: Partial<Row> = {}) =>
    election({ status: 'Planning', ...PLAN, applicationsOpen: '2026-12-14T08:00', candidates: [], note: '', planSentAt: null, planPublishedAt: null, ...data });
  const change = (to: string, extra: Record<string, unknown> = {}) => ({ to, reason: '', ...extra }) as never;
  const checks = (ok: boolean, note = '') => ({ verification: { checks: [{ id: 'dates', label: 'Voting day', ok, note }], note: '' } });
  const SECRETARY = ['governance.candidates.prepare'];
  const COMMITTEE = ['governance.election.verify'];
  const CHAIR = ['governance.election.approve', 'governance.election.update'];

  it('goes from the Secretary to the Committee, the Chair, then the members', async () => {
    const asSecretary = setup({ row: draft(), can: SECRETARY });
    await asSecretary.steps.setStatus('EL-2026-001', change('Committee review'));
    expect(asSecretary.state.row).toMatchObject({ status: 'Committee review', planSentAt: NOW });
    await expect(asSecretary.steps.setStatus('EL-2026-001', change('Plan review', checks(true)))).rejects.toMatchObject({ status: 403 });

    const asCommittee = setup({ row: asSecretary.state.row, can: COMMITTEE });
    await asCommittee.steps.setStatus('EL-2026-001', change('Plan review', checks(true)));
    expect(asCommittee.state.row['verification']).toMatchObject({ by: 'Jeanne Uwase', outcome: 'Sent to the Chair' });

    const asChair = setup({ row: asCommittee.state.row, can: CHAIR });
    await asChair.steps.setStatus('EL-2026-001', change('Nominations open'));
    expect(asChair.state.row).toMatchObject({ status: 'Nominations open', planPublishedBy: 'Jeanne Uwase' });
    expect(asChair.notices.toHolders).toHaveBeenCalledWith(
      expect.anything(),
      'coop',
      'governance.candidates.nominate',
      expect.objectContaining({ title: 'Election open for candidates' }),
      { except: 'Jeanne Uwase' },
    );
  });

  it('is not approved by a stand-in, and not sent with dates missing or past', async () => {
    const standIn = setup({ row: draft({ status: 'Plan review' }), deputy: CHAIR });
    await expect(standIn.steps.setStatus('EL-2026-001', change('Nominations open'))).rejects.toMatchObject({ status: 403 });
    const incomplete = setup({ row: draft({ appealsOpen: '' }), can: SECRETARY });
    await expect(incomplete.steps.setStatus('EL-2026-001', change('Committee review'))).rejects.toThrow('start of appeals');
    const late = setup({ row: draft({ applicationsClose: '2026-12-10T17:00' }), can: SECRETARY });
    await expect(late.steps.setStatus('EL-2026-001', change('Committee review'))).rejects.toMatchObject({ status: 409 });
  });

  it('goes back to the Secretary with what to change', async () => {
    const { steps, state } = setup({ row: draft({ status: 'Committee review' }), can: COMMITTEE });
    await expect(steps.setStatus('EL-2026-001', change('Plan review', checks(false, 'Too soon.')))).rejects.toMatchObject({ status: 400 });
    await expect(steps.setStatus('EL-2026-001', change('Planning', checks(false, 'no')))).rejects.toMatchObject({ response: { fields: { 'note-dates': expect.any(String) } } });
    await steps.setStatus('EL-2026-001', change('Planning', checks(false, 'Leave a week to appeal.')));
    expect(state.row).toMatchObject({ status: 'Planning', note: 'Voting day: Leave a week to appeal.' });
  });

  it('lets the Secretary close applications only after the deadline, the Chair at any time', async () => {
    const row = draft({ status: 'Nominations open', planPublishedAt: NOW });
    const secretary = setup({ row, can: SECRETARY });
    await expect(secretary.steps.setStatus('EL-2026-001', change('Nominations closed'))).rejects.toMatchObject({ status: 409 });
    vi.setSystemTime(new Date('2026-12-31T15:00:00.000Z'));
    await secretary.steps.setStatus('EL-2026-001', change('Nominations closed'));
    vi.setSystemTime(NOW);
    const chair = setup({ row, can: CHAIR });
    await chair.steps.setStatus('EL-2026-001', change('Nominations closed'));
    expect(chair.state.row['status']).toBe('Nominations closed');
  });

  it('postpones to a new day, moving the publication of the results with it', async () => {
    const { steps, state } = setup({ row: election({ status: 'Published', ...PLAN }), can: CHAIR });
    await expect(steps.setStatus('EL-2026-001', change('Postponed', { reason: 'Rain season.' }))).rejects.toMatchObject({ response: { fields: { votingDay: expect.any(String) } } });
    const result = await steps.setStatus('EL-2026-001', change('Postponed', { reason: 'Rain season.', votingDay: '2027-01-30' }));
    expect(result.message).toBe('The election was postponed to 30 Jan 2027.');
    expect(state.row).toMatchObject({ status: 'Postponed', resultsPublish: '2027-01-31T10:00', note: 'Rain season.' });
    // Members read why.
    expect(result.election.note).toBe('Rain season.');
    await steps.setStatus('EL-2026-001', change('Planning'));
    expect(state.row).toMatchObject({ status: 'Planning', planPublishedAt: null, publishedAt: null });
  });

  it('cannot change once voting started', async () => {
    const { steps } = setup({ can: CHAIR });
    await expect(steps.setStatus('EL-2026-001', change('Cancelled', { reason: 'Nobody came.' }))).rejects.toMatchObject({ status: 409 });
  });

  it('is deleted only while it is a draft never sent', async () => {
    const { steps, state } = setup({ row: draft(), can: SECRETARY });
    await steps.remove('EL-2026-001');
    expect(state.deleted).toBe(true);
    const sent = setup({ row: draft({ planSentAt: NOW }), can: SECRETARY });
    await expect(sent.steps.remove('EL-2026-001')).rejects.toMatchObject({ status: 409 });
  });

  it('keeps only the requirements of the body elected', async () => {
    const { steps, state } = setup({ row: draft(), can: SECRETARY });
    const entry = { kind: 'document' as const, code: 'cv', required: true };
    await steps.saveRequirements('EL-2026-001', {
      requirements: [
        { ...entry, label: 'CV', appliesTo: 'both' },
        { ...entry, label: 'Audit certificate', appliesTo: 'committee' },
      ],
    });
    expect(state.row['requirements']).toEqual([expect.objectContaining({ label: 'CV' })]);
    const verified = setup({ row: draft({ status: 'Plan review' }), can: SECRETARY });
    await expect(verified.steps.saveRequirements('EL-2026-001', { requirements: [] })).rejects.toMatchObject({ status: 409 });
  });

  it('once published, changes only in its calendar, by the Chair', async () => {
    const row = election({ status: 'Nominations open', ...PLAN });
    const input = {
      title: 'Board of Directors renewal',
      type: 'Board of Directors' as const,
      positions: ['Chairperson', 'Secretary'],
      votingDay: '2027-01-25',
      location: '',
      votingStart: '09:00',
      votingEnd: '15:00',
      applicationDeadline: '',
      resultsPublish: '2027-01-26T10:00',
    };
    const chair = setup({ row, can: CHAIR });
    await expect(chair.service.update('EL-2026-001', { ...input, positions: ['Chairperson'] })).rejects.toMatchObject({ status: 409 });
    await chair.service.update('EL-2026-001', input);
    expect(chair.state.row).toMatchObject({ votingDay: new Date('2027-01-25T00:00:00.000Z'), applicationsClose: PLAN.applicationsClose });
    expect(chair.notices.toHolders).toHaveBeenCalled();
    const secretary = setup({ row, can: SECRETARY, deputy: ['governance.election.update'] });
    await expect(secretary.service.update('EL-2026-001', input)).rejects.toMatchObject({ status: 409 });
  });
});

describe('screening', () => {
  const applied = () =>
    election({
      status: 'Nominations open',
      ...PLAN,
      requirements: [{ kind: 'document', code: 'cv', label: 'CV', required: true, appliesTo: 'both' }],
      candidates: [candidate({ id: 'C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated', addedBy: 'Aline Uwamahoro', addedById: 'acc-aline' })],
    });

  it('answers every requirement; the outcome follows from the required ones', async () => {
    const { steps, state } = setup({ row: applied() });
    await expect(steps.screen('EL-2026-001', 'C1', { checks: [], note: '' })).rejects.toMatchObject({ response: { fields: { 'check:p:0': expect.any(String) } } });
    await expect(steps.screen('EL-2026-001', 'C1', { checks: [{ id: 'p:0', ok: false, note: 'Not signed' }], note: '' })).rejects.toMatchObject({
      response: { fields: { note: expect.any(String) } },
    });
    const result = await steps.screen('EL-2026-001', 'C1', { checks: [{ id: 'p:0', ok: true, note: '' }], note: '' });
    expect(result.message).toBe('Aline Uwamahoro: meets the requirements.');
    expect(state.row.candidates[0]!['screening']).toMatchObject({ by: 'Jeanne Uwase', outcome: 'Meets the requirements', checks: [{ id: 'p:0', label: 'CV', ok: true }] });
  });

  it('is not for one’s own application, nor once the Committee has them', async () => {
    const own = applied();
    own.candidates[0]!['addedById'] = member.id;
    await expect(setup({ row: own }).steps.screen('EL-2026-001', 'C1', { checks: [], note: '' })).rejects.toMatchObject({ status: 403 });
    const sent = { ...applied(), status: 'Candidates review' };
    await expect(setup({ row: sent }).steps.screen('EL-2026-001', 'C1', { checks: [], note: '' })).rejects.toMatchObject({ status: 409 });
  });
});

describe('elected leaders sent to RCA', () => {
  const term = { termStart: '2027-01-01', termEnd: '2031-12-31', note: '' };

  it('sends the winners only, with their votes and share', async () => {
    const { steps, state, notices } = setup({ row: election({ status: 'Results published' }) });
    expect(await steps.submission('EL-2026-001')).toMatchObject({ status: 'Not submitted', leaders: [{ name: 'Claudine Mukamana' }, { name: 'Vestine Ingabire' }] });
    const { submission } = await steps.submitLeaders('EL-2026-001', term);
    expect(submission.leaders).toEqual([
      { position: 'Chairperson', memberId: 'ABK-0204', memberNumber: 'ABK-0204', name: 'Claudine Mukamana', votes: 2, sharePercent: 67 },
      { position: 'Secretary', memberId: '', memberNumber: '', name: 'Vestine Ingabire', votes: 1, sharePercent: 100 },
    ]);
    expect(JSON.stringify(state.submission)).not.toContain('Damascene');
    expect(notices.toNational).toHaveBeenCalledWith(expect.anything(), 'governance.leaders.approve', expect.anything());
    await expect(steps.submitLeaders('EL-2026-001', term)).rejects.toMatchObject({ status: 409 });

    await expect(steps.decideLeaders('EL-2026-001', { decision: 'return', comments: '' })).rejects.toMatchObject({ status: 400 });
    await steps.decideLeaders('EL-2026-001', { decision: 'return', comments: 'Attach the signed minutes.' });
    expect((await steps.submission('EL-2026-001')).status).toBe('Returned with comments');
    await steps.submitLeaders('EL-2026-001', term);
    await steps.decideLeaders('EL-2026-001', { decision: 'approve', comments: '' });
    expect((await steps.submission('EL-2026-001')).status).toBe('Approved by RCA');
  });

  it('refuses a tie, naming the position, and results not published', async () => {
    const row = election({ status: 'Results published' });
    row.candidates[1]!['votes'] = 2;
    await expect(setup({ row }).steps.submitLeaders('EL-2026-001', term)).rejects.toThrow('Chairperson');
    await expect(setup({ row: election({ status: 'Closed' }) }).steps.submitLeaders('EL-2026-001', term)).rejects.toMatchObject({ status: 409 });
  });
});

describe('withdrawal', () => {
  const withCandidacy = (status: string) =>
    election({ status, candidates: [candidate({ id: 'EL-2026-001-C1', name: 'Jeanne Uwase', position: 'Secretary', status: 'Approved' })] });

  it('withdraws before voting starts (AT-08)', async () => {
    vi.setSystemTime(new Date('2026-12-12T06:00:00.000Z'));
    const { service, state } = setup({ row: withCandidacy('Published') });
    await service.withdraw('EL-2026-001', 'EL-2026-001-C1', 'Moving to Kigali.');
    expect(state.row.candidates[0]).toMatchObject({ status: 'Withdrawn', withdrawReason: 'Moving to Kigali.' });
  });

  it('refuses at or after the start of voting', async () => {
    const { service } = setup({ row: withCandidacy('Published') });
    await expect(service.withdraw('EL-2026-001', 'EL-2026-001-C1', '')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses to withdraw someone else', async () => {
    vi.setSystemTime(new Date('2026-12-01T06:00:00.000Z'));
    const { service, actors } = setup({ row: withCandidacy('Published') });
    actors.authorize.mockResolvedValue({ ...member, id: 'acc-other', name: 'Aline Uwamahoro' });
    await expect(service.withdraw('EL-2026-001', 'EL-2026-001-C1', '')).rejects.toMatchObject({ status: 403 });
  });
});
