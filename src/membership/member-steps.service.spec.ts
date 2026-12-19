import { HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import { MemberStepsService } from './member-steps.service.js';
import type { MembersService } from './members.service.js';

const chair = { id: 'acc-1', name: 'Emmanuel Habimana', cooperativeId: 'coop-1', level: 'yes' };
const member = (id: string, data: Record<string, unknown> = {}) => ({ id, name: `Member ${id}`, stage: 'With the Chair', registeredById: 'acc-4', ...data });
const files = { keep: [], added: [] };

function setup(members: ReturnType<typeof member>[], attached: unknown[] = []) {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    member: { findMany: vi.fn().mockResolvedValue(members), updateMany: vi.fn() },
  };
  const notices = { toHolders: vi.fn(), toPeople: vi.fn() };
  const service = new MemberStepsService(
    { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService,
    { authorize: vi.fn().mockResolvedValue(chair) } as unknown as ActorService,
    { log: vi.fn() } as unknown as AuditService,
    { attach: vi.fn().mockResolvedValue(attached) } as unknown as FilesService,
    notices as unknown as NoticesService,
    { toDto: (row: unknown) => row } as unknown as MembersService,
  );
  return { service, tx, notices };
}
const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : -1),
  );

describe('MemberStepsService', () => {
  it('approves a whole list: the members become active and are told', async () => {
    const { service, tx, notices } = setup([member('ABK-0204'), member('ABK-0205')]);
    await expect(service.move({ step: 'approve', numbers: ['ABK-0204', 'ABK-0205'], reason: '', resolution: files })).resolves.toMatchObject({
      message: '2 members are approved and active.',
    });
    expect(tx.member.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ABK-0204', 'ABK-0205'] } },
      data: expect.objectContaining({ stage: 'Approved', status: 'Active' }),
    });
    expect(notices.toPeople).toHaveBeenCalled();
  });

  it('is all or nothing: one member at another step stops the list', async () => {
    const { service, tx } = setup([member('ABK-0204'), member('ABK-0205', { stage: 'Registered' })]);
    expect(await statusOf(service.move({ step: 'approve', numbers: ['ABK-0204', 'ABK-0205'], reason: '', resolution: files }))).toBe(409);
    expect(tx.member.updateMany).not.toHaveBeenCalled();
  });

  it('refuses to approve a member you registered, to verify without the resolution, and to reject without a reason', async () => {
    const own = setup([member('ABK-0204', { registeredById: 'acc-1' })]);
    expect(await statusOf(own.service.move({ step: 'approve', numbers: ['ABK-0204'], reason: '', resolution: files }))).toBe(403);
    const bare = setup([member('ABK-0204', { stage: 'With the Committee' })]);
    expect(await statusOf(bare.service.move({ step: 'verify', numbers: ['ABK-0204'], reason: '', resolution: files }))).toBe(400);
    expect(await statusOf(own.service.move({ step: 'reject', numbers: ['ABK-0204'], reason: 'no', resolution: files }))).toBe(400);
    expect(await statusOf(own.service.move({ step: 'return', numbers: ['ABK-0204', 'ABK-0999'], reason: 'Check the ID.', resolution: files }))).toBe(404);
  });
});
