import type { AccountsService } from '../accounts/accounts.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { ArrearsService } from './arrears.service.js';
import type { ShareCapitalService } from './share-capital.service.js';

const overdue = {
  plan: {
    installments: 2,
    firstDue: '2026-10-20',
    due: [
      { reference: 'SC-1', number: 1, of: 2, date: '2026-10-20', amount: 5000, status: 'Paid' },
      { reference: 'SC-1', number: 2, of: 2, date: '2026-11-20', amount: 5000, status: 'Overdue' },
    ],
  },
  overdueSince: '2026-11-20',
};

function setup(member: Record<string, unknown>, balance: Record<string, unknown> = overdue) {
  const row = { id: 'ABK-0120', name: 'Jeanne Uwase', status: 'Active', overdueSince: null, overdueWarnedAt: null, overdueWarnings: 0, ...member };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    member: {
      findFirst: vi.fn().mockResolvedValue({ id: row.id }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(row),
      update: vi.fn(),
    },
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'acc-2' }) },
    shareCommitment: { updateMany: vi.fn() },
  };
  const db = { $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as unknown as PrismaService;
  const shares = { balance: vi.fn().mockResolvedValue(balance) };
  const audit = { record: vi.fn() };
  const accounts = { pushNotice: vi.fn() };
  const notifier = { sharesOverdue: vi.fn().mockResolvedValue(undefined), membershipSuspended: vi.fn().mockResolvedValue(undefined) };
  const service = new ArrearsService(
    db,
    shares as unknown as ShareCapitalService,
    audit as unknown as AuditService,
    accounts as unknown as AccountsService,
    notifier as unknown as Notifier,
  );
  return { service, tx, shares, audit, accounts, notifier };
}

describe('ArrearsService', () => {
  it('warns an overdue member once, in DCS and by email', async () => {
    const { service, tx, accounts, notifier, shares } = setup({});
    await expect(service.check('coop-1', 'Jeanne Uwase', '2026-11-21')).resolves.toBe('warned');

    expect(shares.balance).toHaveBeenCalledWith(tx, 'coop-1', 'Jeanne Uwase', '2026-11-21');
    expect(tx.member.update).toHaveBeenCalledWith({
      where: { id: 'ABK-0120' },
      data: expect.objectContaining({ overdueSince: new Date('2026-11-20T00:00:00.000Z'), overdueWarnings: 1 }),
    });
    expect(accounts.pushNotice).toHaveBeenCalledWith(tx, 'acc-2', expect.objectContaining({ kind: 'membership', title: 'Share installments overdue' }));
    expect(notifier.sharesOverdue).toHaveBeenCalledWith('coop-1', 'Jeanne Uwase', {
      amount: 'RWF 5,000',
      since: '2026-11-20',
      deactivationOn: '2026-12-21',
      reminder: false,
    });
  });

  it('does nothing more the same day (idempotent)', async () => {
    const { service, tx } = setup({ overdueSince: new Date('2026-11-20'), overdueWarnedAt: new Date('2026-11-21T05:00:00Z'), overdueWarnings: 1 });
    await expect(service.check('coop-1', 'Jeanne Uwase', '2026-11-21')).resolves.toBeNull();
    expect(tx.member.update).not.toHaveBeenCalled();
  });

  it('deactivates with the reason after a month, and the commitments lapse', async () => {
    const { service, tx, audit, notifier } = setup({
      overdueSince: new Date('2026-11-20'),
      overdueWarnedAt: new Date('2026-11-21T05:00:00Z'),
      overdueWarnings: 2,
    });
    await expect(service.check('coop-1', 'Jeanne Uwase', '2026-12-20')).resolves.toBeNull();
    await expect(service.check('coop-1', 'Jeanne Uwase', '2026-12-21')).resolves.toBe('deactivated');
    expect(tx.shareCommitment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'Lapsed' }) }));
    expect(tx.member.update).toHaveBeenCalledWith({
      where: { id: 'ABK-0120' },
      data: expect.objectContaining({ status: 'Inactive', statusReason: 'Shares not paid: RWF 5,000 of share installments overdue since 2026-11-20.' }),
    });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'Deactivated member ABK-0120: Jeanne Uwase' }), tx);
    expect(notifier.membershipSuspended).toHaveBeenCalled();
  });

  it('clears the arrears once they are paid', async () => {
    const { service, tx, notifier } = setup(
      { overdueSince: new Date('2026-11-20'), overdueWarnedAt: new Date('2026-11-21T05:00:00Z'), overdueWarnings: 1 },
      { plan: null, overdueSince: '' },
    );
    await expect(service.check('coop-1', 'Jeanne Uwase', '2026-11-25')).resolves.toBe('cleared');
    expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'ABK-0120' }, data: { overdueSince: null, overdueWarnedAt: null, overdueWarnings: 0 } });
    expect(notifier.sharesOverdue).not.toHaveBeenCalled();
  });
});
