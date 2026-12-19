import type { ActorService } from '../access/actor.service.js';
import type { AccountsService } from '../accounts/accounts.service.js';
import type { PrismaService } from '../database/prisma.service.js';
import { memoryTable } from '../../test/memory-table.js';
import { InboxNotificationsService } from './notifications.service.js';
import type { WaitingLine, WaitingService } from './waiting.service.js';

const actor = { id: 'acc-1', name: 'Alice Mukamana', group: 'Board of Directors', cooperativeId: 'coop-1', scope: ['coop-1'], level: 'yes' };
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const line = (ref: string, at: Date): WaitingLine => ({ id: `minutes:${ref}`, title: `Minutes to validate: ${ref}`, detail: 'From Paul.', href: '/governance/minutes', at, count: 1, refs: [ref], label: 'Minutes to validate' });
const notice = (id: string, at: Date, more: object = {}) => ({ id, at: at.toISOString(), kind: 'update', title: 'Results published', detail: 'See who was elected.', href: '/governance/elections', ...more });

function setup({ lines = [] as WaitingLine[], notices = [] as object[], announcements = [] as object[] } = {}) {
  const account: Record<string, unknown> = { id: actor.id, notificationsReadAt: null };
  const reads = memoryTable();
  const db = {
    account: {
      findUniqueOrThrow: () => Promise.resolve({ ...account, reads: reads.rows }),
      update: ({ data }: { data: object }) => Promise.resolve(Object.assign(account, data)),
    },
    notificationRead: {
      upsert: ({ where, create, update }: { where: { accountId_key: { key: string } }; create: object; update: object }) => {
        const row = reads.rows.find((entry) => entry['key'] === where.accountId_key.key);
        if (row) Object.assign(row, update);
        else reads.rows.push({ ...create });
        return Promise.resolve();
      },
      deleteMany: reads.deleteMany,
    },
    announcement: { findMany: () => Promise.resolve(announcements) },
    $transaction: (steps: Promise<unknown>[]) => Promise.all(steps),
  } as unknown as PrismaService;
  const actors = { current: () => Promise.resolve(actor), user: () => ({ id: actor.id }), can: () => Promise.resolve(true) } as unknown as ActorService;
  const accounts = { notices: () => Promise.resolve(notices) } as unknown as AccountsService;
  const waiting = { lines: () => Promise.resolve(lines) } as unknown as WaitingService;
  return { lines, service: new InboxNotificationsService(db, actors, accounts, waiting) };
}

describe('the bell', () => {
  it('lists what waits for the person before the news', async () => {
    const { service } = setup({ lines: [line('MIN-1', hoursAgo(9))], notices: [notice('n1', hoursAgo(1)), notice('n2', hoursAgo(2), { kind: 'reset-request', title: 'Paul forgot their password', href: '' })] });
    expect((await service.list()).map(({ id, kind, read }) => ({ id, kind, read }))).toEqual([
      { id: 'minutes:MIN-1', kind: 'action', read: false },
      { id: 'notice:n2', kind: 'action', read: false },
      { id: 'notice:n1', kind: 'news', read: false },
    ]);
  });

  it('keeps what was read, until the record comes back', async () => {
    const { lines, service } = setup({ lines: [line('MIN-1', hoursAgo(9)), line('MIN-2', hoursAgo(8))] });
    await service.markRead(['minutes:MIN-1']);
    expect((await service.list(true)).map((item) => item.id)).toEqual(['minutes:MIN-2']);
    lines[0] = line('MIN-1', new Date(Date.now() + 1000));
    expect((await service.list(true)).map((item) => item.id)).toEqual(['minutes:MIN-1', 'minutes:MIN-2']);
  });

  it('marks everything as read at once', async () => {
    const { service } = setup({ lines: [line('MIN-1', hoursAgo(9))], notices: [notice('n1', hoursAgo(1))] });
    await service.markAllRead();
    expect(await service.list(true)).toEqual([]);
    expect(await service.list()).toHaveLength(2);
  });

  it('does not repeat as news the work it lists', async () => {
    const { service } = setup({
      lines: [line('MIN-1', hoursAgo(9))],
      notices: [notice('n1', hoursAgo(9), { about: 'MIN-1', title: 'Minutes wait for you' }), notice('n2', hoursAgo(9), { title: 'Minutes to validate' }), notice('old', hoursAgo(24 * 40))],
    });
    expect((await service.list()).map((item) => item.id)).toEqual(['minutes:MIN-1']);
  });

  it('shows the announcements for the group of the person', async () => {
    const row = { title: 'Water supply', body: 'Closed on Friday.', publishOn: hoursAgo(20), updatedAt: hoursAgo(30) };
    const { service } = setup({ announcements: [{ ...row, id: 'ANN-1', audience: 'Members' }, { ...row, id: 'ANN-2', audience: 'Cooperative staff' }] });
    expect((await service.list()).map((item) => item.id)).toEqual(['announcement:ANN-1']);
  });

  it('gives the work, and the news since the last visit', async () => {
    const { service } = setup({ lines: [line('MIN-1', hoursAgo(9))], notices: [notice('new', hoursAgo(1)), notice('old', hoursAgo(5))] });
    expect((await service.updates()).lastSeenAt).toBeNull();
    expect((await service.updates(hoursAgo(3).toISOString())).items.map((item) => item.id)).toEqual(['minutes:MIN-1', 'notice:new']);
    await service.markRead(['notice:new']);
    const after = await service.updates();
    expect(after.lastSeenAt).not.toBeNull();
    expect(after.items.map((item) => item.id)).toEqual(['minutes:MIN-1']);
  });
});
