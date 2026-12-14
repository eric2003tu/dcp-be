import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import type { Actor } from '../common/actor.js';
import { iso } from '../common/dates.js';
import type { AuditEventView } from '../common/schemas.js';

export type AuditInput = {
  actor: string;
  actorId?: string | null;
  role?: string | null;
  action: string;
  module: string;
  result?: 'Completed' | 'Failed';
  recordId?: string | null;
  cooperativeId?: string | null;
  detail?: string | null;
};

type AuditRow = {
  at: Date;
  actor: string;
  role: string | null;
  action: string;
  module: string;
  result: string;
  recordId: string | null;
  cooperativeId: string | null;
  detail: string | null;
};

export const toAuditView = (row: AuditRow): AuditEventView => ({
  at: iso(row.at),
  actor: row.actor,
  ...(row.role ? { role: row.role } : {}),
  action: row.action,
  module: row.module,
  result: row.result === 'Failed' ? 'Failed' : 'Completed',
  ...(row.recordId ? { recordId: row.recordId } : {}),
  ...(row.cooperativeId ? { cooperativeId: row.cooperativeId } : {}),
  ...(row.detail ? { detail: row.detail } : {}),
});

/**
 * The system log ("System logs generation: auto-generation"). Every change is
 * written here with who did it, in which role, on which record and
 * cooperative, and the field-level detail. Pass the transaction so the entry
 * is saved with the change, or not at all.
 */
@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}

  async record(event: AuditInput, db: Db = this.db) {
    await db.auditEvent.create({
      data: {
        actor: event.actor,
        actorId: event.actorId ?? null,
        role: event.role ?? null,
        action: event.action,
        module: event.module,
        result: event.result ?? 'Completed',
        recordId: event.recordId ?? null,
        cooperativeId: event.cooperativeId ?? null,
        detail: event.detail || null,
      },
    });
  }

  /** An entry for an action performed by `actor`. */
  async log(
    actor: Actor,
    event: Omit<AuditInput, 'actor' | 'actorId' | 'role'>,
    db: Db = this.db,
  ) {
    await this.record(
      {
        actor: actor.name,
        actorId: actor.id,
        role: actor.roleShortName,
        cooperativeId: actor.cooperativeId || null,
        ...event,
      },
      db,
    );
  }

  /** Audited actions on the given records, newest first, keyed by record id. */
  async historyFor(
    ids: string[],
    scope: 'all' | string[],
    /** Leaves out events the reader may not see (e.g. who voted in an election). */
    visible: (row: { action: string; module: string; recordId: string | null; actorId: string | null }) => boolean = () => true,
  ): Promise<Record<string, AuditEventView[]>> {
    if (!ids.length) return {};
    const rows = await this.db.auditEvent.findMany({
      where: {
        recordId: { in: ids },
        ...(scope === 'all'
          ? {}
          : { OR: [{ cooperativeId: { in: scope } }, { cooperativeId: null }] }),
      },
      orderBy: { at: 'desc' },
      take: 2000,
    });
    const history: Record<string, AuditEventView[]> = {};
    for (const row of rows) if (visible(row)) (history[row.recordId!] ??= []).push(toAuditView(row));
    return history;
  }
}
