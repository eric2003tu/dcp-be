import { ForbiddenException, HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { ConsolidationsService } from './consolidations.service.js';
import { ContributionsService } from './contributions.service.js';
import type { RecordsService } from './records.service.js';

const DAY = new Date('2026-12-10T00:00:00.000Z');
type Row = Record<string, unknown>;

/** An actor holding exactly `keys`. */
function people(name: string, keys: string[], level = 'yes') {
  const me = { id: name, name, cooperativeId: 'coop-1', scope: ['coop-1'], level };
  return {
    current: () => Promise.resolve(me),
    can: (key: string) => Promise.resolve(keys.includes(key)),
    authorize: (...wanted: string[]) =>
      wanted.some((key) => keys.includes(key)) ? Promise.resolve(me) : Promise.reject(new ForbiddenException('Not allowed.')),
  } as unknown as ActorService;
}
const audit = { log: vi.fn() } as unknown as AuditService;
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : -1),
  );

describe('ContributionsService', () => {
  const row = (data: Row = {}) => ({
    id: 'PC-1',
    cooperativeId: 'coop-1',
    createdBy: 'Jeanne',
    createdAt: DAY,
    updatedBy: 'Jeanne',
    updatedAt: DAY,
    source: '',
    member: 'Jeanne',
    memberNumber: 'ABK-0120',
    date: DAY,
    quantity: 10,
    price: 100,
    value: 1000,
    unit: 'kg',
    product: 'Cherries',
    status: 'Recorded',
    verifiedBy: '',
    ...data,
  });
  function setup(actors: ActorService, item: Row | null, member: Row | null = { id: 'ABK-0120', name: 'Jeanne', phone: '0781' }) {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ value: 3 }]),
      member: { findFirst: vi.fn().mockResolvedValue(member) },
      product: {
        findFirst: vi.fn().mockResolvedValue({ id: 'PRD-1', name: 'Cherries', valueChain: 'Ikawa', category: 'Coffee', variety: 'Bourbon', unit: 'kg', status: 'Active' }),
      },
      productionContribution: {
        findUnique: vi.fn().mockResolvedValue(item),
        create: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...row(), ...data })),
        update: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...item, ...data })),
      },
    };
    const notices = { toHolders: vi.fn(), toPeople: vi.fn() };
    const service = new ContributionsService(
      { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService,
      actors,
      audit,
      notices as unknown as NoticesService,
      { clusterOf: () => Promise.resolve('Ubuhinzi') } as unknown as RecordsService,
    );
    return { service, notices };
  }
  const input = { memberNumber: 'abk-0120', season: 'A', productId: 'PRD-1', date: '2026-12-10', quantity: 12.5, price: 410, grade: 'Grade A' };
  const committee = people('Claudine', ['production.contribution.verify']);
  const board = people('Emmanuel', ['production.contribution.approve']);

  it('fills in the member, the product and the value', async () => {
    const { service } = setup(people('Aimable', ['production.contribution.record'], 'all'), null);
    await expect(service.save(null, input)).resolves.toMatchObject({
      contribution: { member: 'Jeanne', memberNumber: 'ABK-0120', phone: '0781', cluster: 'Ubuhinzi', variety: 'Bourbon', value: 5125, status: 'Recorded' },
    });
  });

  it('refuses an unknown Member ID, and somebody else’s for a member', async () => {
    const staff = people('Aimable', ['production.contribution.record'], 'all');
    await expect(statusOf(setup(staff, null, null).service.save(null, input))).resolves.toBe(400);
    const member = people('Paul', ['production.contribution.record'], 'own');
    await expect(statusOf(setup(member, null).service.save(null, input))).resolves.toBe(403);
  });

  it('goes from the Committee to the Board', async () => {
    const first = setup(committee, row());
    await expect(first.service.move('PC-1', 'verify', '')).resolves.toMatchObject({ contribution: { status: 'Verified', verifiedBy: 'Claudine' } });
    expect(first.notices.toHolders).toHaveBeenCalled();
    await expect(statusOf(setup(committee, row({ status: 'Verified' })).service.move('PC-1', 'return', 'Weigh it again'))).resolves.toBe(403);
    await expect(statusOf(setup(board, row()).service.move('PC-1', 'approve', ''))).resolves.toBe(409);
    await expect(setup(board, row({ status: 'Verified' })).service.move('PC-1', 'approve', '')).resolves.toMatchObject({ contribution: { status: 'Approved' } });
    await expect(statusOf(setup(board, row({ status: 'Verified' })).service.move('PC-1', 'reject', ''))).resolves.toBe(400);
    await expect(statusOf(setup(people('Jeanne', ['production.contribution.verify']), row()).service.move('PC-1', 'verify', ''))).resolves.toBe(403);
  });
});

describe('ConsolidationsService', () => {
  const kept = (data: Row = {}) => ({
    id: 'u-1',
    cooperativeId: 'coop-1',
    code: 'CH-A',
    kind: 'harvest',
    season: 'A',
    status: 'Consolidated',
    consolidatedBy: 'Aimable',
    verifiedBy: '',
    approvedBy: '',
    reason: '',
    updatedAt: DAY,
    record: { id: 'CH-A', season: 'A', entries: [{ member: 'Jeanne' }] },
    ...data,
  });
  const batch = (id: string, planId: string, status: string) => ({
    id,
    planId,
    status,
    member: 'Jeanne',
    product: 'Cherries',
    grade: 'Grade A',
    quantity: 100,
    loss: 0,
    reservedFood: 0,
    reservedSeeds: 0,
  });
  function setup(actors: ActorService, before: Row | null, harvests: Row[] = []) {
    const save = vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...kept(), ...before, ...data }));
    const client = {
      $executeRaw: vi.fn(),
      cooperative: { findMany: vi.fn().mockResolvedValue([{ id: 'coop-1', name: 'Abahuzamugambi' }]) },
      plan: { findMany: vi.fn().mockResolvedValue([{ id: 'PP-1', valueChain: 'Ikawa' }, { id: 'PP-2', valueChain: 'Ikawa' }]) },
      harvest: { findMany: vi.fn().mockResolvedValue(harvests) },
      productionConsolidation: {
        findUnique: vi.fn().mockResolvedValue(before),
        findMany: vi.fn().mockResolvedValue(before ? [before] : []),
        create: save,
        update: save,
      },
    };
    const service = new ConsolidationsService(
      { ...client, $transaction: (work: (tx: typeof client) => Promise<unknown>) => work(client) } as unknown as PrismaService,
      actors,
      audit,
      { toHolders: vi.fn(), toPerson: vi.fn() } as unknown as NoticesService,
      { harvestDto: (item: Row) => ({ availableForSale: item['quantity'] }) } as unknown as RecordsService,
    );
    return { service };
  }
  const staff = people('Aimable', ['production.harvest.consolidate', 'production.harvest.details']);

  it('adds up only complete harvests, and only when there is one', async () => {
    const harvests = [batch('HV-1', 'PP-1', 'Validated'), batch('HV-2', 'PP-2', 'In progress')];
    await expect(setup(staff, null, harvests).service.consolidate({ kind: 'harvest', season: 'A' })).resolves.toMatchObject({
      consolidation: { id: 'CH-A', status: 'Consolidated', record: { plans: 1, inProgress: 1, quantity: 100 } },
    });
    await expect(statusOf(setup(staff, null, [harvests[1]!]).service.consolidate({ kind: 'harvest', season: 'A' }))).resolves.toBe(409);
  });

  it('is consolidated again only after it was returned', async () => {
    const harvests = [batch('HV-1', 'PP-1', 'Validated')];
    await expect(statusOf(setup(staff, kept(), harvests).service.consolidate({ kind: 'harvest', season: 'A' }))).resolves.toBe(409);
    await expect(statusOf(setup(staff, kept({ status: 'Returned' }), harvests).service.consolidate({ kind: 'harvest', season: 'A' }))).resolves.toBe(0);
  });

  it('shows the totals to everyone and members’ entries only to those who may see them', async () => {
    const reader = people('Paul', ['production.harvest.consolidated']);
    const [hidden] = await setup(reader, kept()).service.list('harvest');
    expect(hidden).toMatchObject({ id: 'CH-A', cooperative: 'Abahuzamugambi', record: { entries: [] } });
    const [shown] = await setup(staff, kept()).service.list('harvest');
    expect(shown!.record.entries).toHaveLength(1);
  });

  it('is verified by the Committee, then approved by the Board', async () => {
    const committee = people('Claudine', ['production.harvest.verify']);
    const board = people('Emmanuel', ['production.harvest.approve']);
    await expect(setup(committee, kept()).service.move('CH-A', 'verify', '')).resolves.toMatchObject({ consolidation: { status: 'Verified' } });
    await expect(statusOf(setup(board, kept()).service.move('CH-A', 'approve', ''))).resolves.toBe(409);
    await expect(statusOf(setup(board, kept()).service.move('CH-A', 'return', 'Weigh again'))).resolves.toBe(403);
    const back = await setup(board, kept({ status: 'Verified' })).service.move('CH-A', 'return', 'Weigh again');
    expect(back.consolidation).toMatchObject({ status: 'Returned', reason: 'Weigh again', verifiedBy: '' });
  });
});
