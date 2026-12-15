import type { ConfigService } from '@nestjs/config';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Env } from '../config/env.js';
import { MemberIdService, maskName } from './member-id.service.js';

const actor = { id: 'acc-1', name: 'Jeanne Uwase', role: 'member', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };

function setup({ members = [{ id: 'ABK-0120', name: 'Jeanne Uwase', status: 'Active' }], check = null as Record<string, unknown> | null } = {}) {
  const db = {
    member: { findMany: vi.fn().mockResolvedValue(members) },
    memberIdCheck: {
      findUnique: vi.fn().mockResolvedValue(check),
      upsert: vi.fn(({ update, create }: { update: { failures: number | { increment: number } }; create: { failures: number } }) =>
        Promise.resolve({
          failures: check ? (typeof update.failures === 'number' ? update.failures : Number(check['failures']) + update.failures.increment) : create.failures,
        }),
      ),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };
  const config = { get: () => 'a-test-secret-of-at-least-thirty-two-bytes!' } as unknown as ConfigService<Env, true>;
  const audit = { log: vi.fn() };
  const service = new MemberIdService(
    db as unknown as PrismaService,
    { authorize: vi.fn().mockResolvedValue(actor) } as unknown as ActorService,
    audit as unknown as AuditService,
    config,
  );
  return { service, db, audit };
}

describe('MemberIdService', () => {
  it('confirms the person’s own member ID with a masked name and a token', async () => {
    const { service } = setup();
    const result = await service.verify({ memberId: 'abk-0120' });
    expect(result).toMatchObject({ verified: true, maskedName: 'J***** U****' });
    expect(service.read(result.token)).toEqual({ accountId: 'acc-1', memberId: 'ABK-0120' });
    await expect(service.confirmed(actor, result.token)).resolves.toBe(true);
  });

  it('answers not verified for another number, and locks after the fifth (429)', async () => {
    const recent = new Date();
    const first = await setup().service.verify({ memberId: 'ABK-0999' });
    expect(first).toEqual({ verified: false, maskedName: '', token: '', attemptsLeft: 4 });

    const { service, db } = setup({ check: { failures: 4, lockedUntil: null, updatedAt: recent } });
    await expect(service.verify({ memberId: 'ABK-0999' })).rejects.toMatchObject({ status: 429 });
    expect(db.memberIdCheck.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ failures: 0 }) }));
  });

  it('refuses while locked, without checking the number', async () => {
    const { service, db } = setup({ check: { failures: 0, lockedUntil: new Date(Date.now() + 10 * 60_000), updatedAt: new Date() } });
    await expect(service.verify({ memberId: 'ABK-0120' })).rejects.toMatchObject({ status: 429 });
    expect(db.member.findMany).not.toHaveBeenCalled();
  });

  it('takes an answer without a token as not confirmed, and refuses a forged or foreign one (403)', async () => {
    const { service } = setup();
    await expect(service.confirmed(actor, undefined)).resolves.toBe(false);
    await expect(service.confirmed(actor, 'forged.token')).rejects.toMatchObject({ status: 403 });
    const { token } = await service.verify({ memberId: 'ABK-0120' });
    await expect(service.confirmed({ ...actor, id: 'acc-2' }, token)).rejects.toMatchObject({ status: 403 });
  });

  it('masks names', () => {
    expect(maskName('Jeanne  Uwase')).toBe('J***** U****');
    expect(maskName('Bo')).toBe('B**');
  });
});
