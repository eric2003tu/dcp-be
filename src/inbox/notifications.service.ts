import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { scopeWhere, type Actor } from '../common/actor.js';
import { addDays, today, toDay } from '../common/dates.js';
import { PrismaService } from '../database/prisma.service.js';
import { announcedTo } from '../governance/announcements.service.js';
import type { NotificationDto, UpdatesDto } from './dto/inbox.dto.js';
import { WaitingService, type WaitingLine } from './waiting.service.js';

/** Announcements stay in the bell for a week. */
const ANNOUNCED_DAYS = 7;
/** Messages to the person, for a month. */
const NOTICE_DAYS = 30;
/** Account notices that ask for something. */
const ASKS = new Set(['reset-request']);
/** Where a notice without a page of its own opens. */
const PAGE: Record<string, string> = { 'reset-request': '/admin/users', membership: '/membership/me', compliance: '/compliance' };

type Reads = { all: Date | null; each: Map<string, Date> };

/**
 * The bell: what waits for the person, then the news about them. What they
 * read is kept with the account, so every device shows the same. A line is
 * new again when its record comes back after it was read.
 */
@Injectable()
export class InboxNotificationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly accounts: AccountsService,
    private readonly waiting: WaitingService,
  ) {}

  async list(onlyUnread = false): Promise<NotificationDto[]> {
    const actor = await this.actors.current();
    const { items } = await this.read(actor);
    return onlyUnread ? items.filter((item) => !item.read) : items;
  }

  /** What waits for the person, and the news since their last visit (or `since`). */
  async updates(since?: string): Promise<UpdatesDto> {
    const actor = await this.actors.current();
    const { items, reads } = await this.read(actor);
    const seen = [reads.all, ...reads.each.values()].filter((at) => at !== null).map((at) => at.toISOString());
    const lastSeenAt = seen.sort().at(-1) ?? null;
    const from = since ? new Date(since).toISOString() : lastSeenAt;
    return { items: items.filter((item) => item.kind === 'action' || !from || item.at > from), lastSeenAt };
  }

  async markRead(ids: string[]) {
    const { id: accountId } = this.actors.user();
    const at = new Date();
    await this.db.$transaction(
      [...new Set(ids)].map((key) => this.db.notificationRead.upsert({ where: { accountId_key: { accountId, key } }, create: { accountId, key, at }, update: { at } })),
    );
    return { message: ids.length === 1 ? 'Marked as read.' : `${ids.length} marked as read.` };
  }

  /** One date for everything: what was read one by one before it is covered by it. */
  async markAllRead() {
    const { id } = this.actors.user();
    await this.db.$transaction([
      this.db.account.update({ where: { id }, data: { notificationsReadAt: new Date() } }),
      this.db.notificationRead.deleteMany({ where: { accountId: id } }),
    ]);
    return { message: 'Everything is marked as read.' };
  }

  private async read(actor: Actor) {
    const [lines, notices, announcements, reads] = await Promise.all([this.waiting.lines(actor), this.notices(actor.id, actor), this.announcements(actor), this.reads(actor.id)]);
    const isRead = (key: string, at: Date) => [reads.all, reads.each.get(key)].some((seen) => seen && seen >= at);
    const news = [...this.notRepeated(notices, lines), ...announcements].sort((a, b) => b.at.getTime() - a.at.getTime());
    const items: NotificationDto[] = [
      ...lines.map(({ id, title, detail, href, at, count }) => ({ id, kind: 'action' as const, title, detail, href, count, at: at.toISOString(), read: isRead(id, at) })),
      ...news.map(({ id, title, detail, href, at, asks }) => ({ id, title, detail, href, kind: asks ? ('action' as const) : ('news' as const), count: 1, at: at.toISOString(), read: isRead(id, at) })),
    ];
    // What waits for the person first, whichever list it came from.
    return { items: items.sort((a, b) => a.kind.localeCompare(b.kind)), reads };
  }

  private async notices(accountId: string, actor: Actor) {
    const rows = await this.accounts.notices(accountId);
    const since = addDays(today(), -NOTICE_DAYS);
    return rows.filter((row) => row.at >= since).map((row) => ({
      id: `notice:${row.id}`,
      title: row.title,
      detail: row.detail,
      href: row.href || PAGE[row.kind] || (actor.cooperativeId && row.kind === 'update' ? '/dashboard' : '/profile'),
      at: new Date(row.at),
      about: row.about ?? '',
      asks: ASKS.has(row.kind),
    }));
  }

  /** A notice that announced work still waiting is left out: the work itself is in the list. */
  private notRepeated(notices: Awaited<ReturnType<InboxNotificationsService['notices']>>, lines: WaitingLine[]) {
    const refs = new Set(lines.flatMap((line) => line.refs));
    const labels = new Set(lines.map((line) => line.label));
    return notices.filter((notice) => !refs.has(notice.about) && !labels.has(notice.title));
  }

  private async announcements(actor: Actor) {
    if (!(await this.actors.can('governance.announcement.view'))) return [];
    const now = today();
    const rows = await this.db.announcement.findMany({
      where: {
        ...scopeWhere(actor.scope),
        status: { in: ['Published', 'Scheduled'] },
        publishOn: { gte: toDay(addDays(now, -ANNOUNCED_DAYS)), lte: toDay(now) },
        expiresOn: { gte: toDay(now) },
        createdBy: { not: actor.name },
      },
      orderBy: { publishOn: 'desc' },
      take: 20,
    });
    return rows
      .filter((row) => announcedTo(row.audience, actor.group))
      .map((row) => ({
        id: `announcement:${row.id}`,
        title: row.title,
        detail: row.body.length > 160 ? `${row.body.slice(0, 157)}…` : row.body,
        href: '/governance/announcements',
        // Published during its day: the moment it was saved, when that is known.
        at: row.updatedAt > row.publishOn ? row.updatedAt : row.publishOn,
        asks: false,
      }));
  }

  private async reads(id: string): Promise<Reads> {
    const row = await this.db.account.findUniqueOrThrow({ where: { id }, select: { notificationsReadAt: true, reads: { select: { key: true, at: true } } } });
    return { all: row.notificationsReadAt, each: new Map(row.reads.map((entry) => [entry.key, entry.at])) };
  }
}
