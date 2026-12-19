import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import type { RoleId } from '../access/roles.js';
import { addDays, day, kigaliToday, toDay } from '../common/dates.js';
import { num, rwf } from '../common/money.js';
import { PrismaService } from '../database/prisma.service.js';
import { nextValue } from '../database/tx.js';
import { Notifier } from '../notifications/notifier.service.js';
import type { ApprovalItemDto } from './dto/inbox.dto.js';
import { WaitingService } from './waiting.service.js';

const CHAIR: RoleId = 'bod-chairperson';
/** The summary leaves on Monday from this hour, Kigali time. */
const HOUR = 7;
/** Read states older than this are forgotten. */
const KEEP_READS_DAYS = 180;

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const longDay = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export type WeekFigures = {
  from: string;
  to: string;
  waiting: Pick<ApprovalItemDto, 'kind' | 'todo' | 'title' | 'submittedAt'>[];
  income: number;
  expenses: number;
  newMembers: number;
  overdueActions: number;
};

/** The sentences of the email. */
export function weekLines(week: WeekFigures): string[] {
  const [oldest] = week.waiting;
  return [
    `Your cooperative from ${longDay(week.from)} to ${longDay(week.to)}:`,
    oldest
      ? `Waiting for your approval: ${week.waiting.length}. The oldest, since ${longDay(oldest.submittedAt.slice(0, 10))}: ${oldest.kind} ${oldest.todo}, ${oldest.title}.`
      : 'Nothing waits for your approval.',
    `Money: ${rwf(week.income)} came in and ${rwf(week.expenses)} went out (validated transactions).`,
    `New members: ${week.newMembers}.`,
    week.overdueActions ? `${plural(week.overdueActions, 'corrective action is', 'corrective actions are')} overdue.` : 'No corrective action is overdue.',
  ];
}

/** The Monday whose summary is due at `now` (Kigali), or null on another day or too early. */
export function summaryDue(now: Date): string | null {
  const today = kigaliToday(now.getTime());
  const hour = (now.getUTCHours() + 2) % 24;
  return toDay(today).getUTCDay() === 1 && hour >= HOUR ? today : null;
}

/**
 * Every Monday, the Board Chair of each cooperative gets the week by email.
 * SMS needs a gateway DCS does not have.
 */
@Injectable()
export class WeeklySummaryService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly waiting: WaitingService,
    private readonly notifier: Notifier,
  ) {}

  /** Sends what is due and not sent yet; returns how many emails left. */
  async sendDue(now = new Date()): Promise<number> {
    const monday = summaryDue(now);
    if (!monday) return 0;
    await this.access.ensureFresh();
    await this.db.notificationRead.deleteMany({ where: { at: { lt: toDay(addDays(monday, -KEEP_READS_DAYS)) } } });
    const chairs = await this.db.account.findMany({
      where: { role: CHAIR, status: 'Active', cooperative: { archivedAt: null } },
      select: { id: true, name: true, email: true, cooperativeId: true },
    });
    let sent = 0;
    for (const { cooperativeId, ...chair } of chairs) {
      if (!cooperativeId || this.notifier.undeliverable(chair.email)) continue;
      // Once for each Chair and week, whichever instance comes first.
      if ((await nextValue(this.db, `weekly-summary:${monday}:${chair.id}`)) !== 1) continue;
      const week = await this.week(chair, cooperativeId, monday);
      this.notifier.direct(chair, {
        subject: `Your cooperative this week: ${plural(week.waiting.length, 'item')} to approve`,
        lines: weekLines(week),
        action: { label: 'Open DCS', path: '/approvals' },
      });
      sent++;
    }
    return sent;
  }

  /** The seven days before `monday`. */
  private async week(chair: { id: string; name: string }, cooperativeId: string, monday: string): Promise<WeekFigures> {
    const from = addDays(monday, -7);
    const period = { gte: toDay(from), lt: toDay(monday) };
    const money = { cooperativeId, status: 'Validated', date: period };
    const [waiting, income, expenses, newMembers, overdueActions] = await Promise.all([
      this.waiting.approvals({ ...chair, role: CHAIR, group: this.access.role(CHAIR).group, cooperativeId, scope: [cooperativeId] }),
      this.db.transaction.aggregate({ where: { ...money, type: 'Income' }, _sum: { amount: true } }),
      this.db.transaction.aggregate({ where: { ...money, type: 'Expense' }, _sum: { amount: true } }),
      this.db.member.count({ where: { cooperativeId, status: 'Active', joined: period } }),
      this.db.correctiveAction.count({ where: { cooperativeId, status: { not: 'Closed' }, due: { lt: toDay(monday) } } }),
    ]);
    return { from, to: day(toDay(addDays(monday, -1))), waiting, income: num(income._sum.amount), expenses: num(expenses._sum.amount), newMembers, overdueActions };
  }
}
