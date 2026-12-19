import { ForbiddenException, HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import { fullyPaidShares, splitByShares } from '../membership/dividends.js';
import { DividendsService } from './dividends.service.js';
import { FinanceService } from './finance.service.js';

const DAY = new Date('2026-11-12T00:00:00.000Z');
type Row = Record<string, unknown>;

function person(name: string, keys: string[], level = 'yes') {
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
const meta = { cooperativeId: 'coop-1', createdBy: 'Aimable', createdAt: DAY, updatedBy: 'Aimable', updatedAt: DAY, source: '' };

describe('expense authorisation and bank account approval', () => {
  const expense = (data: Row = {}) => ({
    ...meta,
    id: 'TR-1',
    accountId: 'ACC-1',
    type: 'Expense',
    direction: -1,
    category: 'Utilities',
    description: 'Electricity',
    party: 'REG',
    amount: 410_000,
    date: DAY,
    method: 'Cash',
    files: [],
    status: 'Pending validation',
    recordedBy: 'Aimable',
    authorisedBy: '',
    authorisedAt: null,
    authorisationNote: '',
    validatedBy: '',
    reason: '',
    reversalOf: '',
    transferId: '',
    ...data,
  });
  const account = (data: Row = {}) => ({
    ...meta,
    id: 'ACC-1',
    bank: 'BK',
    accountName: 'Coop',
    number: '1234567',
    purpose: 'Operations',
    openingBalance: 1_000_000,
    openingDate: DAY,
    signatories: ['Emmanuel', 'Eric'],
    status: 'Active',
    statusReason: '',
    approvedBy: '',
    approvedAt: null,
    ...data,
  });

  /** `managers` are the people who authorise expenses below the limit. */
  function setup(actors: ActorService, { txn = expense(), bank = account(), managers = ['Aimable', 'Diane'] }: { txn?: Row; bank?: Row; managers?: string[] } = {}) {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
      cooperative: { findUniqueOrThrow: vi.fn().mockResolvedValue({ expenseLimit: 500_000 }) },
      account: { findMany: vi.fn().mockResolvedValue(managers.map((name) => ({ name }))) },
      transaction: {
        findUnique: vi.fn().mockResolvedValue(txn),
        findUniqueOrThrow: vi.fn().mockResolvedValue(txn),
        groupBy: vi.fn().mockResolvedValue([]),
        update: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...txn, ...data })),
      },
      bankAccount: {
        findUnique: vi.fn().mockResolvedValue(bank),
        findUniqueOrThrow: vi.fn().mockResolvedValue(bank),
        update: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...bank, ...data })),
      },
    };
    const notices = { toHolders: vi.fn(), toPeople: vi.fn(), holders: (_key: string, levels?: string[]) => (levels?.includes('conditional') ? ['bod-chairperson'] : ['manager']) };
    const service = new FinanceService(
      { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService,
      actors,
      audit,
      {} as FilesService,
      notices as unknown as NoticesService,
    );
    return { service, notices };
  }
  const key = 'finance.expense.authorise';
  const yes = { decision: 'authorise' as const, reason: '' };

  it('lets the Manager authorise up to the limit and the Chairperson above it', async () => {
    const manager = person('Diane', [key]);
    const chair = person('Emmanuel', [key], 'conditional');
    await expect(setup(manager).service.authoriseExpense('TR-1', yes)).resolves.toMatchObject({ transaction: { authorisedBy: 'Diane', status: 'Pending validation' } });
    expect(await statusOf(setup(chair).service.authoriseExpense('TR-1', yes))).toBe(403);
    const big = expense({ amount: 500_001 });
    expect(await statusOf(setup(manager, { txn: big }).service.authoriseExpense('TR-1', yes))).toBe(403);
    await expect(setup(chair, { txn: big }).service.authoriseExpense('TR-1', yes)).resolves.toMatchObject({ transaction: { authorisedBy: 'Emmanuel' } });
  });

  it('never lets the recorder authorise, and sends the only Manager’s own expense to the Chairperson', async () => {
    const recorder = person('Aimable', [key]);
    expect(await statusOf(setup(recorder).service.authoriseExpense('TR-1', yes))).toBe(403);
    const chair = person('Emmanuel', [key], 'conditional');
    expect(await statusOf(setup(chair, { managers: ['Aimable'] }).service.authoriseExpense('TR-1', yes))).toBe(0);
  });

  it('rejects with a reason only, and an authorised expense once', async () => {
    const manager = person('Diane', [key]);
    expect(await statusOf(setup(manager).service.authoriseExpense('TR-1', { decision: 'reject', reason: 'no' }))).toBe(400);
    await expect(setup(manager).service.authoriseExpense('TR-1', { decision: 'reject', reason: 'No invoice attached' })).resolves.toMatchObject({
      transaction: { status: 'Rejected', reason: 'No invoice attached' },
    });
    expect(await statusOf(setup(manager, { txn: expense({ authorisedBy: 'Diane' }) }).service.authoriseExpense('TR-1', yes))).toBe(409);
  });

  it('validates an expense only once it is authorised', async () => {
    const board = person('Emmanuel', ['finance.transaction.validate']);
    const decision = { decision: 'validate' as const, reason: '' };
    expect(await statusOf(setup(board).service.reviewTransaction('TR-1', decision))).toBe(409);
    await expect(setup(board, { txn: expense({ authorisedBy: 'Diane' }) }).service.reviewTransaction('TR-1', decision)).resolves.toMatchObject({
      transaction: { status: 'Validated' },
    });
  });

  it('approves a pending account once, never by whoever recorded it', async () => {
    const chair = person('Emmanuel', ['finance.bank-account.approve']);
    const pending = account({ status: 'Pending approval' });
    await expect(setup(chair, { bank: pending }).service.decideAccount('ACC-1', { decision: 'approve', reason: '' })).resolves.toMatchObject({
      account: { status: 'Active', approvedBy: 'Emmanuel' },
    });
    expect(await statusOf(setup(chair).service.decideAccount('ACC-1', { decision: 'approve', reason: '' }))).toBe(409);
    const own = setup(person('Aimable', ['finance.bank-account.approve']), { bank: pending });
    expect(await statusOf(own.service.decideAccount('ACC-1', { decision: 'approve', reason: '' }))).toBe(403);
  });

  it('keeps freezing and closing to whoever approves accounts', async () => {
    const manager = person('Aimable', ['finance.bank-account.set']);
    expect(await statusOf(setup(manager).service.setAccountStatus('ACC-1', { next: 'Frozen', reason: 'Cards replaced' }))).toBe(403);
    const chair = person('Emmanuel', ['finance.bank-account.approve']);
    await expect(setup(chair).service.setAccountStatus('ACC-1', { next: 'Frozen', reason: 'Cards replaced' })).resolves.toMatchObject({ account: { status: 'Frozen' } });
    const pending = account({ status: 'Pending approval' });
    expect(await statusOf(setup(chair, { bank: pending }).service.setAccountStatus('ACC-1', { next: 'Active', reason: 'Skip approval' }))).toBe(409);
  });
});

describe('dividends', () => {
  it('counts only the shares paid in full', () => {
    const purchases = [
      { date: '2026-03-01', shares: 5, value: 5_000 },
      { date: '2026-08-01', shares: 4, value: 6_000 },
    ];
    expect(fullyPaidShares(purchases, 49_000)).toBe(9);
    expect(fullyPaidShares(purchases, 36_999)).toBe(6);
    expect(fullyPaidShares(purchases, 12_000)).toBe(2);
    expect(fullyPaidShares([], 12_000)).toBe(0);
  });

  it('splits whole francs that add up to the total', () => {
    const rows = splitByShares(1_000, [
      { name: 'A', shares: 1 },
      { name: 'B', shares: 1 },
      { name: 'C', shares: 1 },
    ]);
    expect(rows.map((row) => row.amount)).toEqual([334, 333, 333]);
    const uneven = splitByShares(3_750_000, [7, 11, 13, 1].map((shares, index) => ({ name: String(index), shares })));
    expect(uneven.reduce((sum, row) => sum + row.amount, 0)).toBe(3_750_000);
    expect(splitByShares(100, [{ name: 'A', shares: 0 }])).toEqual([]);
  });

  const stored = (data: Row = {}) => ({
    ...meta,
    id: 'DIV-1',
    year: 2025,
    periods: ['2025'],
    profit: 1_000_000,
    ratePercent: 30,
    distributed: 300_000,
    status: 'Calculated',
    calculatedBy: 'Josiane',
    calculatedAt: DAY,
    decidedBy: '',
    decidedAt: null,
    gaResolution: '',
    reason: '',
    paidBy: '',
    paidOn: null,
    payMethod: '',
    payReference: '',
    members: [{ member: 'Jeanne', paidShares: 10, amount: 300_000, settledWith: '' }],
    ...data,
  });
  function setup(actors: ActorService, item: Row | null, profits: Row[] = []) {
    const tx = {
      $executeRaw: vi.fn(),
      $queryRaw: vi.fn().mockResolvedValue([{ value: 1, found: 1 }]),
      cooperative: { findUnique: vi.fn().mockResolvedValue({ name: 'Coop' }), findUniqueOrThrow: vi.fn().mockResolvedValue({ shareValue: 5_000 }) },
      profitStatement: { findMany: vi.fn().mockResolvedValue(profits) },
      member: { findMany: vi.fn().mockResolvedValue([{ name: 'Eric', shares: 5 }, { name: 'Jeanne', shares: 10 }]) },
      sharePayment: {
        findMany: vi.fn().mockResolvedValue([
          { member: 'Jeanne', shares: 10, amount: 50_000, date: DAY, offerId: '', commitmentId: '', createdAt: DAY },
          { member: 'Eric', shares: 5, amount: 10_000, date: DAY, offerId: '', commitmentId: '', createdAt: DAY },
        ]),
      },
      shareOffer: { findMany: vi.fn().mockResolvedValue([]) },
      shareCommitment: { findMany: vi.fn().mockResolvedValue([]) },
      sharePayout: { findMany: vi.fn().mockResolvedValue([]) },
      dividendShare: { deleteMany: vi.fn() },
      dividendYear: {
        findUnique: vi.fn().mockResolvedValue(item),
        findUniqueOrThrow: vi.fn().mockResolvedValue(item),
        create: vi.fn(({ data }: { data: Row & { members: { create: Row[] } } }) =>
          Promise.resolve({ ...stored(), ...data, members: data.members.create.map((row) => ({ settledWith: '', ...row })) }),
        ),
        update: vi.fn(({ data }: { data: Row }) => Promise.resolve({ ...item, ...data })),
      },
    };
    const notices = { toHolders: vi.fn(), toPeople: vi.fn() };
    const service = new DividendsService(
      { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService,
      actors,
      audit,
      notices as unknown as NoticesService,
    );
    return { service, notices };
  }
  const accountant = person('Josiane', ['finance.dividend.calculate']);
  const chair = person('Emmanuel', ['finance.dividend.approve']);
  const profit = { period: '2025', from: new Date('2025-01-01T00:00:00Z'), to: new Date('2025-12-31T00:00:00Z'), profit: 1_000_000 };

  it('shares at least 30% of the validated profit by fully paid shares', async () => {
    const { service, notices } = setup(accountant, null, [profit]);
    const { dividend } = await service.calculate({ year: 2025, rate: 30 });
    expect(dividend).toMatchObject({ distributedRwf: 300_000, status: 'Calculated', rule: 'pro-rata to fully paid shares' });
    expect(dividend.members).toEqual([
      { member: 'Eric', paidShares: 2, amountRwf: 50_000, settledWith: '' },
      { member: 'Jeanne', paidShares: 10, amountRwf: 250_000, settledWith: '' },
    ]);
    expect(notices.toHolders).toHaveBeenCalled();
  });

  it('refuses a year without a validated profit, with a loss, or already approved', async () => {
    expect(await statusOf(setup(accountant, null).service.calculate({ year: 2025, rate: 30 }))).toBe(409);
    expect(await statusOf(setup(accountant, null, [{ ...profit, profit: -5 }]).service.calculate({ year: 2025, rate: 30 }))).toBe(409);
    expect(await statusOf(setup(accountant, stored({ status: 'Approved' }), [profit]).service.calculate({ year: 2025, rate: 30 }))).toBe(409);
  });

  it('needs the General Assembly resolution to approve, and approval to pay', async () => {
    expect(await statusOf(setup(chair, stored()).service.decide(2025, { decision: 'approve', gaResolution: '', reason: '' }))).toBe(400);
    await expect(setup(chair, stored()).service.decide(2025, { decision: 'approve', gaResolution: 'GA-2026-03', reason: '' })).resolves.toMatchObject({
      dividend: { status: 'Approved', gaResolution: 'GA-2026-03' },
    });
    const payment = { paidOn: '2026-12-01', method: 'Cash' as const, reference: 'CASH-1' };
    expect(await statusOf(setup(accountant, stored()).service.pay(2025, payment))).toBe(409);
    const approved = stored({ status: 'Approved', decidedBy: 'Emmanuel' });
    await expect(setup(accountant, approved).service.pay(2025, payment)).resolves.toMatchObject({ dividend: { status: 'Paid', paidOn: '2026-12-01' } });
  });
});
