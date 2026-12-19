import type { AccessService } from '../access/access.service.js';
import { roles, type BuiltInRoleId } from '../access/roles.js';
import type { Db } from '../database/tx.js';
import { NoticesService } from './notices.service.js';

describe('NoticesService.toOverseers', () => {
  it('tells RCA and the officers of the cooperative’s own district and sector, nobody else', async () => {
    const officers: { id: string; name: string; role: BuiltInRoleId; unit: string }[] = [
      { id: 'rca', name: 'Grace', role: 'rca-staff', unit: 'Rwanda Cooperative Agency' },
      { id: 'here', name: 'Paul', role: 'dbe', unit: 'Maraba Sector, Huye District' },
      { id: 'there', name: 'Aline', role: 'dbe', unit: 'Kinazi Sector, Ruhango District' },
    ];
    const access = {
      roleIds: () => ['bod-chairperson', 'dbe', 'rca-staff'],
      role: (id: BuiltInRoleId) => roles[id],
      accessFor: () => 'yes',
    } as unknown as AccessService;
    const db = {
      cooperative: { findUniqueOrThrow: vi.fn().mockResolvedValue({ district: 'Huye', sector: 'Maraba' }) },
      account: { findMany: vi.fn().mockResolvedValue(officers) },
      accountNotice: { createMany: vi.fn() },
    };
    const notice = { kind: 'update' as const, title: 'An appeal', detail: 'To decide.' };
    const told = await new NoticesService(access).toOverseers(db as unknown as Db, 'coop-1', 'governance.appeal.decide', notice);
    expect(told.map((person) => person.name)).toEqual(['Grace', 'Paul']);
    expect(db.account.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { role: { in: ['dbe', 'rca-staff'] }, status: 'Active' } }));
    expect(db.accountNotice.createMany).toHaveBeenCalledWith({ data: [{ accountId: 'rca', ...notice }, { accountId: 'here', ...notice }] });
  });
});
