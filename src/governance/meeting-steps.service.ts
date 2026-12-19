import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { capacity, type Actor } from '../common/actor.js';
import { day, kigaliToday, toDay } from '../common/dates.js';
import { touched } from '../common/meta.js';
import { RuleException } from '../common/rule.exception.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Tx } from '../database/tx.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MeetingNoticesService } from './meeting-notices.service.js';
import { answerDeadlineOf, END_OF_MEETING, inviteesOf, kindProblems, startsFrom, type MeetingStepName } from './meeting-rules.js';
import { MeetingsService, NO_ANSWER, WITH_PEOPLE, type MeetingRow } from './meetings.service.js';
import { RosterService } from './roster.service.js';
import type { InviteDto, MeetingDto, ResumeMeetingDto } from './dto/meeting.dto.js';

type Outcome = {
  data: Prisma.MeetingUpdateInput;
  action: string;
  detail?: string;
  message: string;
};

/** Sends the emails of a step, once it is saved. */
type Later = (meeting: MeetingDto) => void;

/**
 * The workflow of a meeting (owner, 2026-12-09): the Secretary sends it to
 * the Chairperson, who publishes it (the invitations go out) or sends it
 * back, then postpones, cancels, starts it and marks it held. Every step is
 * in the audit log with its reason, and the people concerned are told.
 */
@Injectable()
export class MeetingStepsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly meetings: MeetingsService,
    private readonly roster: RosterService,
    private readonly notices: MeetingNoticesService,
  ) {}

  send(id: string) {
    return this.step(id, 'send', 'governance.meeting.schedule', async (tx, actor, item) => {
      if (!item.agenda.length) throw new RuleException('Add the agenda before sending the meeting to the Chairperson.', { agenda: 'Add at least one agenda item.' });
      this.checkStillAhead(item);
      const email = await this.notices.next(
        tx,
        actor,
        item,
        'governance.meeting.invite',
        `Meeting to confirm and publish: ${item.title}`,
        `${actor.name} prepared the meeting of ${this.meetings.when(item)}. Publish it to invite people, or send it back with your reason.`,
      );
      return [
        {
          data: { status: 'Pending', submittedBy: actor.name, submittedAt: new Date(), revertReason: '' },
          action: 'Sent the meeting to the Chairperson',
          message: 'Sent to the Chairperson, who confirms it and publishes it to the invitees.',
        },
        email,
      ];
    });
  }

  /** Publishes it: the server sets who is invited from the kind of meeting, and the invitations go out. */
  publish(id: string, invite?: InviteDto) {
    return this.step(id, 'publish', 'governance.meeting.invite', async (tx, actor, item) => {
      this.checkStillAhead(item);
      const asked = await this.audience(tx, item, invite);
      const names = await this.invitees(tx, { ...item, ...asked });
      await tx.meetingInvitee.deleteMany({ where: { meetingId: id } });
      await tx.meetingInvitee.createMany({ data: names.map((name) => ({ meetingId: id, name })) });
      const now = new Date();
      const deadline = item.answerDeadline && item.answerDeadline > now ? item.answerDeadline : answerDeadlineOf(item, now);
      await this.notices.tell(tx, item, names, `You are invited: ${item.title}`, `${this.meetings.when(item)}, ${item.venue}. Say whether you will come.`, { except: actor.name });
      return [
        {
          data: {
            ...asked,
            status: 'Scheduled',
            invitationsSentBy: actor.name,
            invitationsSentAt: now,
            publishedAt: now,
            answerDeadline: deadline,
            remindedAt: null,
          },
          action: 'Approved and published the meeting',
          detail: `${names.length} invited`,
          message: `Published. ${names.length} ${names.length === 1 ? 'person was' : 'people were'} invited.`,
        },
        (meeting) => this.notices.email(meeting, 'invited'),
      ];
    });
  }

  /**
   * `POST /:id/invitations`: publishes a meeting that waits for the
   * Chairperson; once published, invites only the people not invited yet.
   */
  async invite(id: string, input: InviteDto) {
    const current = await this.db.meeting.findUnique({ where: { id }, select: { status: true } });
    if (current?.status !== 'Scheduled') return this.publish(id, input);
    return this.step(id, 'invite', 'governance.meeting.invite', async (tx, actor, item) => {
      this.checkStillAhead(item);
      const known = new Set(item.invitees.map((invitee) => invitee.name));
      const added = (await this.invitees(tx, { ...item, ...(await this.audience(tx, item, input)) })).filter((name) => !known.has(name));
      if (added.length) await tx.meetingInvitee.createMany({ data: added.map((name) => ({ meetingId: id, name })) });
      await this.notices.tell(tx, item, added, `You are invited: ${item.title}`, `${this.meetings.when(item)}, ${item.venue}. Say whether you will come.`, { except: actor.name });
      return [
        {
          data: {},
          action: 'Invited more people',
          detail: added.length ? added.join(', ') : 'Everyone was already invited',
          message: added.length ? `${added.length} more ${added.length === 1 ? 'member was' : 'members were'} invited.` : 'Everyone is already invited.',
        },
        (meeting) => added.length && this.notices.email(meeting, 'invited', { names: added }),
      ];
    });
  }

  revert(id: string, reason: string) {
    return this.step(id, 'revert', 'governance.meeting.invite', async (tx, actor, item) => {
      await this.tellSecretary(tx, actor, item, `Meeting sent back: ${item.title}`, `Reason: ${reason}`);
      return [
        {
          data: { status: 'Reverted', revertReason: reason, statusReason: reason },
          action: 'Sent the meeting back to the Secretary',
          detail: `Reason: ${reason}`,
          message: 'Sent back to the Secretary with your reason.',
        },
      ];
    });
  }

  postpone(id: string, reason: string) {
    return this.step(id, 'postpone', 'governance.meeting.postpone', async (tx, actor, item) => {
      await this.tellInvitees(tx, actor, item, `Postponed: ${item.title}`, `Reason: ${reason}. You are told the new date once it is set.`);
      return [
        { data: { status: 'Postponed', statusReason: reason }, action: 'Postponed the meeting', detail: `Reason: ${reason}`, message: 'Postponed. Invitees were told the reason.' },
        (meeting) => this.notices.email(meeting, 'postponed', { reason }),
      ];
    });
  }

  resume(id: string, input: ResumeMeetingDto) {
    if (input.date < kigaliToday()) throw new RuleException('Choose a new date from today on.', { date: 'Pick a future date.' });
    return this.step(id, 'resume', 'governance.meeting.resume', async (tx, actor, item) => {
      const time = input.time || item.time;
      if (item.endTime && item.endTime <= time) {
        throw new RuleException('The new start is after the end time. Edit the meeting to change its end time.', { time: 'Start before the end time.' });
      }
      const moved = { ...item, date: toDay(input.date), time };
      await tx.meetingInvitee.updateMany({ where: { meetingId: id }, data: NO_ANSWER });
      await this.tellInvitees(tx, actor, item, `New date: ${item.title}`, `${this.meetings.when(moved)}, ${item.venue}. Please answer again.`);
      return [
        {
          data: { status: 'Scheduled', date: moved.date, time, statusReason: '', answerDeadline: answerDeadlineOf(moved), remindedAt: null },
          action: 'Resumed the meeting',
          // A date out of the month of the law stays valid after a postponement.
          detail: `New date ${this.meetings.when(moved)}${kindProblems({ type: item.type, date: input.date })['date'] ? ' · outside its usual month after the postponement' : ''}`,
          message: 'New date set. Invitees were asked to answer again.',
        },
        (meeting) => this.notices.email(meeting, 'resumed'),
      ];
    });
  }

  cancel(id: string, reason: string) {
    return this.step(id, 'cancel', 'governance.meeting.update', async (tx, actor, item) => {
      const published = Boolean(item.invitationsSentAt);
      if (published) await this.tellInvitees(tx, actor, item, `Cancelled: ${item.title}`, `Reason: ${reason}`);
      else await this.tellSecretary(tx, actor, item, `Cancelled: ${item.title}`, `Reason: ${reason}`);
      return [
        {
          data: { status: 'Cancelled', statusReason: reason },
          action: 'Cancelled the meeting',
          detail: `Reason: ${reason}`,
          message: published ? 'Cancelled. Invitees were told the reason.' : 'Cancelled. Nobody had been invited yet.',
        },
        (meeting) => published && this.notices.email(meeting, 'cancelled', { reason }),
      ];
    });
  }

  start(id: string) {
    return this.step(id, 'start', 'governance.meeting.update', async (_tx, _actor, item) => {
      if (day(item.date) > kigaliToday()) throw RuleException.conflict(`The meeting is on ${day(item.date)}. Start it that day.`);
      return [{ data: { status: 'In progress', startedAt: new Date() }, action: 'Started the meeting', message: 'The meeting has started.' }];
    });
  }

  /** Marks it held: whoever is still inside leaves with the end of the meeting. */
  held(id: string) {
    return this.step(id, 'held', 'governance.meeting.update', async (tx, actor, item) => {
      const heldAt = new Date();
      await tx.meetingAttendance.updateMany({
        where: { meetingId: id, inAt: { not: null }, outAt: null },
        data: { outAt: heldAt, outBy: END_OF_MEETING },
      });
      const told = await this.tellSecretary(tx, actor, item, `Take the minutes: ${item.title}`, 'The Chairperson marked the meeting held. Record its minutes and resolutions.');
      const committee = item.attendanceVerifiedBy
        ? undefined
        : await this.notices.next(tx, actor, item, 'governance.attendee.verify', `Verify the attendance: ${item.title}`, `${item.present.length} of ${item.invitees.length} people are recorded present.`, '/attendance');
      return [
        { data: { status: 'Completed', heldAt }, action: 'Marked the meeting held', message: 'Marked held. The Secretary can now take the minutes.' },
        () => {
          told();
          committee?.();
        },
      ];
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async step(
    id: string,
    name: MeetingStepName,
    permission: string,
    work: (tx: Tx, actor: Actor, item: MeetingRow) => Promise<[Outcome, Later?]>,
  ) {
    const actor = await this.actors.authorize(permission);
    const { later, ...result } = await this.db.$transaction(async (tx) => {
      const item = await this.meetings.find(tx, actor, id);
      if (!startsFrom(name, item.status)) {
        throw RuleException.conflict(
          name === 'publish' && (item.status === 'Draft' || item.status === 'Reverted')
            ? 'The Secretary sends the meeting to the Chairperson first.'
            : `This step is not possible while the meeting is “${item.status}”.`,
        );
      }
      const [outcome, later] = await work(tx, actor, item);
      const row = await tx.meeting.update({ where: { id }, data: { ...outcome.data, ...touched(actor) }, include: WITH_PEOPLE });
      await this.meetings.log(tx, actor, row, `${outcome.action}: ${row.title}`, `${outcome.detail ?? this.meetings.when(row)}${capacity(actor)}`);
      return { message: outcome.message, meeting: this.meetings.toDto(row), later };
    });
    later?.(result.meeting);
    return result;
  }

  /** The audience a body asks for, with the people resolved; nothing when it leaves the meeting's own. */
  private async audience(tx: Tx, item: MeetingRow, invite: InviteDto) {
    if (!invite) return {};
    return { inviteAudience: invite.audience, inviteMembers: await this.meetings.chosen(tx, item, invite.audience, invite.memberIds, 'memberIds') };
  }

  private async invitees(tx: Tx, item: Pick<MeetingRow, 'type' | 'cooperativeId' | 'inviteAudience' | 'inviteMembers'>) {
    const names = inviteesOf(item, await this.roster.people(item.cooperativeId, tx));
    if (!names.length) throw RuleException.conflict('Nobody of this group has an active account or membership, so there is nobody to invite.');
    return names;
  }

  private checkStillAhead(item: MeetingRow) {
    if (day(item.date) < kigaliToday()) throw new RuleException('The meeting date has passed. Change the date first.', { date: 'Choose a date from today on.' });
  }

  private tellInvitees(tx: Tx, actor: Actor, item: MeetingRow, title: string, detail: string) {
    return this.notices.tell(tx, item, item.invitees.map((invitee) => invitee.name), title, detail, { except: actor.name });
  }

  private tellSecretary(tx: Tx, actor: Actor, item: MeetingRow, title: string, detail: string) {
    return this.notices.next(tx, actor, item, 'governance.meeting.schedule', title, detail);
  }
}
