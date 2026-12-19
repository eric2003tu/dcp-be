import { HttpStatus, Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { actsOn } from '../common/actor.js';
import { iso } from '../common/dates.js';
import { touched } from '../common/meta.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import { nextRef } from '../database/tx.js';
import type { MeetingAttendance, MeetingResponseChange } from '../generated/prisma/client.js';
import { MemberIdService } from '../membership/member-id.service.js';
import { MeetingAccessService } from './meeting-access.service.js';
import { hashToken, MeetingNoticesService } from './meeting-notices.service.js';
import { REMIND_BEFORE_MS } from './meeting-rules.js';
import { localTime, meetingTimes } from './meeting-time.js';
import { MeetingsService, WITH_PEOPLE } from './meetings.service.js';
import type { MyResponseDto, RespondInvitationDto } from './dto/meeting.dto.js';

type Response = 'Pending' | 'Accepted' | 'Declined';
const INVITEE_KEYS = ['governance.invitation.accept', 'governance.invitation.decline'];

/** Why a meeting no longer takes answers or check-ins, by its status. */
export function closedBecause(status: string) {
  switch (status) {
    case 'Postponed':
      return 'The meeting is postponed. You can respond again once it has a new date.';
    case 'Cancelled':
      return 'The meeting was cancelled.';
    case 'In progress':
      return 'The meeting has started; responses are closed.';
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

/** The invitee's side of a meeting: the emailed link, the answer and its history. */
@Injectable()
export class MeetingInvitationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly meetings: MeetingsService,
    private readonly access: MeetingAccessService,
    private readonly notices: MeetingNoticesService,
    private readonly memberIds: MemberIdService,
  ) {}

  /**
   * An invitee accepts or declines, or changes their answer, until the answer
   * deadline (server time, meeting time zone). An answer sent with a member
   * ID confirmation (`verificationToken`) records it; a forged or expired one
   * is refused. Every answer is kept in the response history and gets a
   * receipt; sending the same answer again records nothing new. Everyone
   * invited answers, the Chairperson who published the meeting too.
   */
  async respond(id: string, input: RespondInvitationDto, now = new Date()) {
    const actor = await this.actors.authorize(input.response === 'Accepted' ? 'governance.invitation.accept' : 'governance.invitation.decline');
    if (input.response === 'Declined' && input.reason.length < 3) {
      throw new RuleException('Give a reason for declining.', { reason: 'Required when declining.' });
    }
    const viewer = await this.access.viewer(actor);
    return this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      const invitee = item.invitees.find((entry) => entry.name === actor.name);
      if (!invitee) throw RuleException.forbidden('Only the invited person answers, and only for themself.');
      if (item.status !== 'Scheduled') throw RuleException.conflict(closedBecause(item.status));
      if (now >= meetingTimes(item).start) throw RuleException.conflict('The meeting has started; responses are closed.');
      if (item.answerDeadline && now > item.answerDeadline) {
        throw RuleException.conflict(`The answer deadline has passed (${localTime(item.answerDeadline, item.timeZone)}).`);
      }
      const memberIdConfirmed = await this.memberIds.confirmed(actor, input.verificationToken);

      const reason = input.response === 'Declined' ? input.reason : '';
      if (invitee.response === input.response && invitee.reason === reason) {
        const last = await tx.meetingResponseChange.findFirst({ where: { meetingId: id, name: actor.name }, orderBy: { at: 'desc' } });
        if (last?.to === input.response) {
          return { message: 'Your answer was already recorded.', meeting: this.meetings.toDto(item, viewer), receipt: receiptOf(last) };
        }
      }
      await tx.meetingInvitee.update({ where: { id: invitee.id }, data: { response: input.response, reason, respondedAt: now } });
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
      const row = await tx.meeting.update({ where: { id }, data: touched(actor), include: WITH_PEOPLE });
      await this.meetings.log(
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
        meeting: this.meetings.toDto(row, viewer),
        receipt: receiptOf(change),
      };
    });
  }

  /** The signed-in invitee's answer, every change of it, and their attendance. */
  async myResponse(id: string): Promise<MyResponseDto> {
    const actor = await this.actors.authorize('governance.invitation.view', ...INVITEE_KEYS);
    const item = await this.db.meeting.findUnique({ where: { id }, include: WITH_PEOPLE });
    if (!item || !actsOn(actor, item.cooperativeId) || !item.invitationsSentAt) throw RuleException.notFound('Meeting not found.');
    const invitee = item.invitees.find((entry) => entry.name === actor.name);
    if (!invitee) throw RuleException.notFound('You are not invited to this meeting.');
    const changes = await this.db.meetingResponseChange.findMany({ where: { meetingId: id, name: actor.name }, orderBy: { at: 'asc' } });
    const attendance = item.attendance.find((entry) => entry.name === actor.name);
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
   * Opens an emailed invitation link: the meeting it was sent for, if the
   * link belongs to the signed-in person and has not expired. A link of
   * someone else answers as if it did not exist.
   */
  async openInvitation(token: string, now = new Date()) {
    const actor = await this.actors.authorize('governance.invitation.view', 'governance.meeting.view');
    const link = await this.db.meetingInvitationLink.findUnique({
      where: { tokenHash: hashToken(token) },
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

  /** Reminds, once per date, the invitees without an answer a day before the deadline. Returns how many meetings. */
  async remindDue(now = new Date()): Promise<number> {
    const due = await this.db.meeting.findMany({
      where: { status: 'Scheduled', remindedAt: null, answerDeadline: { gt: now, lte: new Date(now.getTime() + REMIND_BEFORE_MS) } },
      include: WITH_PEOPLE,
    });
    let reminded = 0;
    for (const meeting of due) {
      const names = meeting.invitees.filter((invitee) => invitee.response === 'Pending').map((invitee) => invitee.name);
      const claimed = await this.db.$transaction(async (tx) => {
        // Another instance may run the same tick: only one claims the meeting.
        const { count } = await tx.meeting.updateMany({ where: { id: meeting.id, remindedAt: null, status: 'Scheduled' }, data: { remindedAt: now } });
        if (count) {
          await this.notices.tell(tx, meeting, names, `Please answer: ${meeting.title}`, `Say whether you will come before ${localTime(meeting.answerDeadline!, meeting.timeZone)}.`);
        }
        return count > 0;
      });
      if (!claimed || !names.length) continue;
      this.notices.email(this.meetings.toDto(meeting), 'reminder', { names });
      reminded++;
    }
    return reminded;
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
}
