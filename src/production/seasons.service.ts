import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import { day, iso, toDay } from '../common/dates.js';
import { touched } from '../common/meta.js';
import type { Season } from '../generated/prisma/client.js';
import type { SaveSeasonDto } from './dto/catalogue.dto.js';

const MODULE = 'Production';

/**
 * Production seasons (matrix: "Set seasons: A, B, C, continuous and
 * persistent"). Seasons are national: every cooperative plans and records
 * harvests in the open ones.
 */
@Injectable()
export class SeasonsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  toDto(row: Season) {
    return {
      id: row.id,
      name: row.name,
      code: row.code as 'A' | 'B' | 'C',
      type: row.type as 'Persistent' | 'Continuous',
      from: day(row.from),
      to: day(row.to),
      status: row.status as 'Open' | 'Closed',
      updatedBy: row.updatedBy,
      updatedAt: iso(row.updatedAt),
    };
  }

  async list() {
    const rows = await this.db.season.findMany({ orderBy: { from: 'desc' } });
    return rows.map((row) => this.toDto(row));
  }

  /** Names of the open seasons, in which plans and harvests can be recorded. */
  async openNames(db: Db = this.db) {
    return (await db.season.findMany({ where: { status: 'Open' }, select: { name: true } })).map((row) => row.name);
  }

  async save(id: string | null, input: SaveSeasonDto) {
    const actor = await this.actors.authorize('production.season.set');
    const duplicate = await this.db.season.findFirst({
      where: { name: { equals: input.name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) },
      select: { id: true },
    });
    if (duplicate) throw RuleException.conflict('Check the highlighted fields.', { name: 'A season with this name exists.' });
    const data = { ...input, from: toDay(input.from), to: toDay(input.to), updatedBy: actor.name, updatedAt: new Date() };
    return this.db.$transaction(async (tx) => {
      if (id) {
        const before = await tx.season.findUnique({ where: { id } });
        if (!before) throw RuleException.notFound('This season no longer exists.');
        const row = await tx.season.update({ where: { id }, data });
        await this.audit.log(
          actor,
          { action: `Updated season ${row.name}`, module: MODULE, recordId: row.id, detail: `${day(before.from)}–${day(before.to)} → ${input.from}–${input.to}` },
          tx,
        );
        return { message: 'Season updated.', season: this.toDto(row) };
      }
      const row = await tx.season.create({ data: { ...data, status: 'Open' } });
      await this.audit.log(
        actor,
        { action: `Set season ${row.name}`, module: MODULE, recordId: row.id, detail: `${row.code} · ${row.type} · ${input.from}–${input.to}` },
        tx,
      );
      return { message: 'Season added and open.', season: this.toDto(row) };
    });
  }

  async setStatus(id: string, status: 'Open' | 'Closed') {
    const actor = await this.actors.authorize('production.season.set');
    return this.db.$transaction(async (tx) => {
      const before = await tx.season.findUnique({ where: { id } });
      if (!before) throw RuleException.notFound('This season no longer exists.');
      const row = await tx.season.update({ where: { id }, data: { status, updatedBy: actor.name, updatedAt: new Date() } });
      // No plan stays open in a closed season: its harvest can be recorded.
      const { count } =
        status === 'Closed'
          ? await tx.plan.updateMany({
              where: { season: row.name, status: 'Open' },
              data: { status: 'Closed', closedAt: new Date(), closedBy: actor.name, closeReason: 'The season was closed.', ...touched(actor) },
            })
          : { count: 0 };
      const plans = count ? ` and its ${count} open plan${count === 1 ? '' : 's'}` : '';
      await this.audit.log(actor, { action: `${status === 'Open' ? 'Opened' : 'Closed'} season ${row.name}${plans}`, module: MODULE, recordId: row.id }, tx);
      return { message: status === 'Open' ? 'Season open for plans.' : `Season closed${plans}.`, season: this.toDto(row) };
    });
  }
}
