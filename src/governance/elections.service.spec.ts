import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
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
  ...data,
});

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
  roster = ['Jeanne Uwase', 'Claudine Mukamana', 'Damascene Nsengiyumva', 'Vestine Ingabire', 'Aline Uwamahoro'],
  criteria = [] as { id: string; text: string; required: boolean; appliesTo: string }[],
  past = [] as Row[],
  maxTerms = 0,
} = {}) {
  const state = { row: structuredClone(row) };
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
    },
    candidate: {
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
    can: vi.fn((key: string) => Promise.resolve(can.includes(key))),
  };
  const audit = { log: vi.fn(), record: vi.fn() };
  const notifier = {
    votingOpen: vi.fn().mockResolvedValue(undefined),
    nominated: vi.fn().mockResolvedValue(undefined),
    proposalAnswered: vi.fn().mockResolvedValue(undefined),
    electionResults: vi.fn().mockResolvedValue(undefined),
  };
  const files = { attach: vi.fn().mockResolvedValue([]) };
  const service = new ElectionsService(
    db,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    { roster: vi.fn().mockResolvedValue(roster) } as unknown as RosterService,
    notifier as unknown as Notifier,
    files as unknown as FilesService,
  );
  return { service, tx, audit, notifier, actors, state };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('voting', () => {
  it('records one vote per position with a receipt, and never logs the choice', async () => {
    const { service, tx, audit } = setup();
    const result = await service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C1', Secretary: '' } });

    expect(result.receipt.reference).toMatch(/^BAL-/);
    expect(result.receipt.positions).toEqual(['Chairperson']);
    expect(tx.ballot.create).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'Cast a vote in EL-2026-001', detail: 'Positions: Chairperson' }), tx);
    expect(JSON.stringify(audit.log.mock.calls)).not.toContain('Claudine');
  });

  it('answers a retry with the same receipt and changes nothing (AT-09)', async () => {
    const { service, tx } = setup({
      row: election({ ballots: [{ voterId: member.id, voter: member.name, position: 'Chairperson', at: NOW, receipt: 'BAL-7K2Q9M4D' }] }),
    });
    const result = await service.vote('EL-2026-001', { choices: { Chairperson: 'EL-2026-001-C2' } });

    expect(result.message).toContain('already recorded');
    expect(result.receipt.reference).toBe('BAL-7K2Q9M4D');
    expect(tx.ballot.create).not.toHaveBeenCalled();
    expect(tx.candidate.update).not.toHaveBeenCalled();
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
    vi.setSystemTime(new Date('2026-12-12T06:00:00.000Z')); // 08:00 in Kigali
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

  it('publishes the results, logs the winners and tells each candidate', async () => {
    const { service, audit, notifier, state } = setup({ row: election({ status: 'Closed' }) });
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
    const { service } = setup();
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
    const { service } = setup({ row: election({ status: 'Planning' }) });
    await expect(service.participate('EL-2026-001')).rejects.toMatchObject({ status: 409 });
  });
});

describe('applications and nominations', () => {
  const planning = () => election({ status: 'Planning', candidates: [], note: '' });

  it('proposes another member, waiting for their consent, and emails them (AT-07)', async () => {
    const { service, notifier, state } = setup({ row: planning() });
    await service.nominate('EL-2026-001', { name: 'Aline Uwamahoro', position: 'Secretary', reason: 'Good with records.', criteria: [], files: { keep: [], added: [] } });

    expect(state.row.candidates[0]).toMatchObject({ name: 'Aline Uwamahoro', status: 'Nominated', consent: 'Pending', statement: 'Good with records.' });
    expect(notifier.nominated).toHaveBeenCalledWith('coop', 'Aline Uwamahoro', { title: 'Board of Directors renewal', position: 'Secretary', by: 'Jeanne Uwase' });
  });

  it('refuses a second application for the same position (AT-06)', async () => {
    const { service } = setup({ row: planning() });
    const input = { position: 'Secretary', statement: '', criteria: [], files: { keep: [], added: [] } };
    await service.apply('EL-2026-001', input);
    await expect(service.apply('EL-2026-001', input)).rejects.toMatchObject({ status: 409 });
  });

  it('needs every required criterion confirmed', async () => {
    const { service } = setup({
      row: planning(),
      criteria: [
        { id: 'c1', text: 'All shares fully paid', required: true, appliesTo: 'both' },
        { id: 'c2', text: 'Member for 2 years', required: true, appliesTo: 'committee' },
      ],
    });
    const input = { position: 'Secretary', statement: '', criteria: [] as string[], files: { keep: [], added: [] } };
    await expect(service.apply('EL-2026-001', input)).rejects.toMatchObject({
      response: { fields: { criteria: 'Required: All shares fully paid.' } },
    });
    const result = await service.apply('EL-2026-001', { ...input, criteria: ['c1'] });
    expect(result.election.candidates[0]).toMatchObject({ status: 'Nominated', consent: 'Given', criteria: ['All shares fully paid'] });
  });

  it('refuses a member past the consecutive term limit', async () => {
    const past = election({ id: 'EL-2021-001', status: 'Results published', votingDay: new Date('2021-12-10T00:00:00.000Z') });
    const { service } = setup({ row: planning(), past: [past], maxTerms: 1 });
    await expect(
      service.nominate('EL-2026-001', { name: 'Claudine Mukamana', position: 'Chairperson', reason: '', criteria: [], files: { keep: [], added: [] } }),
    ).rejects.toMatchObject({ response: { fields: { name: 'Term limit reached.' } } });
  });

  it('lets the Secretary accept a proposal only after the nominee consented', async () => {
    const row = planning();
    row.candidates.push(candidate({ id: 'EL-2026-001-C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated', consent: 'Pending', addedBy: 'Jeanne Uwase', addedById: member.id }));
    const { service, state } = setup({ row });

    await expect(service.decideNomination('EL-2026-001', 'EL-2026-001-C1', { decision: 'accept', reason: '' })).rejects.toMatchObject({ status: 409 });
    state.row.candidates[0]!['consent'] = 'Given';
    await service.decideNomination('EL-2026-001', 'EL-2026-001-C1', { decision: 'accept', reason: '' });
    expect(state.row.candidates[0]).toMatchObject({ status: 'Proposed' });
  });

  it('only the nominee answers a proposal; refusing declines it', async () => {
    const row = planning();
    row.candidates.push(candidate({ id: 'EL-2026-001-C1', name: 'Aline Uwamahoro', position: 'Secretary', status: 'Nominated', consent: 'Pending' }));
    const { service, actors, state } = setup({ row });
    const consent = { accept: false, reason: 'No time this year.', criteria: [], files: { keep: [], added: [] } };

    await expect(service.consent('EL-2026-001', 'EL-2026-001-C1', consent)).rejects.toMatchObject({ status: 403 });
    actors.authorize.mockResolvedValue({ ...member, id: 'acc-aline', name: 'Aline Uwamahoro' });
    await service.consent('EL-2026-001', 'EL-2026-001-C1', consent);
    expect(state.row.candidates[0]).toMatchObject({ status: 'Declined', consent: 'Refused', claim: 'Aline Uwamahoro refused: No time this year.' });
  });

  it('shows members only their own proposals while the list is prepared', async () => {
    const row = planning();
    row.candidates.push(
      candidate({ id: 'EL-2026-001-C1', name: 'Jeanne Uwase', position: 'Secretary', status: 'Nominated', addedById: member.id }),
      candidate({ id: 'EL-2026-001-C2', name: 'Damascene Nsengiyumva', position: 'Chairperson', status: 'Proposed', files: [{ id: 'f' }] }),
    );
    const { service } = setup({ row, can: ['governance.candidates.nominate'] });
    const [view] = await service.list();
    expect(view!.candidates.map((entry) => entry.id)).toEqual(['EL-2026-001-C1']);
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
