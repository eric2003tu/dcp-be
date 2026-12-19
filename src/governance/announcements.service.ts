import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, today, toDay } from '../common/dates.js';
import type { Announcement, Prisma } from '../generated/prisma/client.js';
import type {
  AnnouncementDto,
  AnnouncementStatusDto,
  Audience,
  SaveAnnouncementDto,
} from './dto/announcement.dto.js';

const MODULE = 'Governance';

/** Role groups that are part of each audience. */
const AUDIENCE_GROUPS: Record<Audience, string[]> = {
  All: ['Members', 'Board of Directors', 'Supervisory Committee', 'Cooperative staff'],
  Members: ['Members', 'Board of Directors', 'Supervisory Committee'],
  'Board of Directors': ['Board of Directors'],
  'Supervisory Committee': ['Supervisory Committee'],
  'Cooperative staff': ['Cooperative staff'],
};

/** Whether an announcement addressed to `audience` is for people of this group. */
export const announcedTo = (audience: string, group: string) =>
  group === 'Oversight' || group === 'Administration' || Boolean(AUDIENCE_GROUPS[audience as Audience]?.includes(group));

/** The status a reader sees: scheduled items go live on their day, then expire. */
export function announcementState(item: Pick<AnnouncementDto, 'status' | 'publishOn' | 'expiresOn'>, on = today()) {
  if (item.status === 'Scheduled' && item.publishOn <= on) {
    return item.expiresOn && item.expiresOn < on ? 'Expired' : 'Published';
  }
  if (item.status === 'Published' && item.expiresOn && item.expiresOn < on) return 'Expired';
  return item.status;
}

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  toDto(row: Announcement): AnnouncementDto {
    const dto = {
      ...meta(row),
      title: row.title,
      body: row.body,
      audience: row.audience as Audience,
      status: row.status as AnnouncementDto['status'],
      publishOn: day(row.publishOn),
      expiresOn: day(row.expiresOn),
      attachment: row.attachment,
      files: FilesService.refs(row.files),
      publishedBy: row.publishedBy,
    };
    return { ...dto, state: announcementState(dto) };
  }

  /**
   * Editors see every state; others see only live announcements addressed to
   * their group. Oversight roles see every live announcement in scope.
   */
  async list(): Promise<AnnouncementDto[]> {
    const actor = await this.actors.authorize(
      'governance.announcement.view',
      'governance.announcement.create',
      'governance.announcement.update',
      'governance.announcement.close',
    );
    const canEdit = (await this.actors.can('governance.announcement.create')) || (await this.actors.can('governance.announcement.update'));
    const canClose = await this.actors.can('governance.announcement.close');
    const rows = await this.db.announcement.findMany({
      where: scopeWhere(actor.scope),
      orderBy: { publishOn: 'desc' },
    });
    return rows
      .map((row) => this.toDto(row))
      .filter((item) => {
        if (canEdit) return item.state !== 'Archived' || canClose;
        if (item.state === 'Expired') return canClose;
        if (item.state !== 'Published') return false;
        return announcedTo(item.audience, actor.group);
      });
  }

  async create(input: SaveAnnouncementDto) {
    const actor = await this.actors.authorize('governance.announcement.create');
    this.requireCooperative(actor);
    const fields = this.fields(actor, input);
    return this.db.$transaction(async (tx) => {
      const id = await nextRef(tx, 'ANN');
      const files = await this.files.attach(tx, actor, input.files);
      const row = await tx.announcement.create({
        data: { ...created(actor, id), ...fields, attachment: '', files: files as Prisma.InputJsonValue },
      });
      await this.audit.log(
        actor,
        {
          action: `Created announcement ${row.id}: ${row.title}`,
          module: MODULE,
          recordId: row.id,
          detail: `Status: ${row.status} · audience ${row.audience}${capacity(actor)}`,
        },
        tx,
      );
      return { message: this.message(row), announcement: this.toDto(row) };
    });
  }

  async update(id: string, input: SaveAnnouncementDto) {
    const actor = await this.actors.authorize('governance.announcement.update');
    this.requireCooperative(actor);
    const fields = this.fields(actor, input);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Archived') throw new RuleException('Archived announcements cannot be edited.');
      const files = await this.files.attach(tx, actor, input.files, FilesService.refs(item.files));
      const row = await tx.announcement.update({
        where: { id },
        data: {
          ...fields,
          publishedBy: fields.publishedBy || item.publishedBy,
          files: files as Prisma.InputJsonValue,
          ...touched(actor),
        },
      });
      await this.audit.log(
        actor,
        {
          action: `Updated announcement ${row.id}: ${row.title}`,
          module: MODULE,
          recordId: row.id,
          detail: `Status: ${item.status} → ${row.status} · audience ${row.audience}${capacity(actor)}`,
        },
        tx,
      );
      return { message: this.message(row), announcement: this.toDto(row) };
    });
  }

  /** Publishes now (or on its day), or archives and hides it. */
  async setStatus(id: string, { next }: AnnouncementStatusDto) {
    const actor = await this.actors.authorize(
      next === 'Archived' ? 'governance.announcement.close' : 'governance.announcement.update',
    );
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === next) throw new RuleException(`The announcement is already ${next.toLowerCase()}.`);
      let data: Prisma.AnnouncementUpdateInput;
      if (next === 'Published') {
        if (item.status === 'Archived') throw new RuleException('Archived announcements cannot be published.');
        const publishOn = day(item.publishOn) > today() ? day(item.publishOn) : today();
        data = {
          publishOn: toDay(publishOn),
          status: publishOn > today() ? 'Scheduled' : 'Published',
          publishedBy: actor.name,
        };
      } else {
        data = { status: 'Archived' };
      }
      const row = await tx.announcement.update({ where: { id }, data: { ...data, ...touched(actor) } });
      await this.audit.log(
        actor,
        {
          action: `${next === 'Archived' ? 'Archived' : 'Published'} announcement ${row.id}: ${row.title}`,
          module: MODULE,
          recordId: row.id,
          detail: `Status: ${row.status}${capacity(actor)}`,
        },
        tx,
      );
      return {
        message: next === 'Archived' ? 'Announcement archived and hidden.' : 'Announcement published.',
        announcement: this.toDto(row),
      };
    });
  }

  private fields(actor: Actor, input: SaveAnnouncementDto) {
    const publishOn = input.publishOn ?? today();
    if (input.expiresOn < publishOn) {
      throw new RuleException('Check the highlighted fields.', {
        expiresOn: 'Must be on or after the publication day.',
      });
    }
    const status = input.intent === 'draft' ? 'Draft' : publishOn > today() ? 'Scheduled' : 'Published';
    return {
      title: input.title,
      body: input.body,
      audience: input.audience,
      publishOn: toDay(publishOn),
      expiresOn: toDay(input.expiresOn),
      status,
      publishedBy: input.intent === 'publish' ? actor.name : '',
    };
  }

  private message(row: Announcement) {
    if (row.status === 'Draft') return 'Draft saved. Only announcement editors can see it.';
    if (row.status === 'Scheduled') return `Scheduled to publish on ${day(row.publishOn)}.`;
    return `Published to ${row.audience === 'All' ? 'everyone' : row.audience}.`;
  }

  private async find(tx: Prisma.TransactionClient, actor: Actor, id: string) {
    await lockRow(tx, 'Announcement', id);
    const item = await tx.announcement.findUnique({ where: { id } });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Announcement not found.');
    return item;
  }

  private requireCooperative(actor: Actor) {
    if (!actor.cooperativeId) {
      throw RuleException.forbidden('Only people of a cooperative can create its governance records.');
    }
  }
}
