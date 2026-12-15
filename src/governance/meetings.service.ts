import { createHash, randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, today, toDay } from '../common/dates.js';
import type { Meeting, MeetingAttendance, MeetingInvitee, MeetingResponseChange } from '../generated/prisma/client.js';
import { MemberIdService } from '../membership/member-id.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RosterService } from './roster.service.js';
import { INVITATION_LINK_DAYS, localTime, meetingTimes, zoneLabel } from './meeting-time.js';
import { minutesVisibleTo } from './minutes.service.js';
import type {
  AttendanceDto,
  CheckInDto,
  MeetingDto,
  MeetingReportDto,
  MyResponseDto,
  ResumeMeetingDto,
  RespondInvitationDto,
  SaveMeetingDto,
} from './dto/meeting.dto.js';

const MODULE = 'Governance';
const WITH_INVITEES = { invitees: { orderBy: { id: 'asc' as const } } };
type MeetingRow = Meeting & { invitees: MeetingInvitee[] };
type Response = 'Pending' | 'Accepted' | 'Declined';
type MeetingChange = 'invited' | 'postponed' | 'resumed' | 'cancelled' | 'updated';
const DAY_MS = 86_400_000;

/** Who reads a meeting: decline reasons are for the organisers, and each invitee's own. */
type Viewer = { name: string; seesReasons: boolean };
/** Permissions of the people who organise meetings or check attendance: they see every decline reason. */
const ORGANISER_KEYS = ['governance.meeting.schedule', 'governance.meeting.update', 'governance.meeting.invite', 'governance.attendee.verify'];
const READ_KEYS = ['governance.meeting.view', 'governance.invitation.view', 'governance.meeting.schedule', 'governance.attendee.verify'];
const INVITEE_KEYS = ['governance.invitation.accept', 'governance.invitation.decline'];

/** Attendees needed for a quorum rule, e.g. 2/3 of 12 invitees = 8. */
export function quorumNeeded(rule: string, invitees: number) {
  const [num = 2, den = 3] = rule.split('/').map(Number);
  return Math.ceil((invitees * num) / den);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Why a meeting no longer takes answers or check-ins, by its status. */
function closedBecause(status: string) {
  switch (status) {
    case 'Postponed':
      return 'The meeting is postponed. You can respond again once it has a new date.';
    case 'Cancelled':
      return 'The meeting was cancelled.';
    case 'Completed':
      return 'The meeting is closed.';
    default:
      return 'This meeting is not open for responses.';
  }
}

const receiptOf = (change: MeetingResponseChange) => ({
  reference: change.reference,
  response: change.to as 'Accepted' | 'Declined',
  at: change.at.toISOString(),
  channel: change.channel as 'web',
});

@Injectable()
export class MeetingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly roster: RosterService,
    private readonly notifier: Notifier,
    private readonly memberIds: MemberIdService,
  ) {}

  /** The meeting as the API sends it; without `viewer`, with every decline reason (organisers). */
  toDto(row: MeetingRow, viewer?: Viewer): MeetingDto {
    return {
      ...meta(row),
      title: row.title,
      description: row.description,
      type: row.type as MeetingDto['type'],
      date: day(row.date),
      time: row.time,
      endTime: row.endTime,
      timeZone: row.timeZone,
      venue: row.venue,
      onlineLink: row.onlineLink,
      agenda: row.agenda,
      chairperson: row.chairperson,
      minuteTaker: row.minuteTaker,
      quorumRule: row.quorumRule as MeetingDto['quorumRule'],
      status: row.status as MeetingDto['status'],
      invitees: row.invitees.map((invitee) => ({
        name: invitee.name,
        response: invitee.response as Response,
        reason: !viewer || viewer.seesReasons || viewer.name === invitee.name ? invitee.reason : '',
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
    const actor = await this.actors.authorize(...READ_KEYS);
    const viewer = await this.viewer(actor);
    const rows = await this.db.meeting.findMany({
      where: scopeWhere(actor.scope),
      include: WITH_INVITEES,
      orderBy: { date: 'desc' },
    });
    return rows.map((row) => this.toDto(row, viewer));
  }

  async create(input: SaveMeetingDto) {
    const actor = await this.actors.authorize('governance.meeting.schedule');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can schedule its meetings.');
    this.checkDate(input.date);
    await this.checkPeople(actor.cooperativeId, input);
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
      await this.log(tx, actor, row, `Scheduled meeting ${row.id}: ${row.title}`, `${this.when(row)} at ${row.venue} · quorum ${row.quorumRule}${capacity(actor)}`);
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
      await this.checkPeople(item.cooperativeId, input, tx);
      const moved =
        day(item.date) !== input.date || item.time !== input.time || item.endTime !== input.endTime || item.timeZone !== input.timeZone;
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
      await this.log(tx, actor, row, `Updated meeting ${row.id}: ${row.title}`, `${this.when(row)} at ${row.venue} · quorum ${row.quorumRule}${moved && item.invitationsSentAt ? ' · invitees asked to confirm again' : ''}${capacity(actor)}`);
      return { message: 'Meeting updated.', meeting: this.toDto(row), moved: moved && Boolean(item.invitationsSentAt) };
    });
    const { moved, ...response } = result;
    this.announce(response.meeting, moved ? 'updated' : null, undefined);
    return response;
  }

  /**
   * Emails the invitees who have an account, after the change is saved. An
   * invitation, a new date or a changed time carries each person's own secure
   * link (`/meetings/invite/<token>`).
   */
  private announce(meeting: MeetingDto, change: MeetingChange | null, reason: string | undefined) {
    if (!change) return;
    const names = meeting.invitees.map((invitee) => invitee.name).filter((name) => name !== meeting.invitationsSentBy);
    const withLinks = change === 'invited' || change === 'resumed' || change === 'updated';
    void (withLinks ? this.issueLinks(meeting, names).catch(() => undefined) : Promise.resolve(undefined))
      .then((links) =>
        this.notifier.meeting(meeting.cooperativeId, names, {
          change,
          title: meeting.title,
          type: meeting.type,
          date: meeting.date,
          time: meeting.endTime ? `${meeting.time}–${meeting.endTime}` : meeting.time,
          venue: meeting.onlineLink ? `${meeting.venue} (or online)` : meeting.venue,
          ...(reason ? { reason } : {}),
          ...(links ? { links } : {}),
        }),
      )
      .catch(() => undefined);
  }

  /**
   * Makes one secure link per invitee with an account (they are the ones
   * emailed): an unguessable token, kept only as a hash, that expires a week
   * after the meeting. Returns the path of each person's link.
   */
  private async issueLinks(meeting: MeetingDto, names: string[]): Promise<Record<string, string>> {
    const accounts = await this.db.account.findMany({
      where: { cooperativeId: meeting.cooperativeId, status: 'Active', name: { in: names } },
      select: { name: true },
    });
    const expiresAt = new Date(meetingTimes(meeting).end.getTime() + INVITATION_LINK_DAYS * DAY_MS);
    const links: Record<string, string> = {};
    const rows = [...new Set(accounts.map((account) => account.name))].map((name) => {
      const token = randomBytes(24).toString('base64url');
      links[name] = `/meetings/invite/${token}`;
      return { tokenHash: sha256(token), meetingId: meeting.id, name, expiresAt };
    });
    if (rows.length) {
      await this.db.meetingInvitationLink.deleteMany({ where: { meetingId: meeting.id, expiresAt: { lt: new Date() } } });
      await this.db.meetingInvitationLink.createMany({ data: rows });
    }
    return links;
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
      const time = input.time || item.time;
      if (item.endTime && item.endTime <= time) {
        throw new RuleException('The new start is after the end time. Edit the meeting to change its end time.', { time: 'Start before the end time.' });
      }
      await tx.meetingInvitee.updateMany({
        where: { meetingId: id },
        data: { response: 'Pending', reason: '', respondedAt: null },
      });
      const row = await tx.meeting.update({
        where: { id },
        data: { status: 'Scheduled', date: toDay(input.date), time, statusReason: '', ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Resumed meeting ${row.id}: ${row.title}`, `New date ${this.when(row)}${capacity(actor)}`);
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

  /**
   * An invitee accepts or declines, or changes their answer, until the
   * meeting starts (server time, meeting time zone). An answer sent with a
   * member ID confirmation (`verificationToken`) records it; a forged or
   * expired one is refused. Every answer is kept in the response history and
   * gets a receipt; sending the same answer again records nothing new.
   * Leaders may not answer an invitation they sent (matrix condition).
   */
  async respond(id: string, input: RespondInvitationDto, now = new Date()) {
    const actor = await this.actors.authorize(
      input.response === 'Accepted' ? 'governance.invitation.accept' : 'governance.invitation.decline',
    );
    if (input.response === 'Declined' && input.reason.length < 3) {
      throw new RuleException('Give a reason for declining.', { reason: 'Required when declining.' });
    }
    const viewer = await this.viewer(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Scheduled') throw RuleException.conflict(closedBecause(item.status));
      if (now >= meetingTimes(item).start) throw RuleException.conflict('The meeting has started; responses are closed.');
      if (item.invitationsSentBy === actor.name) {
        throw new RuleException('You sent these invitations, so you cannot respond to them.');
      }
      const invitee = item.invitees.find((entry) => entry.name === actor.name);
      if (!invitee) throw new RuleException('You are not invited to this meeting.');
      const memberIdConfirmed = await this.memberIds.confirmed(actor, input.verificationToken);

      const reason = input.response === 'Declined' ? input.reason : '';
      if (invitee.response === input.response && invitee.reason === reason) {
        const last = await tx.meetingResponseChange.findFirst({
          where: { meetingId: id, name: actor.name },
          orderBy: { at: 'desc' },
        });
        if (last?.to === input.response) {
          return { message: 'Your answer was already recorded.', meeting: this.toDto(item, viewer), receipt: receiptOf(last) };
        }
      }
      await tx.meetingInvitee.update({
        where: { id: invitee.id },
        data: { response: input.response, reason, respondedAt: now },
      });
      const change = await tx.meetingResponseChange.create({
        data: {
          reference: await nextRef(tx, 'RSP'),
          meetingId: id,
          name: actor.name,
          accountId: actor.id,
          from: invitee.response,
          to: input.response,
          reason,
          channel: 'web',
          memberIdConfirmed,
          at: now,
        },
      });
      const row = await tx.meeting.update({ where: { id }, data: touched(actor), include: WITH_INVITEES });
      await this.log(
        tx,
        actor,
        row,
        `${input.response === 'Accepted' ? 'Accepted' : 'Declined'} the invitation to ${row.id}: ${row.title}`,
        `${invitee.response === 'Pending' ? 'First answer' : `Changed from ${invitee.response.toLowerCase()}`} · receipt ${change.reference}${memberIdConfirmed ? ' · member ID confirmed' : ''}${reason ? ` · Reason: ${reason}` : ''}`,
      );
      return {
        message:
          input.response === 'Accepted'
            ? `Invitation accepted (receipt ${change.reference}). Accepting is not attendance: check in at the meeting.`
            : `Invitation declined (receipt ${change.reference}).`,
        meeting: this.toDto(row, viewer),
        receipt: receiptOf(change),
      };
    });
  }

  /** The signed-in invitee's answer, every change of it, and their attendance. */
  async myResponse(id: string): Promise<MyResponseDto> {
    const actor = await this.actors.authorize('governance.invitation.view', ...INVITEE_KEYS);
    const item = await this.db.meeting.findUnique({ where: { id }, include: WITH_INVITEES });
    if (!item || !actsOn(actor, item.cooperativeId) || item.status === 'Draft') throw RuleException.notFound('Meeting not found.');
    const invitee = item.invitees.find((entry) => entry.name === actor.name);
    if (!invitee) throw RuleException.notFound('You are not invited to this meeting.');
    const [changes, attendance] = await Promise.all([
      this.db.meetingResponseChange.findMany({ where: { meetingId: id, name: actor.name }, orderBy: { at: 'asc' } }),
      this.db.meetingAttendance.findUnique({ where: { meetingId_name: { meetingId: id, name: actor.name } } }),
    ]);
    const times = meetingTimes(item);
    return {
      current: { response: invitee.response as Response, reason: invitee.reason, at: iso(invitee.respondedAt) },
      history: changes.map((change) => ({
        reference: change.reference,
        from: change.from as Response,
        to: change.to as 'Accepted' | 'Declined',
        at: change.at.toISOString(),
        channel: change.channel as 'web',
        reason: change.reason,
        memberIdConfirmed: change.memberIdConfirmed,
      })),
      attendance: attendance ? this.attendanceOf(attendance) : null,
      checkIn: { opensAt: times.checkInOpens.toISOString(), closesAt: times.end.toISOString() },
    };
  }

  /**
   * An invitee checks in at the meeting (any invitee, whatever they
   * answered; accepting is not attendance): from one hour before the start
   * until the end, or three hours after the start without an end time
   * (server time, meeting time zone), while the meeting is published and its
   * attendance not yet verified. A second check-in answers the first one
   * ("Already checked in"). The person is added to `present`; the
   * Supervisory Committee still verifies the attendance before the quorum.
   */
  async checkIn(id: string, _input: CheckInDto, now = new Date()) {
    const actor = await this.actors.authorize(...INVITEE_KEYS);
    const viewer = await this.viewer(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const invitee = item.invitees.find((entry) => entry.name === actor.name);
      if (!invitee) throw RuleException.forbidden('You are not invited to this meeting.');
      const existing = await tx.meetingAttendance.findUnique({ where: { meetingId_name: { meetingId: id, name: actor.name } } });
      if (existing?.status === 'Attended') {
        return {
          message: `You were already checked in at ${localTime(existing.at, item.timeZone)} (reference ${existing.reference}).`,
          status: 'Already checked in' as const,
          at: existing.at.toISOString(),
          reference: existing.reference,
          meeting: this.toDto(item, viewer),
        };
      }
      if (item.status !== 'Scheduled') throw RuleException.conflict(`Check-in is closed. ${closedBecause(item.status)}`);
      if (item.attendanceVerifiedBy) {
        throw RuleException.conflict('Check-in is closed: the Supervisory Committee has verified the attendance.');
      }
      const times = meetingTimes(item);
      if (now < times.checkInOpens) {
        throw RuleException.conflict(
          `Check-in opens at ${localTime(times.checkInOpens, item.timeZone)} (${zoneLabel(item.timeZone)}), an hour before the start.`,
        );
      }
      if (now > times.end) throw RuleException.conflict('The meeting has ended: check-in is closed.');
      if (existing) {
        throw RuleException.conflict(`The Supervisory Committee recorded you as ${existing.status.toLowerCase()}. Ask them to correct it.`);
      }

      const record = await tx.meetingAttendance.create({
        data: {
          reference: await nextRef(tx, 'CHK'),
          meetingId: id,
          name: actor.name,
          status: 'Attended',
          method: 'web',
          at: now,
          recordedBy: actor.name,
        },
      });
      const row = await tx.meeting.update({
        where: { id },
        data: { present: [...new Set([...item.present, actor.name])], ...touched(actor) },
        include: WITH_INVITEES,
      });
      await this.log(tx, actor, row, `Checked in to ${row.id}: ${row.title}`, `Self check-in on the web · reference ${record.reference}`);
      return {
        message: `You are checked in (${localTime(record.at, item.timeZone)}, reference ${record.reference}).`,
        status: 'Checked in' as const,
        at: record.at.toISOString(),
        reference: record.reference,
        meeting: this.toDto(row, viewer),
      };
    });
  }

  /**
   * The Supervisory Committee records and verifies who attended. Self
   * check-ins are already on the list; the committee's record is final, and
   * the attendance register follows it.
   */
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
      const names = [...new Set(present)];
      await this.syncAttendance(tx, actor, id, names);
      const row = await tx.meeting.update({
        where: { id },
        data: {
          present: names,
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

  /** Brings the attendance register in line with the committee's list. */
  private async syncAttendance(tx: Tx, actor: Actor, meetingId: string, present: string[]) {
    const rows = await tx.meetingAttendance.findMany({ where: { meetingId } });
    const byName = new Map(rows.map((row) => [row.name, row]));
    const listed = new Set(present);
    const added = present.filter((name) => !byName.has(name));
    if (added.length) {
      const base = rows.length;
      await tx.meetingAttendance.createMany({
        data: added.map((name, index) => ({
          reference: `ATT-${meetingId}-${String(base + index + 1).padStart(3, '0')}`,
          meetingId,
          name,
          status: 'Attended',
          method: 'committee',
          recordedBy: actor.name,
        })),
      });
    }
    const nowPresent = rows.filter((row) => row.status !== 'Attended' && listed.has(row.name)).map((row) => row.name);
    const nowAbsent = rows.filter((row) => row.status === 'Attended' && !listed.has(row.name)).map((row) => row.name);
    if (nowPresent.length) {
      await tx.meetingAttendance.updateMany({
        where: { meetingId, name: { in: nowPresent } },
        data: { status: 'Attended', method: 'committee', recordedBy: actor.name, at: new Date() },
      });
    }
    if (nowAbsent.length) {
      await tx.meetingAttendance.updateMany({
        where: { meetingId, name: { in: nowAbsent } },
        data: { status: 'Absent', method: 'committee', recordedBy: actor.name, at: new Date() },
      });
    }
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

  /**
   * The meeting report (spec §13): identification and scheduled times,
   * chairperson and minute taker, agenda, invitation answers apart from
   * actual attendance, quorum, and the validated minutes the reader may see
   * (summary, resolutions, follow-up with responsible people and due dates).
   * Decline reasons are never in it.
   */
  async report(id: string): Promise<MeetingReportDto> {
    const actor = await this.actors.authorize(...READ_KEYS);
    const item = await this.db.meeting.findUnique({
      where: { id },
      include: {
        ...WITH_INVITEES,
        attendance: true,
        minutes: { include: { actionItems: { orderBy: { position: 'asc' } } } },
      },
    });
    if (!item || !actsOn(actor, item.cooperativeId) || (item.status === 'Draft' && !(await this.actors.can('governance.meeting.schedule')))) {
      throw RuleException.notFound('Meeting not found.');
    }
    const cooperative = await this.db.cooperative.findUnique({ where: { id: item.cooperativeId }, select: { name: true } });
    const records = new Map(item.attendance.map((record) => [record.name, record]));
    const present = new Set(item.present);
    const held = item.status === 'Completed' || Boolean(item.attendanceVerifiedBy);
    const list = item.invitees.map((invitee) => {
      const record = records.get(invitee.name);
      if (present.has(invitee.name)) {
        const own = record?.status === 'Attended' ? record : undefined;
        return { name: invitee.name, status: 'Attended' as const, method: own?.method === 'web' ? ('web' as const) : ('committee' as const), at: iso(own?.at) };
      }
      const status = invitee.response === 'Declined' ? ('Excused' as const) : held ? ('Absent' as const) : ('Not checked in' as const);
      return { name: invitee.name, status, method: record ? (record.method as 'web' | 'committee') : ('' as const), at: '' };
    });
    const count = (status: string) => list.filter((entry) => entry.status === status).length;
    const answers = (response: Response) => item.invitees.filter((invitee) => invitee.response === response).length;
    const minutes = item.minutes;
    const published = minutes?.status === 'Validated' && minutesVisibleTo(minutes.audience, actor.group) ? minutes : null;
    return {
      meeting: {
        id: item.id,
        title: item.title,
        type: item.type as MeetingReportDto['meeting']['type'],
        cooperativeId: item.cooperativeId,
        cooperative: cooperative?.name ?? '',
        date: day(item.date),
        scheduledStart: item.time,
        scheduledEnd: item.endTime,
        timeZone: item.timeZone,
        venue: item.venue,
        onlineLink: item.onlineLink,
        status: item.status as MeetingReportDto['meeting']['status'],
        statusReason: item.statusReason,
        description: item.description,
      },
      chairperson: item.chairperson,
      minuteTaker: item.minuteTaker || minutes?.takenBy || '',
      agenda: item.agenda,
      invitations: {
        invited: item.invitees.length,
        accepted: answers('Accepted'),
        declined: answers('Declined'),
        pending: answers('Pending'),
        sentBy: item.invitationsSentBy,
        sentAt: iso(item.invitationsSentAt),
      },
      attendance: {
        list,
        attended: count('Attended'),
        absent: count('Absent'),
        excused: count('Excused'),
        notCheckedIn: count('Not checked in'),
        verifiedBy: item.attendanceVerifiedBy,
      },
      quorum: {
        rule: item.quorumRule as MeetingReportDto['quorum']['rule'],
        needed: quorumNeeded(item.quorumRule, item.invitees.length),
        status: item.quorum as MeetingReportDto['quorum']['status'],
        validatedBy: item.quorumValidatedBy,
      },
      minutes: published
        ? {
            id: published.id,
            summary: published.summary,
            resolutions: published.resolutions,
            actionItems: published.actionItems.map((action) => ({ task: action.task, owner: action.owner, due: day(action.due), done: action.done })),
            takenBy: published.takenBy,
            validatedBy: published.validatedBy,
            validatedAt: iso(published.validatedAt),
            audience: published.audience,
          }
        : null,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * Opens an emailed invitation link: the meeting it was sent for, if the
   * link belongs to the signed-in person and has not expired. A link of
   * someone else answers as if it did not exist.
   */
  async openInvitation(token: string, now = new Date()) {
    const actor = await this.actors.authorize('governance.invitation.view', 'governance.meeting.view');
    const link = await this.db.meetingInvitationLink.findUnique({
      where: { tokenHash: sha256(token) },
      include: { meeting: { select: { cooperativeId: true } } },
    });
    if (!link || link.name !== actor.name || !actsOn(actor, link.meeting.cooperativeId)) {
      throw RuleException.notFound('This invitation link is not valid for your account. Find the meeting in your list.');
    }
    if (link.expiresAt <= now) {
      throw new RuleException('This invitation link has expired. Find the meeting in your list.', undefined, HttpStatus.GONE);
    }
    if (!link.usedAt) await this.db.meetingInvitationLink.update({ where: { tokenHash: link.tokenHash }, data: { usedAt: now } });
    return { meetingId: link.meetingId };
  }

  private attendanceOf(record: MeetingAttendance) {
    return {
      status: record.status as 'Attended' | 'Absent',
      method: record.method as 'web' | 'committee',
      at: record.at.toISOString(),
      reference: record.reference,
      recordedBy: record.recordedBy,
    };
  }

  /** Organisers and the Supervisory Committee see every decline reason; everyone else only their own. */
  private async viewer(actor: Actor): Promise<Viewer> {
    const allowed = await Promise.all(ORGANISER_KEYS.map((key) => this.actors.can(key)));
    return { name: actor.name, seesReasons: allowed.some(Boolean) };
  }

  /** The chairperson and the minute taker must be people of the cooperative. */
  private async checkPeople(cooperativeId: string, input: SaveMeetingDto, db: Db = this.db) {
    if (!input.chairperson && !input.minuteTaker) return;
    const people = new Set(await this.roster.roster(cooperativeId, { withStaff: true }, db));
    const fields: Record<string, string> = {};
    if (input.chairperson && !people.has(input.chairperson)) fields['chairperson'] = 'Choose a person of the cooperative.';
    if (input.minuteTaker && !people.has(input.minuteTaker)) fields['minuteTaker'] = 'Choose a person of the cooperative.';
    assertFields(fields);
  }

  private when(row: Meeting) {
    return `${day(row.date)} ${row.time}${row.endTime ? `–${row.endTime}` : ''} (${zoneLabel(row.timeZone)})`;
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
