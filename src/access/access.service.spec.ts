import { AccessService } from './access.service.js';
import type { PrismaService } from '../database/prisma.service.js';

type Rows = { roles?: unknown[]; changes?: unknown[]; custom?: unknown[]; customRoles?: unknown[] };

/** An AccessService over a fake database holding the given administrator changes. */
async function accessWith(rows: Rows = {}) {
  const db = {
    roleSetting: { findMany: vi.fn().mockResolvedValue(rows.roles ?? []) },
    privilegeChange: { findMany: vi.fn().mockResolvedValue(rows.changes ?? []) },
    customPrivilege: { findMany: vi.fn().mockResolvedValue(rows.custom ?? []) },
    customRole: { findMany: vi.fn().mockResolvedValue(rows.customRoles ?? []) },
  } as unknown as PrismaService;
  const access = new AccessService(db);
  await access.reload();
  return access;
}

const qualityOfficer = {
  id: 'custom-quality-officer',
  name: 'Coffee Quality Officer',
  shortName: 'Quality Officer',
  group: 'Cooperative staff',
  scope: 'cooperative',
};

const roleSetting = (roleId: string, data: Record<string, unknown>) => ({
  roleId,
  name: null,
  shortName: null,
  description: null,
  active: true,
  inactiveReason: null,
  ...data,
});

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
    expect(access.accessFor('bod-secretary', 'governance.meeting.schedule')).toBe('yes');
    expect(access.accessFor('bod-chairperson', 'governance.meeting.schedule')).toBeNull();
    expect(access.accessFor('bod-chairperson', 'governance.meeting.invite')).toBe('yes');
    expect(access.accessFor('bod-vice-chairperson', 'governance.meeting.invite')).toBe('deputy');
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

  it('adds the roles created in DCS after the published ones, with their stored privileges', async () => {
    const access = await accessWith({
      customRoles: [qualityOfficer],
      changes: [change('production.harvest.validate', { access: { manager: 'all', 'custom-quality-officer': 'yes' } })],
    });
    expect(access.roleIds()).toHaveLength(19);
    expect(access.roleIds().at(-1)).toBe('custom-quality-officer');
    expect(access.hasRole('custom-quality-officer')).toBe(true);
    expect(access.isCustomRole('custom-quality-officer')).toBe(true);
    expect(access.isCustomRole('manager')).toBe(false);
    expect(access.role('custom-quality-officer')).toMatchObject({ scope: 'cooperative', active: true, custom: true });
    expect(access.accessFor('custom-quality-officer', 'production.harvest.validate')).toBe('yes');
    expect(access.granted('custom-quality-officer').map((item) => item.key)).toEqual(['production.harvest.validate']);
    expect(access.grantableRoles('system-admin')).toContain('custom-quality-officer');
    expect(access.grantableRoles('bod-chairperson')).not.toContain('custom-quality-officer');
  });

  it('ignores stored privileges of a role that does not exist', async () => {
    const access = await accessWith({
      changes: [change('production.harvest.validate', { access: { manager: 'all', 'custom-gone': 'yes' } })],
    });
    expect(access.hasRole('custom-gone')).toBe(false);
    expect(access.privilegeRow('production.harvest.validate')?.assigned).toEqual({ manager: 'all' });
  });

  it('compares a created role with its name as created, and does not count its description as a change', async () => {
    const described = await accessWith({
      customRoles: [qualityOfficer],
      roles: [roleSetting('custom-quality-officer', { description: 'Grades cherries.' })],
    });
    expect(described.role('custom-quality-officer').description).toBe('Grades cherries.');
    expect(described.roleChanged('custom-quality-officer')).toBe(false);
    expect(described.publishedRole('custom-quality-officer').name).toBe('Coffee Quality Officer');

    const renamed = await accessWith({
      customRoles: [qualityOfficer],
      roles: [roleSetting('custom-quality-officer', { name: 'Quality and Grading Officer' })],
    });
    expect(renamed.role('custom-quality-officer').name).toBe('Quality and Grading Officer');
    expect(renamed.roleChanged('custom-quality-officer')).toBe(true);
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
