import type { AccessService } from '../access/access.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Notifier } from '../notifications/notifier.service.js';
import type { WaitingService } from './waiting.service.js';
import { summaryDue, weekLines, WeeklySummaryService } from './weekly-summary.service.js';

/** Monday 21 December 2026, 07:00 in Kigali. */
const MONDAY = new Date('2026-12-21T05:00:00Z');
const approval = { kind: 'Harvest', todo: 'to validate', title: 'Maize, 1,200 kg', submittedAt: '2026-12-10T08:00:00.000Z' };

function setup(chairs = [{ id: 'acc-1', name: 'Alice Mukamana', email: 'alice@coop.rw', cooperativeId: 'coop-1' }]) {
  const counters = new Map<string, number>();
  const asked: { where: Record<string, unknown> }[] = [];
  const db = {
    notificationRead: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    account: { findMany: () => Promise.resolve(chairs) },
    transaction: {
      aggregate: (query: { where: Record<string, unknown> }) => {
        asked.push(query);
        return Promise.resolve({ _sum: { amount: query.where['type'] === 'Income' ? 450_000 : 120_000 } });
      },
    },
    member: { count: () => Promise.resolve(2) },
    correctiveAction: { count: () => Promise.resolve(1) },
    $queryRaw: (_: TemplateStringsArray, key: string) => {
      counters.set(key, (counters.get(key) ?? 0) + 1);
      return Promise.resolve([{ value: counters.get(key) }]);
    },
  } as unknown as PrismaService;
  const direct = vi.fn();
  const service = new WeeklySummaryService(
    db,
    { ensureFresh: () => Promise.resolve(), role: () => ({ group: 'Board of Directors' }) } as unknown as AccessService,
    { approvals: () => Promise.resolve([approval]) } as unknown as WaitingService,
    { direct, undeliverable: (email: string) => (email.endsWith('.test') ? 'demonstration' : null) } as unknown as Notifier,
  );
  return { service, direct, asked };
}

describe('the weekly summary of the Board Chair', () => {
  it('is due on Monday from 07:00 in Kigali', () => {
    expect(summaryDue(new Date('2026-12-21T04:59:00Z'))).toBeNull();
    expect(summaryDue(MONDAY)).toBe('2026-12-21');
    expect(summaryDue(new Date('2026-12-22T05:00:00Z'))).toBeNull();
    // 01:00 on Tuesday in Kigali is still Monday in UTC.
    expect(summaryDue(new Date('2026-12-21T23:00:00Z'))).toBeNull();
  });

  it('leaves once a week, however often the job runs', async () => {
    const { service, direct, asked } = setup();
    expect(await service.sendDue(MONDAY)).toBe(1);
    expect(await service.sendDue(new Date('2026-12-21T09:00:00Z'))).toBe(0);
    expect(await service.sendDue(new Date('2026-12-28T05:00:00Z'))).toBe(1);
    expect(direct).toHaveBeenCalledTimes(2);
    // The seven days before, Monday to Sunday.
    expect(asked[0]!.where).toMatchObject({ cooperativeId: 'coop-1', status: 'Validated', date: { gte: new Date('2026-12-14T00:00:00Z'), lt: new Date('2026-12-21T00:00:00Z') } });
    expect(direct.mock.calls[0]![1]).toMatchObject({ subject: 'Your cooperative this week: 1 item to approve' });
  });

  it('never goes to a demonstration address', async () => {
    const { service, direct } = setup([{ id: 'acc-1', name: 'Alice', email: 'alice@demo.test', cooperativeId: 'coop-1' }]);
    expect(await service.sendDue(MONDAY)).toBe(0);
    expect(direct).not.toHaveBeenCalled();
  });

  it('says what waits, with the oldest, the money, new members and late actions', () => {
    const week = { from: '2026-12-14', to: '2026-12-20', waiting: [approval], income: 450_000, expenses: 120_000, newMembers: 2, overdueActions: 1 };
    const [, waiting, money, members, actions] = weekLines(week);
    expect(waiting).toBe('Waiting for your approval: 1. The oldest, since 10 December 2026: Harvest to validate, Maize, 1,200 kg.');
    expect(money).toContain('450,000');
    expect(members).toBe('New members: 2.');
    expect(actions).toBe('1 corrective action is overdue.');
    expect(weekLines({ ...week, waiting: [], overdueActions: 0 }).slice(1)).toEqual(expect.arrayContaining(['Nothing waits for your approval.', 'No corrective action is overdue.']));
  });
});
