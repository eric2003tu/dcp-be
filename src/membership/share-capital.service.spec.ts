import { HttpException } from '@nestjs/common';
import type { ActorService } from '../access/actor.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { ShareCapitalService } from './share-capital.service.js';

const board = { id: 'acc-1', name: 'Emmanuel Habimana', roleShortName: 'BOD Chairperson', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
const member = { ...board, id: 'acc-2', name: 'Jeanne Uwase', roleShortName: 'Member' };
const file = { id: 'f-1', name: 'momo.jpg', docType: 'Proof of payment', size: 10, mime: 'image/jpeg', uploadedBy: 'Jeanne Uwase', uploadedAt: '2026-12-01T08:00:00.000Z' };

const payoutRow = (data: Record<string, unknown> = {}) => ({
  id: 'PAY-2026-003',
  cooperativeId: 'coop-1',
  createdBy: 'Jeanne Uwase',
  createdAt: new Date('2026-12-02T08:00:00Z'),
  updatedBy: 'Jeanne Uwase',
  updatedAt: new Date('2026-12-02T08:00:00Z'),
  source: 'Entered in DCS',
  member: 'Jeanne Uwase',
  reason: 'Leaving the cooperative.',
  shares: 5,
  capital: 25_000,
  profit: 3120,
  total: 28_120,
  date: new Date('2026-12-02'),
  status: 'Requested',
  decidedBy: '',
  decidedAt: null,
  decisionReason: '',
  refundAt: null,
  paidBy: '',
  paidAt: null,
  losses: 0,
  otherDividends: 0,
  documents: [],
  decidedById: null,
  payMethod: '',
  payReference: '',
  paidOn: null,
  ...data,
});

const paymentRow = (data: Record<string, unknown> = {}) => ({
  id: 'SC-2421',
  cooperativeId: 'coop-1',
  createdBy: 'Jeanne Uwase',
  createdAt: new Date('2026-11-20T08:00:00Z'),
  updatedBy: 'Jeanne Uwase',
  updatedAt: new Date('2026-11-20T08:00:00Z'),
  source: 'Entered in DCS',
  member: 'Jeanne Uwase',
  offerId: 'OFF-2026-01',
  shares: 2,
  amount: 2000,
  type: 'Installment 1 of 5',
  method: 'MTN Mobile Money',
  transactionId: 'MP1',
  date: new Date('2026-11-20'),
  status: 'Awaiting verification',
  verifiedBy: '',
  verifiedOn: null,
  rejectReason: '',
  committeeBy: '',
  committeeOn: null,
  commitmentId: '',
  proof: [],
  installments: 5,
  ...data,
});

function setup(actor: Record<string, unknown> = board) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    sharePayout: {
      findUnique: vi.fn().mockResolvedValue(payoutRow()),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve(payoutRow(data))),
    },
    sharePayment: {
      findUnique: vi.fn().mockResolvedValue(paymentRow()),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve(paymentRow(data))),
    },
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'acc-2' }) },
    member: { findFirst: vi.fn().mockResolvedValue({ id: 'ABK-0120', name: 'Jeanne Uwase', statusHistory: [] }), update: vi.fn() },
    shareCommitment: { updateMany: vi.fn() },
    dividendShare: { updateMany: vi.fn() },
  };
  const db = { $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)) } as unknown as PrismaService;
  const actors = { authorize: vi.fn().mockResolvedValue(actor), can: vi.fn().mockResolvedValue(true) };
  const audit = { log: vi.fn() };
  const notifier = { payout: vi.fn().mockResolvedValue(undefined) };
  const files = { attach: vi.fn().mockResolvedValue([file]) };
  const notices = { toPerson: vi.fn(), toPeople: vi.fn(), toHolders: vi.fn() };
  const service = new ShareCapitalService(
    db,
    actors as unknown as ActorService,
    audit as unknown as AuditService,
    notifier as unknown as Notifier,
    files as unknown as FilesService,
    notices as unknown as NoticesService,
  );
  return { service, tx, audit, notifier, files, notices };
}

const statusOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 0;
  } catch (error) {
    return error instanceof HttpException ? error.getStatus() : -1;
  }
};
const soon = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16);

describe('ShareCapitalService · returns of shares', () => {
  it('approves with the refund time (Kigali when no zone is given) and notifies the member', async () => {
    const { service, tx, notices, notifier } = setup();
    const result = await service.decidePayout('PAY-2026-003', { decision: 'approve', reason: '', refundAt: soon });

    expect(result.payout.status).toBe('Approved');
    const data = tx.sharePayout.update.mock.calls[0]![0].data;
    expect(data.refundAt).toEqual(new Date(`${soon}+02:00`));
    expect(data.decidedBy).toBe('Emmanuel Habimana');
    expect(notices.toPerson).toHaveBeenCalledWith(tx, 'coop-1', 'Jeanne Uwase', expect.objectContaining({ kind: 'membership', title: 'Return of shares PAY-2026-003 approved' }));
    expect(notifier.payout).toHaveBeenCalledWith('coop-1', 'Jeanne Uwase', expect.objectContaining({ change: 'approved' }));
  });

  it('needs a reason to reject and a future refund time to approve', async () => {
    const { service, tx } = setup();
    expect(await statusOf(service.decidePayout('PAY-2026-003', { decision: 'reject', reason: '' }))).toBe(400);
    expect(await statusOf(service.decidePayout('PAY-2026-003', { decision: 'approve', reason: '' }))).toBe(400);
    expect(await statusOf(service.decidePayout('PAY-2026-003', { decision: 'approve', reason: '', refundAt: '2020-01-01T10:00' }))).toBe(400);
    expect(tx.sharePayout.update).not.toHaveBeenCalled();
  });

  it('treats older "Calculated" requests as waiting, and refuses one already decided', async () => {
    const { service, tx } = setup();
    tx.sharePayout.findUnique.mockResolvedValueOnce(payoutRow({ status: 'Calculated' }));
    await expect(service.decidePayout('PAY-2026-003', { decision: 'reject', reason: 'Shares are pledged for a loan.' })).resolves.toMatchObject({
      payout: { status: 'Rejected', decisionReason: 'Shares are pledged for a loan.' },
    });
    tx.sharePayout.findUnique.mockResolvedValueOnce(payoutRow({ status: 'Approved' }));
    expect(await statusOf(service.decidePayout('PAY-2026-003', { decision: 'reject', reason: 'Changed our mind.' }))).toBe(409);
  });

  it('never lets a Board member decide on their own request', async () => {
    const { service } = setup({ ...board, name: 'Jeanne Uwase' });
    expect(await statusOf(service.decidePayout('PAY-2026-003', { decision: 'approve', reason: '', refundAt: soon }))).toBe(403);
  });

  it('pays only an approved return', async () => {
    const { service, tx } = setup();
    expect(await statusOf(service.markPayoutPaid('PAY-2026-003'))).toBe(409);
    tx.sharePayout.findUnique.mockResolvedValueOnce(payoutRow({ status: 'Approved', decidedById: 'acc-9' }));
    await expect(service.markPayoutPaid('PAY-2026-003', { method: 'bank', reference: 'BK-1' })).resolves.toMatchObject({ payout: { status: 'Paid', paidBy: 'Emmanuel Habimana' } });
    // The shares are returned, so the membership ends.
    expect(tx.member.update).toHaveBeenCalledWith({ where: { id: 'ABK-0120' }, data: expect.objectContaining({ shares: 0, status: 'Inactive' }) });
  });

  it('never lets whoever approved a return pay it', async () => {
    const { service, tx } = setup();
    tx.sharePayout.findUnique.mockResolvedValueOnce(payoutRow({ status: 'Approved', decidedById: 'acc-1' }));
    expect(await statusOf(service.markPayoutPaid('PAY-2026-003'))).toBe(403);
  });
});

describe('ShareCapitalService · proof of payment', () => {
  it('refuses a payment without proof', async () => {
    const { service } = setup(member);
    const error = await service
      .payInstallment({ amount: 2000, method: 'MTN Mobile Money', transactionId: 'MP123', memberNumber: '', proof: { keep: [], added: [] } })
      .catch((caught: HttpException) => caught.getResponse());
    expect(error).toMatchObject({ statusCode: 400, fields: { proof: expect.any(String) } });
  });

  it('adds proof to the member’s own payment while it waits', async () => {
    const { service, tx } = setup(member);
    tx.sharePayment.findUnique.mockResolvedValueOnce(paymentRow({ proof: [{ ...file, id: 'f-0', name: 'first.jpg' }] }));
    const result = await service.addProof('SC-2421', { proof: { keep: [], added: ['f-1'] } });
    expect(result.payment.proof.map((item) => item.id)).toEqual(['f-0', 'f-1']);
  });

  it('refuses proof on someone else’s payment or once it was verified', async () => {
    const { service, tx } = setup({ ...member, name: 'Eric Niyonzima' });
    expect(await statusOf(service.addProof('SC-2421', { proof: { keep: [], added: ['f-1'] } }))).toBe(404);
    const own = setup(member);
    own.tx.sharePayment.findUnique.mockResolvedValueOnce(paymentRow({ status: 'Paid' }));
    expect(await statusOf(own.service.addProof('SC-2421', { proof: { keep: [], added: ['f-1'] } }))).toBe(409);
    expect(tx.sharePayment.update).not.toHaveBeenCalled();
  });
});

describe('ShareCapitalService · payment DTO', () => {
  it('returns the stored proof (empty on older rows)', () => {
    const { service } = setup();
    expect(service.paymentDto(paymentRow({ proof: [file] }) as never).proof).toEqual([file]);
    expect(FilesService.refs(null)).toEqual([]);
  });
});
