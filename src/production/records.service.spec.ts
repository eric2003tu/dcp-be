import { HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { CoopChainsService } from './coop-chains.service.js';
import { RecordsService } from './records.service.js';
import { SaveHarvestDto, SaveSaleDto } from './dto/records.dto.js';

const DAY = new Date('2026-11-18T00:00:00.000Z');
const meta = { cooperativeId: 'coop-1', createdBy: 'Jeanne Uwase', createdAt: DAY, updatedBy: 'Jeanne Uwase', updatedAt: DAY, source: 'Entered in DCS' };
const of = { member: 'Jeanne Uwase', productId: 'PRD-001', product: 'Cherries' };
const plan = { ...meta, ...of, id: 'PP-1', status: 'Closed', area: 1, end: DAY, landOwner: 'Member' };
const harvest = (data: Record<string, unknown> = {}) => ({
  ...meta,
  ...of,
  id: 'HV-1',
  planId: 'PP-1',
  date: DAY,
  batch: '1',
  mode: 'Batches',
  grade: 'Grade A',
  area: 0.5,
  quantity: 100,
  loss: 0,
  net: 100,
  reservedFood: 0,
  reservedSeeds: 0,
  reservedCooperative: 0,
  status: 'In progress',
  ...data,
});
const sale = (data: Record<string, unknown> = {}) => ({
  ...meta,
  ...of,
  id: 'SL-1',
  harvestId: 'HV-1',
  contributionId: '',
  date: DAY,
  buyer: 'Rwanda Trading',
  quantity: 60,
  price: 400,
  amount: 24_000,
  amountPaid: 24_000,
  paymentStatus: 'Paid',
  paymentMethod: 'Cash',
  payment: 'Cash',
  status: 'Pending validation',
  verifiedBy: '',
  taxes: null,
  ...data,
});

type Row = Record<string, unknown>;

function setup({ plans = [plan] as Row[], harvests = [] as Row[], sales = [] as Row[], taxes = [] as Row[], actor = {} } = {}) {
  const saved = (row: Row | undefined) => vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...harvest(), ...row, ...data }));
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1, value: 7 }]),
    $executeRaw: vi.fn(),
    cooperative: { findUnique: vi.fn().mockResolvedValue({ name: 'Abahuzamugambi' }) },
    product: { findFirst: vi.fn().mockResolvedValue({ id: 'PRD-001', name: 'Cherries' }) },
    plan: { findFirst: vi.fn().mockResolvedValue(plans[0]), findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(plans[0]) },
    harvest: {
      findMany: vi.fn().mockResolvedValue(harvests),
      findUnique: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve(harvests.find((row) => row['id'] === where.id) ?? null)),
      findFirst: vi.fn().mockResolvedValue(harvests[0] ?? null),
      aggregate: vi.fn().mockResolvedValue({ _sum: { net: 100, reservedFood: 0, reservedSeeds: 0, reservedCooperative: 0 } }),
      create: saved({}),
      update: saved(harvests[0]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    sale: {
      findUnique: vi.fn().mockResolvedValue(sales[0] ?? null),
      aggregate: vi.fn().mockResolvedValue({ _sum: { quantity: 30 } }),
      create: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...sale(), ...data })),
      update: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...sales[0], ...data })),
    },
    saleTaxType: { findMany: vi.fn().mockResolvedValue(taxes) },
  };
  const me = { id: 'a-1', name: 'Jeanne Uwase', group: 'Members', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'own', ...actor };
  const actors = { authorize: vi.fn().mockResolvedValue(me), can: vi.fn().mockResolvedValue(true) };
  const notices = { toHolders: vi.fn(), toPeople: vi.fn(), toPerson: vi.fn() };
  const service = new RecordsService(
    { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService,
    actors as unknown as ActorService,
    { log: vi.fn() } as unknown as AuditService,
    {} as CoopChainsService,
    {} as FilesService,
    notices as unknown as NoticesService,
  );
  return { service, tx, notices };
}

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : -1),
  );
const batch = (data: Record<string, unknown> = {}) =>
  SaveHarvestDto.parse({ planId: 'PP-1', date: '2026-11-18', batch: '2', area: 0.5, quantity: 100, ...data });
const chair = { name: 'Emmanuel Habimana', level: 'all' };

describe('harvests', () => {
  it('are recorded on closed plans only', async () => {
    const { service } = setup({ plans: [{ ...plan, status: 'Open', end: new Date('2999-01-31') }] });
    await expect(statusOf(service.saveHarvest(null, batch()))).resolves.toBe(409);
    const due = setup({ plans: [{ ...plan, status: 'Open' }] });
    vi.useFakeTimers({ now: new Date('2026-12-18T10:00:00Z') });
    await expect(statusOf(due.service.saveHarvest(null, batch()))).resolves.toBe(0);
    vi.useRealTimers();
  });

  it('cover at most the land of the plan', async () => {
    const { service } = setup({ harvests: [harvest({ area: 0.7 })] });
    await expect(statusOf(service.saveHarvest(null, batch()))).resolves.toBe(400);
  });

  it('are complete when the land is reached, and keep what was asked', async () => {
    const { service, tx, notices } = setup({ harvests: [harvest()] });
    const { harvest: row } = await service.saveHarvest(null, batch({ loss: 5, reservedFood: 10, reservedSeeds: 5 }));
    expect(row).toMatchObject({ status: 'Pending validation', net: 95, availableForSale: 80 });
    expect(tx.harvest.updateMany).toHaveBeenCalled();
    expect(notices.toHolders).toHaveBeenCalledWith(tx, 'coop-1', 'production.harvest.validate', expect.anything(), { except: 'Jeanne Uwase' });
  });

  it('are complete before the whole land when the producer says so', async () => {
    const { service } = setup();
    await expect(service.saveHarvest(null, batch({ area: 0.2, complete: true }))).resolves.toMatchObject({ harvest: { status: 'Pending validation' } });
  });

  it('refuse a new batch and a change once complete, but take the correction of a returned one', async () => {
    const done = harvest({ status: 'Validated' });
    await expect(statusOf(setup({ harvests: [done] }).service.saveHarvest(null, batch({ area: 0.1 })))).resolves.toBe(409);
    await expect(statusOf(setup({ harvests: [done] }).service.saveHarvest('HV-1', batch()))).resolves.toBe(409);
    await expect(statusOf(setup({ harvests: [done] }).service.cancel('harvest', 'HV-1', 'Recorded twice'))).resolves.toBe(409);
    const returned = setup({ harvests: [harvest({ status: 'Returned' }), harvest({ id: 'HV-2', status: 'Validated', area: 0.3 })] });
    await expect(returned.service.saveHarvest('HV-1', batch({ area: 0.4 }))).resolves.toMatchObject({ harvest: { status: 'Pending validation' } });
  });
});

describe('sales', () => {
  const input = (data: Record<string, unknown> = {}) =>
    SaveSaleDto.parse({
      harvestId: 'HV-1',
      productId: 'PRD-001',
      date: '2026-11-19',
      buyer: 'Rwanda Trading',
      buyerPhone: '0788 123 456',
      buyerLocation: { province: 'South', district: 'Huye', sector: 'Maraba', cell: 'Shanga', village: 'Kabuye' },
      quantity: 70,
      price: 400,
      paymentStatus: 'Pending',
      ...data,
    });

  it('sell at most what is left of the harvest', async () => {
    const { service } = setup({ harvests: [harvest({ status: 'Validated' })] });
    await expect(service.saveSale(null, input())).resolves.toMatchObject({ sale: { harvestId: 'HV-1', verifiedBy: '', amount: 28_000 } });
    await expect(statusOf(service.saveSale(null, input({ quantity: 71 })))).resolves.toBe(400);
  });

  it('name a validated harvest of the producer', async () => {
    await expect(statusOf(setup({ harvests: [harvest({ status: 'Pending validation' })] }).service.saveSale(null, input()))).resolves.toBe(400);
    await expect(statusOf(setup().service.saveSale(null, input({ harvestId: '' })))).resolves.toBe(400);
    const other = setup({ harvests: [harvest({ status: 'Validated', member: 'Claudine' })] });
    await expect(statusOf(other.service.saveSale(null, input()))).resolves.toBe(403);
  });

  it('are approved only once the Committee verified them, with their taxes fixed', async () => {
    const taxes = [{ name: 'Levy', basis: 'Per unit sold', rate: 2 }];
    const decision = { decision: 'validate' as const, reason: '' };
    const waiting = setup({ sales: [sale()], taxes, actor: chair });
    await expect(statusOf(waiting.service.review('sale', 'SL-1', decision))).resolves.toBe(409);
    const verified = setup({ sales: [sale({ verifiedBy: 'Claudine Mukamana' })], taxes, actor: chair });
    await expect(verified.service.review('sale', 'SL-1', decision)).resolves.toMatchObject({
      record: { status: 'Validated', taxes: [{ name: 'Levy', amount: 120 }] },
    });
  });

  it('are not verified twice nor by their own producer', async () => {
    await expect(statusOf(setup({ sales: [sale()] }).service.verifySale('SL-1'))).resolves.toBe(403);
    await expect(statusOf(setup({ sales: [sale({ verifiedBy: 'Claudine' })], actor: chair }).service.verifySale('SL-1'))).resolves.toBe(409);
    await expect(setup({ sales: [sale()], actor: chair }).service.verifySale('SL-1')).resolves.toMatchObject({ sale: { verifiedBy: chair.name } });
  });

  it('have their payment confirmed for the amount recorded, by somebody else', async () => {
    const confirm = (amountReceived: number) => ({ decision: 'confirmed' as const, amountReceived, comment: '' });
    const accountant = { name: 'Aimable', level: 'yes' };
    await expect(statusOf(setup({ sales: [sale()] }).service.verifyPayment('SL-1', confirm(24_000)))).resolves.toBe(403);
    await expect(statusOf(setup({ sales: [sale()], actor: accountant }).service.verifyPayment('SL-1', confirm(20_000)))).resolves.toBe(400);
    await expect(setup({ sales: [sale()], actor: accountant }).service.verifyPayment('SL-1', confirm(24_000))).resolves.toMatchObject({
      sale: { paymentVerifiedBy: 'Aimable' },
    });
    const returned = await setup({ sales: [sale({ verifiedBy: 'Claudine' })], actor: accountant }).service.verifyPayment('SL-1', {
      decision: 'return',
      amountReceived: 20_000,
      comment: 'Only 20,000 came in.',
    });
    expect(returned.sale).toMatchObject({ status: 'Returned', verifiedBy: '', paymentVerifiedBy: '' });
  });
});
