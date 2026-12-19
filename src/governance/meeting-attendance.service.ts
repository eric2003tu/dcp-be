import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { capacity, type Actor } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { touched } from '../common/meta.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { nextRef, nextValues, type Tx } from '../database/tx.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MeetingAccessService } from './meeting-access.service.js';
import { closedBecause } from './meeting-invitations.service.js';
import { MeetingNoticesService } from './meeting-notices.service.js';
import { quorumNeeded, registerClosed, startsFrom, timesProblems } from './meeting-rules.js';
import { localTime, meetingTimes, zoneLabel } from './meeting-time.js';
import { MeetingsService, WITH_PEOPLE, type MeetingRow } from './meetings.service.js';
import type { AttendanceDto, AttendanceTimesDto, CheckInDto } from './dto/meeting.dto.js';

const INVITEE_KEYS = ['governance.invitation.accept', 'governance.invitation.decline'];
const running = (status: string) => status === 'Scheduled' || status === 'In progress';

/**
 * Who came to a meeting, and when they came and left: people check
 * themselves in and out, or the Secretary or the Supervisory Committee
 * records it; the Committee then verifies the attendance, and the quorum is
 * validated from it.
 */
@Injectable()
export class MeetingAttendanceService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly meetings: MeetingsService,
    private readonly access: MeetingAccessService,
    private readonly notices: MeetingNoticesService,
  ) {}

  /**
   * An invitee checks in at the meeting (any invitee, whatever they
   * answered; accepting is not attendance): from one hour before the start
   * until the end, or three hours after the start without an end time, and
   * for as long as the Chairperson keeps the meeting in progress. A second
   * check-in answers the first one. The person is added to `present`; the
   * Supervisory Committee still verifies the attendance before the quorum.
   */
  async checkIn(id: string, _input: CheckInDto, now = new Date()) {
    const actor = await this.actors.authorize(...INVITEE_KEYS);
    const viewer = await this.access.viewer(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      this.assertInvited(item, actor);
      const existing = item.attendance.find((entry) => entry.name === actor.name);
      if (existing?.status === 'Attended') {
        const at = existing.inAt ?? existing.at;
        return {
          message: `You were already checked in at ${localTime(at, item.timeZone)} (reference ${existing.reference}).`,
          status: 'Already checked in' as const,
          at: at.toISOString(),
          reference: existing.reference,
          meeting: this.meetings.toDto(item, viewer),
        };
      }
      if (!running(item.status)) throw RuleException.conflict(`Check-in is closed. ${closedBecause(item.status)}`);
      if (item.attendanceVerifiedBy) throw RuleException.conflict('Check-in is closed: the Supervisory Committee has verified the attendance.');
      const times = meetingTimes(item);
      if (item.status === 'Scheduled' && now < times.checkInOpens) {
        throw RuleException.conflict(`Check-in opens at ${localTime(times.checkInOpens, item.timeZone)} (${zoneLabel(item.timeZone)}), an hour before the start.`);
      }
      if (item.status === 'Scheduled' && now > times.end) throw RuleException.conflict('The meeting has ended: check-in is closed.');
      if (existing) throw RuleException.conflict(`The Supervisory Committee recorded you as ${existing.status.toLowerCase()}. Ask them to correct it.`);

      const { reference } = await tx.meetingAttendance.create({
        data: {
          reference: await nextRef(tx, 'CHK'),
          meetingId: id,
          name: actor.name,
          status: 'Attended',
          method: 'web',
          at: now,
          inAt: now,
          inBy: actor.name,
          recordedBy: actor.name,
        },
      });
      const row = await this.setPresent(tx, actor, id, [...new Set([...item.present, actor.name])]);
      await this.meetings.log(tx, actor, row, `Checked in to ${row.id}: ${row.title}`, `Self check-in on the web · reference ${reference}`);
      return {
        message: `You are checked in (${localTime(now, item.timeZone)}, reference ${reference}).`,
        status: 'Checked in' as const,
        at: now.toISOString(),
        reference,
        meeting: this.meetings.toDto(row, viewer),
      };
    });
  }

  /** The person leaves and checks themself out. */
  async checkOut(id: string, now = new Date()) {
    const actor = await this.actors.authorize(...INVITEE_KEYS);
    return this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      this.assertInvited(item, actor);
      const record = item.attendance.find((entry) => entry.name === actor.name);
      if (!record?.inAt) throw RuleException.conflict('You are not checked in. Check in first.');
      if (record.outAt) throw RuleException.conflict(`You are already checked out (${localTime(record.outAt, item.timeZone)}).`);
      if (!running(item.status)) throw RuleException.conflict('The meeting is over: check-out is closed.');
      await tx.meetingAttendance.update({ where: { id: record.id }, data: { outAt: now, outBy: actor.name } });
      await this.meetings.log(tx, actor, item, `Checked out of ${item.id}: ${item.title}`, localTime(now, item.timeZone));
      return { message: `You are checked out (${localTime(now, item.timeZone)}).`, at: now.toISOString() };
    });
  }

  /** The Secretary or the Supervisory Committee records or corrects when one person came and left. */
  async recordTimes(id: string, input: AttendanceTimesDto, now = new Date()) {
    const actor = await this.actors.authorize('governance.attendee.verify', 'governance.meeting.schedule');
    const { name } = input;
    const inAt = input.inAt ? new Date(input.inAt) : null;
    const outAt = input.outAt ? new Date(input.outAt) : null;
    return this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      if (!item.invitees.some((entry) => entry.name === name)) {
        throw new RuleException(`${name} is not invited to this meeting.`, { name: 'Not invited.' });
      }
      const before = item.attendance.find((entry) => entry.name === name);
      const changed = { in: iso(before?.inAt) !== iso(inAt), out: iso(before?.outAt) !== iso(outAt) };
      for (const side of ['in', 'out'] as const) {
        const why = changed[side] ? registerClosed(item, side, now) : '';
        if (why) throw RuleException.conflict(why);
      }
      assertFields(timesProblems({ inAt, outAt }, now));
      await this.saveTimes(tx, actor, item, name, { inAt, outAt }, changed);

      const others = item.present.filter((entry) => entry !== name);
      const row = await this.setPresent(tx, actor, id, inAt ? [...others, name] : others);
      const hours = inAt ? `In ${localTime(inAt, item.timeZone)}${outAt ? ` · out ${localTime(outAt, item.timeZone)}` : ''}` : 'Check-in removed';
      const what = !inAt ? 'Removed a check-in' : changed.in ? 'Recorded a check-in' : 'Recorded a check-out';
      await this.meetings.log(tx, actor, row, `${what}: ${name}`, `${row.id} · ${hours}`);
      return { message: `The attendance of ${name} is recorded.`, meeting: this.meetings.toDto(row) };
    });
  }

  /**
   * The Supervisory Committee verifies who attended. Check-ins are already on
   * the list; the Committee's record is final, and the register follows it.
   */
  async verify(id: string, { present }: AttendanceDto) {
    const actor = await this.actors.authorize('governance.attendee.verify');
    const { email, ...result } = await this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      if (!startsFrom('attendance', item.status)) {
        throw RuleException.conflict('The attendance is verified once the Chairperson has started the meeting.');
      }
      const invited = new Set(item.invitees.map((invitee) => invitee.name));
      const unknown = present.filter((name) => !invited.has(name));
      if (unknown.length) throw new RuleException(`Not invited: ${unknown.join(', ')}.`);
      const names = [...new Set(present)];
      await this.syncRegister(tx, actor, item, names);
      const row = await this.setPresent(tx, actor, id, names, { attendanceVerifiedBy: actor.name, quorum: 'Not yet held', quorumValidatedBy: '' });
      await this.meetings.log(tx, actor, row, `Verified attendance of ${row.id}: ${row.title}`, `${names.length} of ${row.invitees.length} invitees present`);
      const email = await this.notices.next(
        tx,
        actor,
        row,
        'governance.quorum.validate',
        `Validate the quorum: ${row.title}`,
        `The Supervisory Committee verified the attendance: ${names.length} of ${row.invitees.length} present, ${quorumNeeded(row.quorumRule, row.invitees.length)} needed.`,
      );
      return { message: 'Attendance verified. The quorum can now be validated.', meeting: this.meetings.toDto(row), email };
    });
    email();
    return result;
  }

  /** Validates the quorum from the verified attendance. */
  async validateQuorum(id: string) {
    const actor = await this.actors.authorize('governance.quorum.validate');
    return this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      if (!startsFrom('quorum', item.status)) throw RuleException.conflict('The quorum is validated once the meeting has started.');
      if (!item.attendanceVerifiedBy) throw RuleException.conflict('The Supervisory Committee must verify the attendance first.');
      const needed = quorumNeeded(item.quorumRule, item.invitees.length);
      const met = item.present.length >= needed;
      const row = await tx.meeting.update({
        where: { id },
        data: { quorum: met ? 'Met' : 'Not met', quorumValidatedBy: actor.name, ...touched(actor) },
        include: WITH_PEOPLE,
      });
      await this.meetings.log(
        tx,
        actor,
        row,
        `Validated the quorum of ${row.id}: ${met ? 'met' : 'not met'}`,
        `${row.present.length} present of ${row.invitees.length} invited; ${needed} needed (${row.quorumRule})${capacity(actor)}`,
      );
      return {
        meeting: this.meetings.toDto(row),
        needed,
        message: `Quorum ${met ? 'met' : 'not met'}: ${row.present.length} present, ${needed} needed.`,
      };
    });
  }

  private assertInvited(item: MeetingRow, actor: Actor) {
    if (!item.invitees.some((entry) => entry.name === actor.name)) throw RuleException.forbidden('You are not invited to this meeting.');
  }

  private setPresent(tx: Tx, actor: Actor, id: string, present: string[], more: Prisma.MeetingUpdateInput = {}) {
    return tx.meeting.update({ where: { id }, data: { present, ...more, ...touched(actor) }, include: WITH_PEOPLE });
  }

  /** One person's times, and who recorded each one that changed. */
  private async saveTimes(
    tx: Tx,
    actor: Actor,
    item: MeetingRow,
    name: string,
    { inAt, outAt }: { inAt: Date | null; outAt: Date | null },
    changed: { in: boolean; out: boolean },
  ) {
    const before = item.attendance.find((entry) => entry.name === name);
    if (!inAt) {
      // Recorded by mistake: the person may check in again themself.
      if (before) await tx.meetingAttendance.delete({ where: { id: before.id } });
      return;
    }
    const times = {
      status: 'Attended',
      inAt,
      outAt,
      inBy: changed.in ? actor.name : (before?.inBy ?? actor.name),
      outBy: !outAt ? '' : changed.out ? actor.name : (before?.outBy ?? actor.name),
    };
    if (before) await tx.meetingAttendance.update({ where: { id: before.id }, data: times });
    else {
      await tx.meetingAttendance.create({
        data: { ...times, reference: await nextRef(tx, 'CHK'), meetingId: item.id, name, method: 'committee', at: inAt, recordedBy: actor.name },
      });
    }
  }

  /** Brings the register in line with the Committee's list. */
  private async syncRegister(tx: Tx, actor: Actor, item: MeetingRow, present: string[]) {
    const listed = new Set(present);
    const known = new Set(item.attendance.map((row) => row.name));
    const added = present.filter((name) => !known.has(name));
    if (added.length) {
      const series = `CHK-${new Date().getUTCFullYear()}`;
      const first = await nextValues(tx, series, added.length);
      await tx.meetingAttendance.createMany({
        data: added.map((name, index) => ({
          reference: `${series}-${String(first + index).padStart(3, '0')}`,
          meetingId: item.id,
          name,
          status: 'Attended',
          method: 'committee',
          recordedBy: actor.name,
        })),
      });
    }
    const correct = async (rows: MeetingRow['attendance'], data: Prisma.MeetingAttendanceUpdateManyMutationInput) => {
      if (!rows.length) return;
      await tx.meetingAttendance.updateMany({
        where: { meetingId: item.id, name: { in: rows.map((row) => row.name) } },
        data: { method: 'committee', recordedBy: actor.name, at: new Date(), ...data },
      });
    };
    await correct(item.attendance.filter((row) => row.status !== 'Attended' && listed.has(row.name)), { status: 'Attended' });
    await correct(item.attendance.filter((row) => row.status === 'Attended' && !listed.has(row.name)), {
      status: 'Absent',
      inAt: null,
      outAt: null,
      inBy: '',
      outBy: '',
    });
  }
}
