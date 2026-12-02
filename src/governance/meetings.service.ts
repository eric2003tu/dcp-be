import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, today, toDay } from '../common/dates.js';
import type { Meeting, MeetingInvitee } from '../generated/prisma/client.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RosterService } from './roster.service.js';
import type {
  AttendanceDto,
  MeetingDto,
  ResumeMeetingDto,
  RespondInvitationDto,
  SaveMeetingDto,
} from './dto/meeting.dto.js';

const MODULE = 'Governance';
const WITH_INVITEES = { invitees: { orderBy: { id: 'asc' as const } } };
type MeetingRow = Meeting & { invitees: MeetingInvitee[] };

/** Attendees needed for a quorum rule, e.g. 2/3 of 12 invitees = 8. */
export function quorumNeeded(rule: string, invitees: number) {
  const [num = 2, den = 3] = rule.split('/').map(Number);
  return Math.ceil((invitees * num) / den);
}

@Injectable()
export class MeetingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly roster: RosterService,
    private readonly notifier: Notifier,
  ) {}

  toDto(row: MeetingRow): MeetingDto {
    return {
      ...meta(row),
      title: row.title,
      description: row.description,
      type: row.type as MeetingDto['type'],
      date: day(row.date),
      time: row.time,
      venue: row.venue,
      quorumRule: row.quorumRule as MeetingDto['quorumRule'],
      status: row.status as MeetingDto['status'],
      invitees: row.invitees.map((invitee) => ({
        name: invitee.name,
        response: invitee.response as 'Pending' | 'Accepted' | 'Declined',
        reason: invitee.reason,
        respondedAt: iso(invitee.respondedAt),
      })),
      invitationsSentBy: row.invitationsSentBy,
      invitationsSentAt: iso(row.invitationsSentAt),
      present: row.present,
      attendanceVerifiedBy: row.attendanceVerifiedBy,
      quorum: row.quorum as MeetingDto['quorum'],
      quorumValidatedBy: row.quorumValidatedBy,
      quorumNeeded: quorumNeeded(row.quorumRule, row.invitees.length),
      statusReason: row.statusReason,
    };
  }

  async list(): Promise<MeetingDto[]> {
    const actor = await this.actors.authorize(
      'governance.meeting.view',
      'governance.invitation.view',
      'governance.meeting.schedule',
      'governance.attendee.verify',
    );
    const rows = await this.db.meeting.findMany({
      where: scopeWhere(actor.scope),
      include: WITH_INVITEES,
      orderBy: { date: 'desc' },
    });
    return rows.map((row) => this.toDto(row));
  }

  async create(input: SaveMeetingDto) {
    const actor = await this.actors.authorize('governance.meeting.schedule');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can schedule its meetings.');
    this.checkDate(input.date);
    const roster = await this.roster.roster(actor.cooperativeId);
    return this.db.$transaction(async (tx) => {
      const prefix = input.type === 'Board meeting' ? 'BM' : input.type.includes('Supervisory') ? 'SC' : 'GA';
      const id = await nextRef(tx, prefix, { year: Number(input.date.slice(0, 4)) });
      const row = await tx.meeting.create({
        data: {
          ...created(actor, id),
          ...input,
          date: toDay(input.date),
          status: 'Draft',
          invitees: { create: roster.map((name) => ({ name })) },
        },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Scheduled meeting ${row.id}: ${row.title}`, `${input.date} ${row.time} at ${row.venue} · quorum ${row.quorumRule}${capacity(actor)}`);
      return { message: `Meeting ${row.id} saved as a draft. Send the invitations when it is ready.`, meeting: this.toDto(row) };
    });
  }

  async update(id: string, input: SaveMeetingDto) {
    const actor = await this.actors.authorize('governance.meeting.update');
    this.checkDate(input.date);
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Completed' || item.status === 'Cancelled') {
        throw new RuleException(`A ${item.status.toLowerCase()} meeting cannot be changed.`);
      }
      const moved = day(item.date) !== input.date || item.time !== input.time;
      // A new date or time asks everyone to confirm again.
      if (moved && item.invitationsSentAt) {
        await tx.meetingInvitee.updateMany({
          where: { meetingId: id },
          data: { response: 'Pending', reason: '', respondedAt: null },
        });
      }
      const row = await tx.meeting.update({
        where: { id },
        data: { ...input, date: toDay(input.date), ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Updated meeting ${row.id}: ${row.title}`, `${input.date} ${row.time} at ${row.venue} · quorum ${row.quorumRule}${moved && item.invitationsSentAt ? ' · invitees asked to confirm again' : ''}${capacity(actor)}`);
      return { message: 'Meeting updated.', meeting: this.toDto(row), moved: moved && Boolean(item.invitationsSentAt) };
    });
    const { moved, ...response } = result;
    this.announce(response.meeting, moved ? 'updated' : null, undefined);
    return response;
  }

  /** Emails the invitees who have an account, after the change is saved. */
  private announce(
    meeting: MeetingDto,
    change: 'invited' | 'postponed' | 'resumed' | 'cancelled' | 'updated' | null,
    reason: string | undefined,
  ) {
    if (!change) return;
    void this.notifier
      .meeting(
        meeting.cooperativeId,
        meeting.invitees.map((invitee) => invitee.name).filter((name) => name !== meeting.invitationsSentBy),
        { change, title: meeting.title, type: meeting.type, date: meeting.date, time: meeting.time, venue: meeting.venue, ...(reason ? { reason } : {}) },
      )
      .catch(() => undefined);
  }

  /** Publishes the invitations: the meeting becomes Scheduled and invitees can respond. */
  async sendInvitations(id: string) {
    const actor = await this.actors.authorize('governance.meeting.invite');
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Draft' && item.status !== 'Scheduled') {
        throw new RuleException(`Invitations cannot be sent for a ${item.status.toLowerCase()} meeting.`);
      }
      if (day(item.date) < today()) throw new RuleException('The meeting date has passed. Change the date first.');
      const known = new Set(item.invitees.map((invitee) => invitee.name));
      const added = (await this.roster.roster(item.cooperativeId, {}, tx)).filter((name) => !known.has(name));
      if (added.length) await tx.meetingInvitee.createMany({ data: added.map((name) => ({ meetingId: id, name })) });
      const row = await tx.meeting.update({
        where: { id },
        data: { status: 'Scheduled', invitationsSentBy: actor.name, invitationsSentAt: new Date(), ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Sent invitations for meeting ${row.id}: ${row.title}`, `${row.invitees.length} invitees${capacity(actor)}`);
      return { message: `Invitations sent to ${row.invitees.length} people.`, meeting: this.toDto(row) };
    });
    this.announce(result.meeting, 'invited', undefined);
    return result;
  }

  async postpone(id: string, reason: string) {
    const actor = await this.actors.authorize('governance.meeting.postpone');
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Scheduled') throw new RuleException('Only a scheduled meeting can be postponed.');
      const row = await tx.meeting.update({
        where: { id },
        data: { status: 'Postponed', statusReason: reason, ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Postponed meeting ${row.id}: ${row.title}`, `Reason: ${reason}${capacity(actor)}`);
      return { message: 'Meeting postponed. Invitees see the reason.', meeting: this.toDto(row) };
    });
    this.announce(result.meeting, 'postponed', reason);
    return result;
  }

  async resume(id: string, input: ResumeMeetingDto) {
    const actor = await this.actors.authorize('governance.meeting.resume');
    if (input.date < today()) throw new RuleException('Choose a new date from today on.', { date: 'Pick a future date.' });
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Postponed') throw new RuleException('Only a postponed meeting can be resumed.');
      await tx.meetingInvitee.updateMany({
        where: { meetingId: id },
        data: { response: 'Pending', reason: '', respondedAt: null },
      });
      const row = await tx.meeting.update({
        where: { id },
        data: {
          status: 'Scheduled',
          date: toDay(input.date),
          time: input.time || item.time,
          statusReason: '',
          ...touched(actor),
        },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Resumed meeting ${row.id}: ${row.title}`, `New date ${input.date} ${row.time}${capacity(actor)}`);
      return { message: 'Meeting resumed. Invitees are asked to confirm again.', meeting: this.toDto(row) };
    });
    this.announce(result.meeting, 'resumed', undefined);
    return result;
  }

  async cancel(id: string, reason: string) {
    const actor = await this.actors.authorize('governance.meeting.update');
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Completed' || item.status === 'Cancelled') {
        throw new RuleException(`The meeting is already ${item.status.toLowerCase()}.`);
      }
      const row = await tx.meeting.update({
        where: { id },
        data: { status: 'Cancelled', statusReason: reason, ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Cancelled meeting ${row.id}: ${row.title}`, `Reason: ${reason}${capacity(actor)}`);
      return { message: 'Meeting cancelled.', meeting: this.toDto(row) };
    });
    this.announce(result.meeting, 'cancelled', reason);
    return result;
  }

  /** An invitee accepts or declines. Leaders may not answer an invitation they sent (matrix condition). */
  async respond(id: string, input: RespondInvitationDto) {
    const actor = await this.actors.authorize(
      input.response === 'Accepted' ? 'governance.invitation.accept' : 'governance.invitation.decline',
    );
    if (input.response === 'Declined' && input.reason.length < 3) {
      throw new RuleException('Give a reason for declining.', { reason: 'Required when declining.' });
    }
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Scheduled') throw new RuleException('This meeting is not open for responses.');
      if (item.invitationsSentBy === actor.name) {
        throw new RuleException('You sent these invitations, so you cannot respond to them.');
      }
      const invitee = item.invitees.find((entry) => entry.name === actor.name);
      if (!invitee) throw new RuleException('You are not invited to this meeting.');
      await tx.meetingInvitee.update({
        where: { id: invitee.id },
        data: {
          response: input.response,
          reason: input.response === 'Declined' ? input.reason : '',
          respondedAt: new Date(),
        },
      });
      const row = await tx.meeting.update({ where: { id }, data: touched(actor), include: WITH_INVITEES });
      await this.log(
        tx,
        actor,
        row,
        `${input.response === 'Accepted' ? 'Accepted' : 'Declined'} the invitation to ${row.id}: ${row.title}`,
        input.response === 'Declined' ? `Reason: ${input.reason}` : '',
      );
      return {
        message: input.response === 'Accepted' ? 'You confirmed your attendance.' : 'You declined the invitation.',
        meeting: this.toDto(row),
      };
    });
  }

  /** The Supervisory Committee records and verifies who attended. */
  async recordAttendance(id: string, { present }: AttendanceDto) {
    const actor = await this.actors.authorize('governance.attendee.verify');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Scheduled' && item.status !== 'Completed') {
        throw new RuleException('Attendance can be recorded only for a scheduled or held meeting.');
      }
      if (day(item.date) > today()) throw new RuleException('Attendance can be recorded from the meeting day.');
      const invited = new Set(item.invitees.map((invitee) => invitee.name));
      const unknown = present.filter((name) => !invited.has(name));
      if (unknown.length) throw new RuleException(`Not invited: ${unknown.join(', ')}.`);
      const row = await tx.meeting.update({
        where: { id },
        data: {
          present: [...new Set(present)],
          attendanceVerifiedBy: actor.name,
          quorum: 'Not yet held',
          quorumValidatedBy: '',
          ...touched(actor),
        },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Verified attendance of ${row.id}: ${row.title}`, `${row.present.length} of ${row.invitees.length} invitees present`);
      return { message: 'Attendance verified. The quorum can now be validated.', meeting: this.toDto(row) };
    });
  }

  /** Validates the quorum from the verified attendance; a met quorum completes the meeting. */
  async validateQuorum(id: string) {
    const actor = await this.actors.authorize('governance.quorum.validate');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (!item.attendanceVerifiedBy) {
        throw new RuleException('The Supervisory Committee must verify the attendance first.');
      }
      const needed = quorumNeeded(item.quorumRule, item.invitees.length);
      const met = item.present.length >= needed;
      const row = await tx.meeting.update({
        where: { id },
        data: {
          quorum: met ? 'Met' : 'Not met',
          quorumValidatedBy: actor.name,
          ...(met ? { status: 'Completed' } : {}),
          ...touched(actor),
        },
        include: WITH_INVITEES,
      });
      await this.log(
        tx,
        actor,
        row,
        `Validated the quorum of ${row.id}: ${met ? 'met' : 'not met'}`,
        `${row.present.length} present of ${row.invitees.length} invited; ${needed} needed (${row.quorumRule})${capacity(actor)}`,
      );
      return {
        meeting: this.toDto(row),
        needed,
        message: met
          ? `Quorum met (${row.present.length}/${needed} needed). Meeting completed.`
          : `Quorum not met: ${row.present.length} present, ${needed} needed.`,
      };
    });
  }

  private checkDate(date: string) {
    assertFields(date < today() ? { date: 'Choose a date from today on.' } : {});
  }

  private async find(tx: Tx, actor: Actor, id: string): Promise<MeetingRow> {
    await lockRow(tx, 'Meeting', id);
    const item = await tx.meeting.findUnique({ where: { id }, include: WITH_INVITEES });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Meeting not found.');
    return item;
  }

  private log(tx: Tx, actor: Actor, row: Meeting, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }
}
