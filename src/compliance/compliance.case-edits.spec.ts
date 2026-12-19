import type { AccessService } from '../access/access.service.js';
import type { ActorService } from '../access/actor.service.js';
import type { AccountsService } from '../accounts/accounts.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { ComplianceService } from './compliance.service.js';

const chair = { id: 'acc-9', name: 'Alice Mukamana', roleShortName: 'SC Chairperson', group: 'Supervisory Committee', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
const member = { ...chair, id: 'acc-2', name: 'Jeanne Uwase', roleShortName: 'Member', group: 'Member' };
const row = {
  ref: 'AUD-2026-014', kind: 'audit', title: 'Audit of the cash book', cooperativeId: 'coop-1', cooperative: 'Abakundakawa', origin: '',
  requester: 'Jeanne Uwase', requesterId: 'acc-2', requesterRole: 'Member', urgency: 'Normal', requestedOn: new Date('2026-12-01'),
  description: 'Cash withdrawals without receipts.', stage: 0, status: 'Submitted', records: [], checklist: null, findings: [], report: null, responses: null,
};
const pdf = { id: 'f-1', name: 'bank.pdf' };

function setup(actor: object, over: object = {}, reviews = 0) {
  let saved: Record<string, unknown> = { ...row, ...over };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    complianceCase: {
      findUnique: vi.fn(() => Promise.resolve(saved)),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve((saved = { ...saved, ...data }))),
    },
    correctiveAction: { groupBy: vi.fn().mockResolvedValue([]) },
    externalReview: { count: vi.fn().mockResolvedValue(reviews) },
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'acc-2' }) },
  };
  const db = { complianceCase: { findUnique: vi.fn(() => Promise.resolve(saved)) }, $transaction: (work: (client: typeof tx) => unknown) => work(tx) };
  const notifier = { complianceRequest: vi.fn().mockResolvedValue(undefined) };
  const attach = vi.fn((_db: unknown, _actor: unknown, input: { added: string[] }) => Promise.resolve(input.added.length ? [pdf] : []));
  const service = new ComplianceService(
    db as unknown as PrismaService,
    { authorize: vi.fn().mockResolvedValue(actor) } as unknown as ActorService,
    {} as AccessService,
    { log: vi.fn() } as unknown as AuditService,
    { attach } as unknown as FilesService,
    { pushNotice: vi.fn() } as unknown as AccountsService,
    notifier as unknown as Notifier,
  );
  return { service, notifier };
}
const status = (code: number) => expect.objectContaining({ status: code }) as Error;
const edit = { title: 'Audit of the 2026 sales', description: 'Sales were recorded twice in March.', urgency: 'Urgent' as const };

describe('compliance requests', () => {
  it('lets only the requester edit, and only before it is accepted', async () => {
    const { case: item } = await setup(member).service.editRequest(row.ref, edit);
    expect(item).toMatchObject(edit);
    await expect(setup(chair).service.editRequest(row.ref, edit)).rejects.toEqual(status(403));
    await expect(setup(member, { stage: 1 }).service.editRequest(row.ref, edit)).rejects.toEqual(status(409));
  });

  it('moves an accepted request to planning and closes a rejected one, telling the requester', async () => {
    const accepted = setup(chair);
    expect((await accepted.service.decideRequest(row.ref, { decision: 'accept', reason: '' })).case).toMatchObject({ stage: 1, status: 'Planned' });
    expect(accepted.notifier.complianceRequest).toHaveBeenCalledTimes(1);
    const rejected = await setup(chair).service.decideRequest(row.ref, { decision: 'reject', reason: 'Already audited' });
    expect(rejected.case).toMatchObject({ status: 'Closed', closedReason: 'Declined: Already audited' });
  });

  it('refuses a decision on one\'s own request, twice, or on a dispute RCA handles', async () => {
    const accept = { decision: 'accept' as const, reason: '' };
    await expect(setup({ ...chair, id: 'acc-2' }).service.decideRequest(row.ref, accept)).rejects.toEqual(status(403));
    await expect(setup(chair, { stage: 2 }).service.decideRequest(row.ref, accept)).rejects.toEqual(status(409));
    await expect(setup(chair, { kind: 'arbitration' }).service.decideRequest(row.ref, accept)).rejects.toEqual(status(403));
  });
});

describe('records, requirements and findings', () => {
  const records = [{ item: 'Bank statements', received: false }];

  it('marks a provided record received with its document, then refuses to remove it', async () => {
    const { service } = setup(member, { stage: 2, records });
    const result = await service.provideRecord(row.ref, { record: 'Bank statements', note: '2025', files: { keep: [], added: ['f-1'] } });
    expect(result.case.records).toEqual([expect.objectContaining({ received: true, providedBy: member.name, files: [pdf] })]);
    await expect(service.removeRecord(row.ref, 'Bank statements')).rejects.toEqual(status(409));
  });

  it('needs a document, and a record that is on the list', async () => {
    const files = { keep: [], added: [] };
    await expect(setup(member, { records }).service.provideRecord(row.ref, { record: 'Bank statements', note: '', files })).rejects.toEqual(status(400));
    await expect(setup(member, { records }).service.provideRecord(row.ref, { record: 'Other', note: '', files })).rejects.toEqual(status(404));
  });

  it('holds an inspection until every requirement is assessed', async () => {
    const checklist = [{ item: 'Bylaws in force', evidence: '', result: 'Not assessed', note: '' }];
    const { service } = setup(chair, { kind: 'inspection', stage: 3, checklist });
    await expect(service.advance(row.ref)).rejects.toThrow('1 requirement is not assessed yet.');
  });

  it('edits and deletes findings until the cooperative responded or RCA reviews them', async () => {
    const findings = [{ id: 'AUD-F01', title: 'Late deposits', severity: 'High', recommendation: 'Deposit daily.' }];
    const changed = { title: 'Late cash deposits', severity: 'Medium' as const, recommendation: 'Deposit within 48 hours.' };
    expect((await setup(chair, { stage: 4, findings }).service.editFinding(row.ref, 'AUD-F01', changed)).case.findings).toEqual([{ id: 'AUD-F01', ...changed }]);
    expect((await setup(chair, { stage: 4, findings }).service.deleteFinding(row.ref, 'AUD-F01', 'Recorded twice')).case.findings).toEqual([]);
    await expect(setup(chair, { stage: 4, findings }, 1).service.deleteFinding(row.ref, 'AUD-F01', 'Recorded twice')).rejects.toEqual(status(409));
    await expect(setup(chair, { stage: 4, findings, responses: [{}] }).service.deleteFinding(row.ref, 'AUD-F01', 'Recorded twice')).rejects.toEqual(status(409));
    await expect(setup(chair, { stage: 6, findings }).service.editFinding(row.ref, 'AUD-F01', changed)).rejects.toEqual(status(409));
  });
});
