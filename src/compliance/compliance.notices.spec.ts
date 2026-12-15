import type { AccessService } from '../access/access.service.js';
import type { ActorService } from '../access/actor.service.js';
import type { AccountsService } from '../accounts/accounts.service.js';
import type { AuditService } from '../audit/audit.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { ComplianceService } from './compliance.service.js';

const committee = { id: 'acc-9', name: 'Alice Mukamana', roleShortName: 'SC Chairperson', cooperativeId: 'coop-1', scope: ['coop-1'] };
const request = {
  ref: 'AUD-2026-014',
  kind: 'audit',
  title: 'Audit of the 2026 cash book',
  cooperativeId: 'coop-1',
  cooperative: 'Abakundakawa',
  origin: 'Requested by a member',
  requester: 'Jeanne Uwase',
  requesterId: 'acc-2',
  requesterRole: 'Member',
  urgency: 'Normal',
  requestedOn: new Date('2026-12-01'),
  description: 'Cash withdrawals without receipts.',
  stage: 0,
  status: 'Submitted',
  records: [],
  findings: [],
};

function setup() {
  let saved: Record<string, unknown> = { ...request };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ found: 1 }]),
    complianceCase: {
      findUnique: vi.fn(() => Promise.resolve(saved)),
      update: vi.fn(({ data }: { data: Record<string, unknown> }) => {
        saved = { ...saved, ...data };
        return Promise.resolve(saved);
      }),
    },
    correctiveAction: { groupBy: vi.fn().mockResolvedValue([]) },
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'acc-2' }) },
  };
  const db = {
    complianceCase: { findUnique: vi.fn().mockResolvedValue({ kind: 'audit' }) },
    $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaService;
  const actors = { authorize: vi.fn().mockResolvedValue(committee) };
  const accounts = { pushNotice: vi.fn() };
  const notifier = { complianceRequest: vi.fn().mockResolvedValue(undefined) };
  const service = new ComplianceService(
    db,
    actors as unknown as ActorService,
    {} as AccessService,
    { log: vi.fn() } as unknown as AuditService,
    {} as FilesService,
    accounts as unknown as AccountsService,
    notifier as unknown as Notifier,
  );
  return { service, tx, accounts, notifier };
}

describe('ComplianceService · the requester is told', () => {
  it('when the request is declined, with the reason', async () => {
    const { service, tx, accounts, notifier } = setup();
    await service.reject('AUD-2026-014', 'Already covered by the annual audit.');
    expect(tx.account.findFirst).toHaveBeenCalledWith({ where: { id: 'acc-2', status: 'Active' }, select: { id: true } });
    expect(accounts.pushNotice).toHaveBeenCalledWith(tx, 'acc-2', {
      kind: 'compliance',
      title: 'Request AUD-2026-014 declined',
      detail: '"Audit of the 2026 cash book" was declined. Reason: Already covered by the annual audit.',
    });
    expect(notifier.complianceRequest).toHaveBeenCalledWith('coop-1', 'Jeanne Uwase', expect.objectContaining({ change: 'declined', reason: 'Already covered by the annual audit.' }));
  });

  it('when the request is accepted (it leaves the first step)', async () => {
    const { service, accounts, notifier } = setup();
    const result = await service.advance('AUD-2026-014');
    expect(result.case.stage).toBe(1);
    expect(accounts.pushNotice).toHaveBeenCalledWith(expect.anything(), 'acc-2', expect.objectContaining({ title: 'Request AUD-2026-014 accepted' }));
    expect(notifier.complianceRequest).toHaveBeenCalledWith('coop-1', 'Jeanne Uwase', expect.objectContaining({ change: 'accepted' }));
  });

  it('when the work is planned, with the date and team', async () => {
    const { service, accounts, notifier } = setup();
    await service.plan('AUD-2026-014', {
      category: '',
      scope: '',
      period: '',
      lead: 'Alice Mukamana',
      team: 'Jean Bosco, Claudine',
      schedule: '15–17 Dec 2026',
      location: 'Cooperative office',
      conflictCheck: 'No conflict declared.',
    });
    const detail = '"Audit of the 2026 cash book": Lead Alice Mukamana, team Jean Bosco, Claudine; 15–17 Dec 2026 at Cooperative office.';
    expect(accounts.pushNotice).toHaveBeenCalledWith(expect.anything(), 'acc-2', { kind: 'compliance', title: 'Request AUD-2026-014 planned', detail });
    expect(notifier.complianceRequest).toHaveBeenCalledWith('coop-1', 'Jeanne Uwase', expect.objectContaining({ change: 'planned' }));
  });
});
