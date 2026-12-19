import { HttpException } from '@nestjs/common';
import type { PasswordHasher, TokenService } from '@nestjs/authentication';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import type { CmisClient } from './cmis/cmis.client.js';
import { CooperativesService } from './cooperatives.service.js';

const admin = { id: 'acc-0', name: 'System Administrator', roleShortName: 'System Admin', cooperativeId: '', scope: 'all' };

function setup(coop: Record<string, unknown> | null = { id: 'coop-1', name: 'Abakundakawa', archivedAt: null }) {
  const accounts = [
    { id: 'acc-1', name: 'Emmanuel Habimana', email: 'emmanuel@example.org' },
    { id: 'acc-2', name: 'Jeanne Uwase', email: 'jeanne@example.org' },
  ];
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    cooperative: { findUnique: vi.fn().mockResolvedValue(coop), update: vi.fn() },
    account: { findMany: vi.fn().mockResolvedValue(accounts), updateMany: vi.fn() },
    accountNotice: { createMany: vi.fn() },
  };
  const db = { $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as unknown as PrismaService;
  const audit = { log: vi.fn() };
  const tokens = { revokeAll: vi.fn().mockResolvedValue(undefined) };
  const notifier = { accountStatus: vi.fn() };
  const service = new CooperativesService(
    db,
    { authorize: vi.fn().mockResolvedValue(admin) } as unknown as ActorService,
    audit as unknown as AuditService,
    {} as CmisClient,
    tokens as unknown as TokenService,
    notifier as unknown as Notifier,
    {} as PasswordHasher,
  );
  return { service, tx, audit, tokens, notifier };
}

describe('CooperativesService.archive', () => {
  it('archives the cooperative, closes and signs out its accounts, and logs it', async () => {
    const { service, tx, audit, tokens, notifier } = setup();
    const result = await service.archive('coop-1', 'Registered twice by mistake.');

    expect(tx.cooperative.update).toHaveBeenCalledWith({
      where: { id: 'coop-1' },
      data: { archivedAt: expect.any(Date), archivedBy: 'System Administrator', archiveReason: 'Registered twice by mistake.' },
    });
    expect(tx.account.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['acc-1', 'acc-2'] } },
      data: { status: 'Inactive', statusReason: 'The cooperative Abakundakawa was deleted from DCS: Registered twice by mistake.' },
    });
    expect(tokens.revokeAll).toHaveBeenCalledTimes(2);
    expect(notifier.accountStatus).toHaveBeenCalledTimes(2);
    expect(audit.log).toHaveBeenCalledWith(admin, expect.objectContaining({ action: 'Deleted (archived) cooperative Abakundakawa' }), tx);
    expect(result.message).toBe('Abakundakawa was deleted. 2 user accounts were closed; its records are kept in the archive.');
  });

  it('refuses a cooperative already deleted, or unknown', async () => {
    const archived = setup({ id: 'coop-1', name: 'Abakundakawa', archivedAt: new Date() });
    await expect(archived.service.archive('coop-1', 'Again please.')).rejects.toSatisfy((error: HttpException) => error.getStatus() === 409);
    const missing = setup(null);
    await expect(missing.service.archive('coop-9', 'Not there.')).rejects.toSatisfy((error: HttpException) => error.getStatus() === 404);
    expect(missing.tx.cooperative.update).not.toHaveBeenCalled();
  });
});
