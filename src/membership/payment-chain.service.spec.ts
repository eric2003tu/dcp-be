import { HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import type { MemberCmisService } from './member-cmis.service.js';
import type { MemberDocumentsService } from './member-documents.service.js';
import { PaymentChainService } from './payment-chain.service.js';
import type { ShareCapitalService } from './share-capital.service.js';

const chair = { id: 'acc-1', name: 'Emmanuel Habimana', roleShortName: 'BOD Chairperson', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
const row = (data: Record<string, unknown> = {}) => ({
  id: 'SC-2421',
  cooperativeId: 'coop-1',
  member: 'Jeanne Uwase',
  shares: 3,
  amount: 5000,
  status: 'With the Chair',
  committeeBy: 'Claudine Mukamana',
  commitmentId: 'COM-2026-001',
  ...data,
});

function setup(payment: Record<string, unknown>, { actor = chair, plan = { due: [] as { reference: string; status: string }[] } } = {}) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    $executeRaw: vi.fn(),
    sharePayment: {
      findUnique: vi.fn().mockResolvedValue(payment),
      findMany: vi.fn().mockResolvedValue([{ id: 'SC-2421', commitmentId: 'COM-2026-001' }]),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...payment, ...data })),
    },
    member: { findFirst: vi.fn().mockResolvedValue({ id: 'ABK-0120' }), update: vi.fn() },
    shareCommitment: { findMany: vi.fn().mockResolvedValue([{ id: 'COM-2026-001' }]), updateMany: vi.fn() },
  };
  const db = { $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx) } as unknown as PrismaService;
  const notices = { toPerson: vi.fn(), toHolders: vi.fn() };
  const documents = { issueWhenPaid: vi.fn().mockResolvedValue(['CARD-2026-001', 'CERT-2026-001']) };
  const cmis = { sharesChanged: vi.fn().mockResolvedValue(undefined) };
  const shares = {
    balance: vi.fn().mockResolvedValue({ plan }),
    paymentDto: (item: Record<string, unknown>) => ({ ...item, reference: item['id'] }),
  };
  const actors = { authorize: vi.fn().mockResolvedValue(actor) };
  const service = new PaymentChainService(
    db,
    actors as unknown as ActorService,
    { log: vi.fn() } as unknown as AuditService,
    notices as unknown as NoticesService,
    { payment: vi.fn().mockResolvedValue(undefined) } as unknown as Notifier,
    shares as unknown as ShareCapitalService,
    documents as unknown as MemberDocumentsService,
    cmis as unknown as MemberCmisService,
  );
  return { service, tx, notices, documents, cmis, actors };
}

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : -1),
  );
const body = { reason: '' };

describe('PaymentChainService', () => {
  it('goes from the Committee to the Chair, who is told', async () => {
    const { service, actors, notices, tx } = setup(row({ status: 'Awaiting verification', committeeBy: '' }));
    const result = await service.move('SC-2421', 'verify', body);
    expect(result.payment.status).toBe('With the Chair');
    expect(actors.authorize).toHaveBeenCalledWith('membership.contribution.sc-verify');
    expect(notices.toHolders).toHaveBeenCalledWith(tx, 'coop-1', 'membership.contribution.approve', expect.anything(), { except: 'Jeanne Uwase' });
    expect(tx.member.update).not.toHaveBeenCalled();
  });

  it('counts an approved payment: shares, commitment, documents and CMIS', async () => {
    const { service, tx, documents, cmis } = setup(row(), { plan: { due: [{ reference: 'SC-2421', status: 'Paid' }] } });
    await expect(service.move('SC-2421', 'approve', body)).resolves.toMatchObject({ payment: { status: 'Paid' } });
    expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'ABK-0120' }, data: expect.objectContaining({ shares: { increment: 3 } }) });
    expect(tx.shareCommitment.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['COM-2026-001'] } }, data: expect.objectContaining({ status: 'Completed' }) });
    expect(documents.issueWhenPaid).toHaveBeenCalled();
    expect(cmis.sharesChanged).toHaveBeenCalledWith('coop-1', 'ABK-0120');
  });

  it('keeps a commitment active while installments are left', async () => {
    const { service, tx } = setup(row(), { plan: { due: [{ reference: 'SC-2421', status: 'Paid' }, { reference: 'SC-2421', status: 'Due' }] } });
    await service.move('SC-2421', 'approve', body);
    expect(tx.shareCommitment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a step out of order, a missing reason, and your own payment', async () => {
    expect(await statusOf(setup(row({ status: 'Awaiting verification' })).service.move('SC-2421', 'approve', body))).toBe(409);
    expect(await statusOf(setup(row({ status: 'Paid' })).service.move('SC-2421', 'verify', body))).toBe(409);
    expect(await statusOf(setup(row()).service.move('SC-2421', 'reject', { reason: 'no' }))).toBe(400);
    expect(await statusOf(setup(row({ member: chair.name })).service.move('SC-2421', 'approve', body))).toBe(403);
    expect(await statusOf(setup(row({ committeeBy: chair.name })).service.move('SC-2421', 'approve', body))).toBe(403);
  });

  it('never takes an older client’s rejection for a verification', async () => {
    const { service, tx } = setup(row({ status: 'Awaiting verification' }));
    expect(await statusOf(service.move('SC-2421', 'verify', { reason: 'Not received.', decision: 'reject' }))).toBe(409);
    expect(tx.sharePayment.update).not.toHaveBeenCalled();
  });
});
