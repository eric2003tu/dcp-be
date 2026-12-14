import { AccessService } from '../access/access.service.js';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { TokenService } from '@nestjs/authentication';
import type { CreateRoleDto } from './dto/admin.dto.js';
import type { PrivilegesService } from './privileges.service.js';
import { RolesService } from './roles.service.js';

/** A RolesService over a fake database; `taken` lists created-role ids already stored. */
async function setup({ taken = [] as string[], canAssign = true } = {}) {
  const tx = {
    customRole: { create: vi.fn() },
    roleSetting: { create: vi.fn() },
  };
  const db = {
    roleSetting: { findMany: vi.fn().mockResolvedValue([]) },
    privilegeChange: { findMany: vi.fn().mockResolvedValue([]) },
    customPrivilege: { findMany: vi.fn().mockResolvedValue([]) },
    customRole: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(taken.includes(where.id) ? { id: where.id } : null),
      ),
    },
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaService;
  const access = new AccessService(db);
  await access.reload();
  if (!canAssign) vi.spyOn(access, 'can').mockImplementation((_role, key) => key !== 'users.privilege.assign');
  const actors = { authorize: vi.fn().mockResolvedValue({ name: 'Emmanuel Habimana', role: 'system-admin' }) };
  const audit = { log: vi.fn() };
  const privileges = { assignRole: vi.fn().mockResolvedValue({ message: 'Saved.' }) };
  const service = new RolesService(
    db,
    access,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    {} as TokenService,
    privileges as unknown as PrivilegesService,
  );
  return { service, tx, audit, privileges };
}

const input = (data: Partial<CreateRoleDto> = {}): CreateRoleDto => ({
  name: 'Coffee Quality Officer',
  shortName: 'Quality Officer',
  description: 'Grades cherries at the washing station.',
  group: 'Cooperative staff',
  scope: 'cooperative',
  privileges: { 'production.harvest.validate': 'yes' },
  ...data,
});

describe('RolesService.create', () => {
  it('stores the role, its description and history, then gives it its privileges', async () => {
    const { service, tx, audit, privileges } = await setup();
    const result = await service.create(input());

    expect(result.id).toBe('custom-quality-officer');
    expect(tx.customRole.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: 'custom-quality-officer', group: 'Cooperative staff', scope: 'cooperative' }),
    });
    expect(tx.roleSetting.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ roleId: 'custom-quality-officer', description: 'Grades cherries at the washing station.' }),
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'Created role "Coffee Quality Officer"', recordId: 'role:custom-quality-officer' }),
      tx,
    );
    expect(privileges.assignRole).toHaveBeenCalledWith('custom-quality-officer', { 'production.harvest.validate': 'yes' });
  });

  it('numbers the id when another created role already has it', async () => {
    const { service } = await setup({ taken: ['custom-quality-officer'] });
    expect((await service.create(input())).id).toBe('custom-quality-officer-2');
  });

  it('creates a role without privileges without assigning any', async () => {
    const { service, tx, privileges } = await setup();
    await service.create(input({ privileges: {}, description: '' }));
    expect(tx.roleSetting.create).not.toHaveBeenCalled();
    expect(privileges.assignRole).not.toHaveBeenCalled();
  });

  it('refuses a name or short name another role already has', async () => {
    const { service, tx } = await setup();
    await expect(service.create(input({ name: 'cooperative manager', shortName: 'Manager' }))).rejects.toMatchObject({
      fields: { name: expect.any(String), shortName: expect.any(String) },
    });
    expect(tx.customRole.create).not.toHaveBeenCalled();
  });

  it('refuses unknown privileges, and privileges from a role that may not give them, before saving', async () => {
    const unknown = await setup();
    await expect(unknown.service.create(input({ privileges: { 'finance.made.up': 'yes' } }))).rejects.toThrow(
      'Unknown privilege: finance.made.up.',
    );
    expect(unknown.tx.customRole.create).not.toHaveBeenCalled();

    const limited = await setup({ canAssign: false });
    await expect(limited.service.create(input())).rejects.toMatchObject({ status: 403 });
    expect(limited.tx.customRole.create).not.toHaveBeenCalled();
  });
});
