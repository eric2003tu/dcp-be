import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { iso, toDay } from '../common/dates.js';
import type { LogEntryDto, LogKind, LogQueryDto } from './dto/system-logs.dto.js';

/** What kind of action an event is, from its first word ("Added…", "Deleted…"). */
export function kindOf(action: string): LogKind {
  const verb = action.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (verb.startsWith('sign') || /sign-?in/i.test(action)) return 'Sign-in';
  if (/^(deleted|removed|revoked)$/.test(verb)) return 'Deleted';
  if (
    /^(added|gave|registered|created|issued|recorded|submitted|opened|requested|uploaded|planned|scheduled|bought|paid)$/.test(
      verb,
    )
  )
    return 'Created';
  if (/^(retrieved|viewed|downloaded|exported|printed)$/.test(verb)) return 'Viewed';
  if (
    /^(edited|changed|assigned|updated|reset|activated|deactivated|validated|approved|returned|rejected|set|froze|unfroze|closed|reversed|moved|renamed|published|reviewed|decided|confirmed|verified|archived|postponed|resumed|cancelled|completed|reopened|withdrew|declined|signed|accepted|replaced|sent|cast|marked|calculated|depreciated)$/.test(
      verb,
    )
  )
    return 'Changed';
  return 'Other';
}

type Filters = Omit<LogQueryDto, 'page' | 'pageSize'>;

@Injectable()
export class SystemLogsService {
  constructor(private readonly db: PrismaService) {}

  async page(query: LogQueryDto) {
    const where = this.where(query);
    const [rows, total, modules] = await Promise.all([
      this.db.auditEvent.findMany({
        where,
        orderBy: { at: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.db.auditEvent.count({ where }),
      this.db.auditEvent.findMany({ distinct: ['module'], select: { module: true } }),
    ]);
    return {
      items: await this.entries(rows),
      total,
      page: query.page,
      pageSize: query.pageSize,
      modules: modules.map((row) => row.module).sort(),
    };
  }

  /** Up to 10 000 entries for a download, newest first. */
  async all(query: Filters & { kind?: LogKind }): Promise<LogEntryDto[]> {
    const rows = await this.db.auditEvent.findMany({
      where: this.where(query),
      orderBy: { at: 'desc' },
      take: 10_000,
    });
    const items = await this.entries(rows);
    return query.kind ? items.filter((item) => item.kind === query.kind) : items;
  }

  private where(query: Filters) {
    const contains = (value: string) => ({ contains: value, mode: 'insensitive' as const });
    return {
      ...(query.from || query.to
        ? {
            at: {
              ...(query.from ? { gte: toDay(query.from) } : {}),
              ...(query.to ? { lt: new Date(toDay(query.to).getTime() + 86_400_000) } : {}),
            },
          }
        : {}),
      ...(query.module ? { module: query.module } : {}),
      ...(query.result ? { result: query.result } : {}),
      ...(query.q
        ? {
            OR: [
              { actor: contains(query.q) },
              { action: contains(query.q) },
              { detail: contains(query.q) },
              { recordId: contains(query.q) },
            ],
          }
        : {}),
    };
  }

  private async entries(
    rows: {
      id: bigint;
      at: Date;
      actor: string;
      role: string | null;
      action: string;
      detail: string | null;
      module: string;
      result: string;
      recordId: string | null;
      cooperativeId: string | null;
    }[],
  ): Promise<LogEntryDto[]> {
    const names = new Map(
      (await this.db.cooperative.findMany({ select: { id: true, name: true } })).map((c) => [c.id, c.name]),
    );
    return rows.map((row) => ({
      id: String(row.id),
      at: iso(row.at),
      user: row.actor,
      role: row.role ?? '',
      action: row.action,
      detail: row.detail ?? '',
      module: row.module,
      result: row.result === 'Failed' ? 'Failed' : 'Completed',
      kind: kindOf(row.action),
      recordId: row.recordId ?? '',
      cooperative: row.cooperativeId ? (names.get(row.cooperativeId) ?? row.cooperativeId) : '',
    }));
  }
}
