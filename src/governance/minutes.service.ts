import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { AccessService } from '../access/access.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, toDay } from '../common/dates.js';
import type { Minutes, MinutesActionItem, Prisma } from '../generated/prisma/client.js';
import type { MinutesDecisionDto, MinutesDto, SaveMinutesDto } from './dto/minutes.dto.js';

const MODULE = 'Governance';
const WITH_ITEMS = { actionItems: { orderBy: { position: 'asc' as const } } };
type MinutesRow = Minutes & { actionItems: MinutesActionItem[] };

/**
 * Board-only minutes are seen by the Board, the Supervisory Committee (which
 * reviews them) and oversight roles; never by ordinary members or staff.
 */
export const minutesVisibleTo = (audience: string, group: string) =>
  audience !== 'Board of Directors' ||
  ['Board of Directors', 'Supervisory Committee', 'Oversight', 'Administration'].includes(group);

@Injectable()
export class MinutesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly access: AccessService,
    private readonly notifier: Notifier,
  ) {}

  toDto(row: MinutesRow): MinutesDto {
    return {
      ...meta(row),
      meetingId: row.meetingId,
      meetingTitle: row.meetingTitle,
      summary: row.summary,
      resolutions: row.resolutions,
      actionItems: row.actionItems.map((item) => ({
        id: item.id,
        task: item.task,
        owner: item.owner,
        due: day(item.due),
        done: item.done,
        doneBy: item.doneBy,
        doneAt: iso(item.doneAt),
      })),
      attachments: row.attachments,
      files: FilesService.refs(row.files),
      audience: row.audience as MinutesDto['audience'],
      status: row.status as MinutesDto['status'],
      takenBy: row.takenBy,
      reviewedBy: row.reviewedBy,
      validatedBy: row.validatedBy,
      validatedAt: iso(row.validatedAt),
      returnReason: row.returnReason,
    };
  }

  /** Members and oversight see validated minutes only (matrix: "View validated minutes"). */
  async list(): Promise<MinutesDto[]> {
    const actor = await this.actors.authorize(
      'governance.minutes.view',
      'governance.minutes.take',
      'governance.minutes.review',
      'governance.minutes.validate',
    );
    const seesWork =
      (await this.actors.can('governance.minutes.take')) ||
      (await this.actors.can('governance.minutes.review')) ||
      (await this.actors.can('governance.minutes.validate'));
    const rows = await this.db.minutes.findMany({
      where: { ...scopeWhere(actor.scope), ...(seesWork ? {} : { status: 'Validated' }) },
      include: WITH_ITEMS,
      orderBy: { updatedAt: 'desc' },
    });
    return rows.filter((row) => minutesVisibleTo(row.audience, actor.group)).map((row) => this.toDto(row));
  }

  async create(input: SaveMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.take');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can record its minutes.');
    return this.db.$transaction(async (tx) => {
      const meeting = await this.meeting(tx, actor, input.meetingId);
      if (await tx.minutes.findUnique({ where: { meetingId: meeting.id }, select: { id: true } })) {
        throw RuleException.conflict('Minutes for this meeting already exist. Open them to update.');
      }
      const files = await this.files.attach(tx, actor, input.files);
      const row = await tx.minutes.create({
        data: {
          ...created(actor, `MIN-${meeting.id}`, meeting.cooperativeId),
          meetingId: meeting.id,
          meetingTitle: meeting.title,
          summary: input.summary,
          resolutions: input.resolutions,
          files: files as Prisma.InputJsonValue,
          audience: input.audience || (meeting.type === 'Board meeting' ? 'Board of Directors' : 'All members'),
          status: input.submit ? 'Pending validation' : 'Draft',
          takenBy: actor.name,
          actionItems: {
            create: input.actionItems.map((item, position) => ({ ...item, due: toDay(item.due), position })),
          },
        },
        include: WITH_ITEMS,
      });
      await this.log(tx, actor, row, `Recorded minutes ${row.id} (${row.meetingTitle})`);
      return { message: input.submit ? 'Minutes submitted for validation.' : 'Minutes saved as a draft.', minutes: this.toDto(row) };
    });
  }

  async update(id: string, input: SaveMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.update', 'governance.minutes.take');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Validated') {
        throw new RuleException('Validated minutes are final. Record a correction in new minutes.');
      }
      const meeting = await this.meeting(tx, actor, input.meetingId);
      if (meeting.id !== item.meetingId && (await tx.minutes.findUnique({ where: { meetingId: meeting.id }, select: { id: true } }))) {
        throw RuleException.conflict('That meeting already has minutes.');
      }
      const files = await this.files.attach(tx, actor, input.files, FilesService.refs(item.files));
      // Items that stay (same task and owner) keep their progress.
      const kept = new Set<string>();
      for (const [position, entry] of input.actionItems.entries()) {
        const previous = item.actionItems.find(
          (existing) => existing.task === entry.task && existing.owner === entry.owner && !kept.has(existing.id),
        );
        if (previous) {
          kept.add(previous.id);
          await tx.minutesActionItem.update({ where: { id: previous.id }, data: { due: toDay(entry.due), position } });
        } else {
          const createdItem = await tx.minutesActionItem.create({
            data: { minutesId: id, ...entry, due: toDay(entry.due), position },
          });
          kept.add(createdItem.id);
        }
      }
      await tx.minutesActionItem.deleteMany({ where: { minutesId: id, id: { notIn: [...kept] } } });
      const row = await tx.minutes.update({
        where: { id },
        data: {
          meetingId: meeting.id,
          meetingTitle: meeting.title,
          summary: input.summary,
          resolutions: input.resolutions,
          files: files as Prisma.InputJsonValue,
          audience: input.audience || (meeting.type === 'Board meeting' ? 'Board of Directors' : 'All members'),
          status: input.submit ? 'Pending validation' : item.status,
          returnReason: input.submit ? '' : item.returnReason,
          ...(actor.name !== item.takenBy ? { reviewedBy: actor.name } : {}),
          ...touched(actor),
        },
        include: WITH_ITEMS,
      });
      await this.log(tx, actor, row, `Updated minutes ${row.id} (${row.meetingTitle})`);
      return { message: input.submit ? 'Minutes submitted for validation.' : 'Minutes saved.', minutes: this.toDto(row) };
    });
  }

  async decide(id: string, input: MinutesDecisionDto) {
    const actor = await this.actors.authorize(
      input.decision === 'validate' ? 'governance.minutes.validate' : 'governance.minutes.review',
    );
    if (input.decision === 'return' && input.reason.length < 5) {
      throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    }
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Pending validation') {
        throw new RuleException('Only minutes waiting for validation can be validated or returned.');
      }
      if (input.decision === 'validate' && item.resolutions.length === 0) {
        throw new RuleException('Minutes need at least one resolution.');
      }
      const row = await tx.minutes.update({
        where: { id },
        data:
          input.decision === 'validate'
            ? { status: 'Validated', validatedBy: actor.name, validatedAt: new Date(), ...touched(actor) }
            : { status: 'Returned', returnReason: input.reason, ...touched(actor) },
        include: WITH_ITEMS,
      });
      await this.audit.log(
        actor,
        {
          action: `${input.decision === 'validate' ? 'Validated and published' : 'Returned'} minutes ${row.id}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `${input.decision === 'return' ? `Reason: ${input.reason}` : `Shared with ${row.audience}`}${capacity(actor)}`,
        },
        tx,
      );
      return {
        message: input.decision === 'validate' ? 'Minutes validated and published.' : 'Minutes returned to the secretary.',
        minutes: this.toDto(row),
      };
    });
    if (input.decision === 'validate') this.announcePublished(result.minutes);
    return result;
  }

  /**
   * Emails the meeting's invitees who have an account that the minutes are
   * published (spec FR-10); Board-only minutes go to the Board and the
   * Supervisory Committee only. Sent after saving; never fails the request.
   */
  private announcePublished(minutes: MinutesDto) {
    const boardOnly = minutes.audience === 'Board of Directors';
    const roles = boardOnly
      ? this.access.roleIds().filter((role) => ['Board of Directors', 'Supervisory Committee'].includes(this.access.role(role).group))
      : undefined;
    void this.db.meetingInvitee
      .findMany({ where: { meetingId: minutes.meetingId }, select: { name: true } })
      .then((invitees) =>
        this.notifier.minutesPublished(
          minutes.cooperativeId,
          invitees.map((invitee) => invitee.name),
          { meetingId: minutes.meetingId, meetingTitle: minutes.meetingTitle, resolutions: minutes.resolutions.length, ...(roles ? { roles } : {}) },
        ),
      )
      .catch(() => undefined);
  }

  async setActionItemDone(id: string, itemId: string, done: boolean) {
    const actor = await this.actors.authorize('governance.minutes.update', 'governance.minutes.take');
    return this.db.$transaction(async (tx) => {
      const minutes = await this.find(tx, actor, id);
      const item = minutes.actionItems.find((entry) => entry.id === itemId);
      if (!item) throw RuleException.notFound('Action item not found.');
      await tx.minutesActionItem.update({
        where: { id: itemId },
        data: { done, doneBy: done ? actor.name : '', doneAt: done ? new Date() : null },
      });
      const row = await tx.minutes.update({ where: { id }, data: touched(actor), include: WITH_ITEMS });
      await this.audit.log(
        actor,
        {
          action: `${done ? 'Completed' : 'Reopened'} action item in ${row.id}: ${item.task}`,
          module: MODULE,
          recordId: row.id,
          cooperativeId: row.cooperativeId,
          detail: `Responsible: ${item.owner}`,
        },
        tx,
      );
      return { message: done ? 'Action item marked done.' : 'Action item reopened.', minutes: this.toDto(row) };
    });
  }

  private async meeting(tx: Tx, actor: Actor, meetingId: string) {
    const meeting = await tx.meeting.findUnique({ where: { id: meetingId } });
    if (!meeting || !actsOn(actor, meeting.cooperativeId)) {
      throw new RuleException('Choose a meeting of your cooperative.', { meetingId: 'Not found.' });
    }
    return meeting;
  }

  private async find(tx: Tx, actor: Actor, id: string): Promise<MinutesRow> {
    await lockRow(tx, 'Minutes', id);
    const item = await tx.minutes.findUnique({ where: { id }, include: WITH_ITEMS });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Minutes not found.');
    return item;
  }

  private log(tx: Tx, actor: Actor, row: MinutesRow, action: string) {
    return this.audit.log(
      actor,
      {
        action,
        module: MODULE,
        recordId: row.id,
        cooperativeId: row.cooperativeId,
        detail: `${row.resolutions.length} resolutions, ${row.actionItems.length} action items · ${row.status}${capacity(actor)}`,
      },
      tx,
    );
  }
}
