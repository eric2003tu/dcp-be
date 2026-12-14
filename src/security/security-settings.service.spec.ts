import { AccessService } from '../access/access.service.js';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { DEFAULT_SECURITY, SecuritySettingsService } from './security-settings.service.js';

const DEMO = /@demo\.dcs\.test$/;

async function setup({ mail = true, adminEmail = 'admin@rca.gov.rw', saved = null as null | { signInCodeRoles: string[]; approvalCodes: boolean } } = {}) {
  const tx = { securitySetting: { upsert: vi.fn(({ create }: { create: object }) => Promise.resolve({ ...create, updatedAt: new Date() })) } };
  const db = {
    roleSetting: { findMany: vi.fn().mockResolvedValue([]) },
    privilegeChange: { findMany: vi.fn().mockResolvedValue([]) },
    customPrivilege: { findMany: vi.fn().mockResolvedValue([]) },
    customRole: { findMany: vi.fn().mockResolvedValue([]) },
    securitySetting: {
      findUnique: vi.fn().mockResolvedValue(saved ? { ...saved, updatedBy: 'Grace', updatedAt: new Date() } : null),
    },
    account: {
      findUniqueOrThrow: vi.fn().mockResolvedValue({ email: adminEmail }),
      findMany: vi.fn().mockResolvedValue([
        { id: 'a1', name: 'Aline', username: 'aline', email: 'aline@demo.dcs.test', role: 'manager' },
        { id: 'a2', name: 'Bosco', username: 'bosco', email: 'bosco@coop.rw', role: 'manager' },
      ]),
    },
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaService;
  const access = new AccessService(db);
  await access.reload();
  const actors = { authorize: vi.fn().mockResolvedValue({ id: 'admin', name: 'Grace Mutesi', role: 'system-admin' }) };
  const audit = { log: vi.fn() };
  const notifier = {
    undeliverable: vi.fn((email: string) =>
      !mail ? 'DCS has no mail server set up (MAIL_HOST), so emails are not sent.' : DEMO.test(email) ? `${email} is a demonstration address, which is never emailed.` : null,
    ),
  };
  const service = new SecuritySettingsService(
    db,
    access,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    notifier as unknown as Notifier,
  );
  return { service, tx, audit };
}

describe('SecuritySettingsService', () => {
  it('has no codes until the System Administrator turns them on', async () => {
    const { service } = await setup();
    expect(await service.get()).toEqual(DEFAULT_SECURITY);
    expect(await service.signInCodeFor('system-admin')).toBe(false);
  });

  it('saves the roles in matrix order, logs the change and lists who cannot receive codes', async () => {
    const { service, tx, audit } = await setup();
    const result = await service.update({ signInCodeRoles: ['manager', 'system-admin'], approvalCodes: false });

    expect(tx.securitySetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ signInCodeRoles: ['system-admin', 'manager'] }) }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'Changed the security settings', detail: 'sign-in codes: none → System Admin, Manager' }),
      tx,
    );
    expect(result.security.unreachable).toEqual({
      total: 1,
      accounts: [expect.objectContaining({ accountId: 'a1', role: 'Manager' })],
    });
    expect(result.message).toContain('1 active account cannot receive codes');
    expect(await service.signInCodeFor('manager')).toBe(true);
  });

  it('refuses codes while DCS cannot send email', async () => {
    const { service, tx } = await setup({ mail: false });
    await expect(service.update({ signInCodeRoles: [], approvalCodes: true })).rejects.toMatchObject({ status: 409 });
    expect(tx.securitySetting.upsert).not.toHaveBeenCalled();
  });

  it('refuses codes that would lock out the administrator making the change', async () => {
    const { service } = await setup({ adminEmail: 'admin@demo.dcs.test' });
    await expect(service.update({ signInCodeRoles: ['system-admin'], approvalCodes: false })).rejects.toMatchObject({
      status: 409,
      fields: { signInCodeRoles: 'Your own account cannot receive codes.' },
    });
    // Codes for other roles only are fine.
    await expect(service.update({ signInCodeRoles: ['manager'], approvalCodes: false })).resolves.toBeDefined();
  });

  it('refuses unknown roles', async () => {
    const { service } = await setup();
    await expect(service.update({ signInCodeRoles: ['custom-nobody'], approvalCodes: false })).rejects.toMatchObject({
      fields: { signInCodeRoles: 'Choose existing roles.' },
    });
  });

  it('can always turn codes off, even without a mail server', async () => {
    const { service, tx } = await setup({ mail: false, saved: { signInCodeRoles: ['manager'], approvalCodes: true } });
    await service.update({ signInCodeRoles: [], approvalCodes: false });
    expect(tx.securitySetting.upsert).toHaveBeenCalled();
  });
});
