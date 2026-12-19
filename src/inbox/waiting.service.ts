import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { scopeWhere } from '../common/actor.js';
import { num } from '../common/money.js';
import { PrismaService } from '../database/prisma.service.js';
import type { ApprovalItemDto } from './dto/inbox.dto.js';
import { SOURCES } from './sources/index.js';
import { labelOf, singleOf, type InboxModule, type Person, type Source, type WaitingContext, type WaitingRow } from './waiting.js';

/** The most records of one kind a list shows; the count still says how many there are. */
const MOST = 100;
/** Up to this many records of a kind are announced one by one; more become one line. */
const ONE_BY_ONE = 3;

export type Attention = { key: string; label: string; detail: string; href: string; count: number };
/** A line of the bell, and the records it stands for. */
export type WaitingLine = { id: string; title: string; detail: string; href: string; at: Date; count: number; refs: string[]; label: string };

const names = (rows: WaitingRow[], total: number) => {
  const shown = rows.slice(0, 3).map((row) => row.title);
  return total > shown.length ? `${shown.join(', ')} and ${total - shown.length} more` : shown.join(', ');
};
const latest = (rows: WaitingRow[]) => new Date(Math.max(...rows.map((row) => row.at.getTime())));
const earliest = (rows: WaitingRow[]) => new Date(Math.min(...rows.map((row) => row.at.getTime())));

/**
 * What waits for a person, read from the records themselves: the approvals
 * inbox, the bell, the counts of the dashboard and the weekly summary all
 * come from the same list of sources.
 */
@Injectable()
export class WaitingService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
    private readonly notices: NoticesService,
  ) {}

  /** How many records of each kind wait for the person. */
  async counts(person: Person): Promise<Attention[]> {
    const counted = await Promise.all(
      this.sourcesOf(person).map(async ({ item, ctx }) => ({ key: item.key, label: labelOf(item), detail: item.detail, href: item.href, count: await item.count(ctx) })),
    );
    return counted.filter((item) => item.count > 0);
  }

  /** Every record the person may decide on, what waited longest first. */
  async approvals(person: Person, module?: InboxModule): Promise<ApprovalItemDto[]> {
    const lists = await Promise.all(
      this.sourcesOf(person)
        .filter(({ item }) => item.decide && (!module || item.module === module))
        .map(async ({ item, ctx }) => {
          const { rows, total } = await this.read(item, ctx);
          if (!rows.length) return [];
          if (item.together && total > 1) return [this.approval(item, ctx, this.asOne(item, ctx, rows, total))];
          return rows.map((row) => this.approval(item, ctx, row));
        }),
    );
    return lists.flat().sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  }

  /**
   * The same work as lines for the bell, tasks included. Deputies are not
   * disturbed with it: they find it in their approvals when they stand in.
   */
  async lines(person: Person): Promise<WaitingLine[]> {
    const lists = await Promise.all(
      this.sourcesOf(person)
        .filter(({ ctx }) => ctx.level !== 'deputy')
        .map(async ({ item, ctx }): Promise<WaitingLine[]> => {
          const { rows, total } = await this.read(item, ctx);
          if (!rows.length) return [];
          const label = labelOf(item);
          const refs = rows.flatMap((row) => (row.of ? [row.ref, row.of] : [row.ref]));
          if (total > ONE_BY_ONE || (item.together && total > 1)) {
            return [{ id: `${item.key}:all`, title: label, detail: names(rows, total), href: item.href, at: latest(rows), count: total, refs, label }];
          }
          return rows.map((row) => ({
            id: `${item.key}:${row.ref}`,
            title: `${singleOf(item)}: ${row.title}`,
            detail: row.from ? `From ${row.from}. ${item.detail}.` : `${item.detail}.`,
            href: row.href ?? item.href,
            at: row.at,
            count: 1,
            refs,
            label,
          }));
        }),
    );
    return lists.flat().sort((a, b) => b.at.getTime() - a.at.getTime());
  }

  private sourcesOf(person: Person): { item: Source; ctx: WaitingContext }[] {
    const scope = scopeWhere(person.scope);
    return SOURCES.flatMap((item) => {
      const level = this.access.accessFor(person.role, item.permission);
      if (!level || (item.ownOffice && level === 'deputy')) return [];
      return [{ item, ctx: { db: this.db, notices: this.notices, person, scope, level } }];
    });
  }

  private async read(item: Source, ctx: WaitingContext) {
    const rows = await item.rows(ctx, MOST);
    return { rows, total: rows.length < MOST ? rows.length : await item.count(ctx) };
  }

  /** One line for a whole list, e.g. the new members a file brought in. */
  private asOne(item: Source, ctx: WaitingContext, rows: WaitingRow[], total: number): WaitingRow {
    const from = [...new Set(rows.map((row) => row.from))];
    return {
      ref: ctx.person.cooperativeId || 'all',
      title: `${total} ${item.many.toLowerCase()}: ${names(rows, total)}`,
      from: from.length === 1 ? from[0]! : '',
      at: earliest(rows),
      href: item.href,
    };
  }

  private approval(item: Source, ctx: WaitingContext, row: WaitingRow): ApprovalItemDto {
    const { path, decisions, method = 'POST', field = 'decision' } = item.decide!;
    return {
      id: `${item.key}:${row.ref}`,
      module: item.module,
      kind: item.one,
      todo: item.todo,
      title: row.title,
      from: row.from,
      amount: row.amount === undefined || row.amount === null ? null : num(row.amount),
      submittedAt: row.at.toISOString(),
      dueAt: row.due?.toISOString() ?? null,
      privilege: item.permission,
      asDeputy: ctx.level === 'deputy',
      decision: { method, path: path(row), field: field || null, decisions },
      href: row.href ?? item.href,
    };
  }
}
