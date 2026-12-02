import { AccessService } from './access.service.js';
import type { PrismaService } from '../database/prisma.service.js';

type Rows = { roles?: unknown[]; changes?: unknown[]; custom?: unknown[] };

/** An AccessService over a fake database holding the given administrator changes. */
async function accessWith(rows: Rows = {}) {
  const db = {
    roleSetting: { findMany: vi.fn().mockResolvedValue(rows.roles ?? []) },
    privilegeChange: { findMany: vi.fn().mockResolvedValue(rows.changes ?? []) },
    customPrivilege: { findMany: vi.fn().mockResolvedValue(rows.custom ?? []) },
  } as unknown as PrismaService;
  const access = new AccessService(db);
  await access.reload();
  return access;
}

const change = (key: string, data: Record<string, unknown>) => ({
  key,
  label: null,
  note: null,
  active: null,
  access: null,
  availability: 'live',
  availabilityNote: '',
  availabilityUntil: '',
  notify: true,
  availabilityBy: '',
  availabilityAt: null,
  ...data,
});

describe('AccessService', () => {
  it('applies the published matrix', async () => {
    const access = await accessWith();
    expect(access.accessFor('bod-chairperson', 'governance.meeting.schedule')).toBe('yes');
    expect(access.accessFor('bod-vice-chairperson', 'governance.meeting.schedule')).toBe('deputy');
    expect(access.accessFor('member', 'production.harvest.record')).toBe('own');
    expect(access.accessFor('member', 'finance.income.record')).toBeNull();
  });

  it('gives RCA staff read-only oversight of every module', async () => {
    const access = await accessWith();
    expect(access.accessFor('rca-staff', 'finance.transaction.view')).toBe('all');
    expect(access.can('rca-staff', 'finance.income.record')).toBe(false);
  });

  it('applies the administrator’s assignment instead of the published one', async () => {
    const access = await accessWith({ changes: [change('finance.income.record', { access: { accountant: 'yes' } })] });
    expect(access.can('accountant', 'finance.income.record')).toBe(true);
    expect(access.can('manager', 'finance.income.record')).toBe(false);
    expect(access.privilegeRow('finance.income.record')?.changed).toBe(true);
  });

  it('grants nothing for a deactivated or offline privilege, but keeps its assignment', async () => {
    const access = await accessWith({
      changes: [
        change('finance.income.record', { active: false }),
        change('finance.expense.record', { availability: 'offline', availabilityNote: 'Being fixed' }),
      ],
    });
    expect(access.can('manager', 'finance.income.record')).toBe(false);
    expect(access.can('manager', 'finance.expense.record')).toBe(false);
    expect(access.privilegeRow('finance.expense.record')?.assigned).toEqual({ manager: 'yes' });
    expect(access.privilegeNoticesFor('manager').map((n) => n.key)).toEqual(['finance.expense.record']);
  });

  it('removes every privilege of a deactivated role', async () => {
    const access = await accessWith({
      roles: [{ roleId: 'cashier', name: null, shortName: null, description: null, active: false, inactiveReason: 'Post vacant' }],
    });
    expect(access.can('cashier', 'finance.ledger.record')).toBe(false);
    expect(access.granted('cashier')).toEqual([]);
    expect(access.role('cashier').inactiveReason).toBe('Post vacant');
  });

  it('follows the access chain', async () => {
    const access = await accessWith();
    expect(access.grantableRoles('rca-staff')).toEqual(['bod-chairperson', 'bod-vice-chairperson', 'bod-secretary', 'bod-advisor']);
    expect(access.grantableRoles('bod-chairperson')).toContain('manager');
    expect(access.grantableRoles('bod-chairperson')).not.toContain('dco');
    expect(access.grantableRoles('member')).toEqual([]);
    expect(access.grantableRoles('system-admin')).toHaveLength(18);
  });

  it('lets the board manage accounts of its own cooperative only, and nobody their own account', async () => {
    const access = await accessWith();
    const chair = { id: 'a', role: 'bod-chairperson' as const, cooperativeId: 'coop-1', lastLoginAt: null };
    expect(access.canManageAccount(chair, { id: 'b', role: 'member', cooperativeId: 'coop-1', lastLoginAt: null })).toBe(true);
    expect(access.canManageAccount(chair, { id: 'c', role: 'member', cooperativeId: 'coop-2', lastLoginAt: null })).toBe(false);
    expect(access.canManageAccount(chair, { id: 'd', role: 'rca-staff', cooperativeId: '', lastLoginAt: null })).toBe(false);
    expect(access.canManageAccount(chair, chair)).toBe(false);
  });
});
