import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextRef, type Db, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, kigaliToday, toDay } from '../common/dates.js';
import type { Meeting, MeetingAttendance, MeetingInvitee, Prisma } from '../generated/prisma/client.js';
import { MEETING_READ_KEYS, MeetingAccessService, type MeetingViewer } from './meeting-access.service.js';
import { MeetingNoticesService } from './meeting-notices.service.js';
import {
  answerDeadlineOf,
  EDITED_BY,
  kindOf,
  kindProblems,
  quorumNeeded,
  timetable,
  type AgendaItem,
  type InviteAudience,
} from './meeting-rules.js';
import { meetingTimes, zoneLabel } from './meeting-time.js';
import { readsMinutes } from './minutes-rules.js';
import { RosterService } from './roster.service.js';
import type { MeetingDto, MeetingReportDto, SaveMeetingDto } from './dto/meeting.dto.js';

const MODULE = 'Governance';
export const WITH_PEOPLE = {
  invitees: { orderBy: { id: 'asc' as const } },
  attendance: { orderBy: { id: 'asc' as const } },
};
export type MeetingRow = Meeting & { invitees: MeetingInvitee[]; attendance: MeetingAttendance[] };
/** An invitee who has not answered (yet, or again after a new date). */
export const NO_ANSWER = { response: 'Pending', reason: '', respondedAt: null };
const EDITOR_KEYS = [...new Set(Object.values(EDITED_BY).map((rule) => rule!.permission))];

type Response = 'Pending' | 'Accepted' | 'Declined';

/** The meetings: who sees which, what the Secretary and the Chairperson write in them, and their report. */
@Injectable()
export class MeetingsService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly roster: RosterService,
    private readonly access: MeetingAccessService,
    private readonly notices: MeetingNoticesService,
  ) {}

  /** The meeting as the API sends it; without `viewer`, with every decline reason (organisers). */
  toDto(row: MeetingRow, viewer?: MeetingViewer): MeetingDto {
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
      agendaItems: timetable(row.time, row.agendaItems as AgendaItem[]),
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
      inviteAudience: row.inviteAudience,
      inviteMembers: row.inviteMembers,
      invitationsSentBy: row.invitationsSentBy,
      invitationsSentAt: iso(row.invitationsSentAt),
      present: row.present,
      attendance: row.attendance
        .filter((entry) => entry.inAt)
        .map((entry) => ({ name: entry.name, inAt: iso(entry.inAt), outAt: iso(entry.outAt), inBy: entry.inBy, outBy: entry.outBy })),
      attendanceVerifiedBy: row.attendanceVerifiedBy,
      quorum: row.quorum as MeetingDto['quorum'],
      quorumValidatedBy: row.quorumValidatedBy,
      quorumNeeded: quorumNeeded(row.quorumRule, row.invitees.length),
      statusReason: row.statusReason,
      submittedAt: iso(row.submittedAt),
      revertReason: row.revertReason,
      publishedAt: iso(row.publishedAt),
      answerDeadline: iso(row.answerDeadline),
      startedAt: iso(row.startedAt),
      heldAt: iso(row.heldAt),
    };
  }

  async list(): Promise<MeetingDto[]> {
    const actor = await this.actors.authorize(...MEETING_READ_KEYS);
    const [viewer, where] = await Promise.all([this.access.viewer(actor), this.access.where(actor)]);
    const rows = await this.db.meeting.findMany({ where, include: WITH_PEOPLE, orderBy: { date: 'desc' } });
    return rows.map((row) => this.toDto(row, viewer));
  }

  /** The groups a meeting may invite, with their people. */
  async audiences() {
    const actor = await this.actors.authorize('governance.meeting.schedule', 'governance.meeting.update', 'governance.meeting.invite');
    return this.roster.audiences(actor.cooperativeId);
  }

  async create(input: SaveMeetingDto) {
    const actor = await this.actors.authorize('governance.meeting.schedule');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can schedule its meetings.');
    assertFields({ ...this.pastDate(input.date), ...kindProblems(input) });
    return this.db.$transaction(async (tx) => {
      const content = await this.content(tx, actor.cooperativeId, input);
      const id = await nextRef(tx, kindOf(input.type).prefix, { year: Number(input.date.slice(0, 4)) });
      const row = await tx.meeting.create({ data: { ...created(actor, id), ...content, status: 'Draft' }, include: WITH_PEOPLE });
      await this.log(tx, actor, row, `Created the meeting ${row.id}: ${row.title}`, `${this.when(row)} at ${row.venue} · quorum ${row.quorumRule}${capacity(actor)}`);
      return { message: 'Meeting saved as a draft. Send it to the Chairperson when it is ready.', meeting: this.toDto(row) };
    });
  }

  /**
   * The Secretary changes a meeting while preparing it; the Chairperson while
   * confirming it and once it is published. A change after publishing tells
   * every invitee; a new date or time asks them to answer again.
   */
  async update(id: string, input: SaveMeetingDto) {
    const reader = await this.actors.authorize(...EDITOR_KEYS);
    const { published, ...result } = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, reader, id);
      const rule = EDITED_BY[item.status];
      if (!rule) throw RuleException.conflict('The meeting can no longer be changed.');
      if (!(await this.actors.can(rule.permission))) throw RuleException.forbidden(rule.refusal);
      const actor = await this.actors.authorize(rule.permission);

      const published = Boolean(item.invitationsSentAt);
      const redated = input.date !== day(item.date);
      // A postponed assembly may already be out of its month: its date is checked only when it changes.
      const problems = kindProblems(input);
      if (!redated && input.type === item.type) delete problems['date'];
      assertFields({
        ...problems,
        ...(redated ? this.pastDate(input.date) : {}),
        ...(published && kindOf(input.type).reach !== kindOf(item.type).reach
          ? { type: 'The type decides who is invited, and the invitations are sent. Cancel this meeting and create another.' }
          : {}),
      });
      const { inviteAudience, inviteMembers, answerDeadline, ...content } = await this.content(tx, item.cooperativeId, input);
      const moved = published && (redated || item.time !== input.time || item.endTime !== input.endTime || item.timeZone !== input.timeZone);
      if (moved) await tx.meetingInvitee.updateMany({ where: { meetingId: id }, data: NO_ANSWER });
      const row = await tx.meeting.update({
        where: { id },
        data: {
          ...content,
          // Who is invited is fixed once the invitations are sent.
          ...(published ? {} : { inviteAudience, inviteMembers }),
          answerDeadline: answerDeadline ?? (moved ? answerDeadlineOf(content) : item.answerDeadline),
          ...(moved ? { remindedAt: null } : {}),
          ...touched(actor),
        },
        include: WITH_PEOPLE,
      });
      if (published) {
        const names = row.invitees.map((invitee) => invitee.name);
        const detail = `${this.when(row)}, ${row.venue}.${moved ? ' The date or time changed: please answer again.' : ''}`;
        await this.notices.tell(tx, row, names, `Changed: ${row.title}`, detail, { except: actor.name });
      }
      await this.log(
        tx,
        actor,
        row,
        `Updated the meeting ${row.id}: ${row.title}`,
        `${this.when(row)} at ${row.venue} · quorum ${row.quorumRule}${moved ? ' · invitees asked to answer again' : ''}${capacity(actor)}`,
      );
      return {
        message: moved
          ? 'Meeting updated. Every invitee was told and asked to answer again.'
          : published
            ? 'Meeting updated. Invitees were sent the change.'
            : 'Meeting saved.',
        meeting: this.toDto(row),
        published,
      };
    });
    if (published) this.notices.email(result.meeting, 'updated');
    return result;
  }

  /**
   * The meeting report (spec §13): identification and scheduled times,
   * chairperson and minute taker, agenda, invitation answers apart from
   * actual attendance, quorum, and the validated minutes the reader may see
   * (summary, resolutions, follow-up with responsible people and due dates).
   * Decline reasons are never in it.
   */
  async report(id: string): Promise<MeetingReportDto> {
    const actor = await this.actors.authorize(...MEETING_READ_KEYS);
    const item = await this.db.meeting.findUnique({
      where: { id },
      include: { ...WITH_PEOPLE, minutes: { include: { actionItems: { orderBy: { position: 'asc' } } } } },
    });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Meeting not found.');
    await this.assertVisible(actor, id);
    const [cooperative, { officer }] = await Promise.all([
      this.db.cooperative.findUnique({ where: { id: item.cooperativeId }, select: { name: true } }),
      this.access.viewer(actor),
    ]);
    const records = new Map(item.attendance.map((record) => [record.name, record]));
    const present = new Set(item.present);
    const held = item.status === 'Completed' || Boolean(item.attendanceVerifiedBy);
    const list = item.invitees.map((invitee) => {
      const record = records.get(invitee.name);
      const times = { inAt: iso(record?.inAt), outAt: iso(record?.outAt) };
      if (present.has(invitee.name)) {
        const own = record?.status === 'Attended' ? record : undefined;
        return { name: invitee.name, status: 'Attended' as const, method: own?.method === 'web' ? ('web' as const) : ('committee' as const), at: iso(own?.at), ...times };
      }
      const status = invitee.response === 'Declined' ? ('Excused' as const) : held ? ('Absent' as const) : ('Not checked in' as const);
      return { name: invitee.name, status, method: record ? (record.method as 'web' | 'committee') : ('' as const), at: '', ...times };
    });
    const count = (status: string) => list.filter((entry) => entry.status === status).length;
    const answers = (response: Response) => item.invitees.filter((invitee) => invitee.response === response).length;
    const { minutes } = item;
    const published = minutes && readsMinutes({ ...minutes, meeting: item }, actor, officer) ? minutes : null;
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

  // ── For the steps, the invitations and the attendance ────────────────

  async find(tx: Tx, actor: Actor, id: string): Promise<MeetingRow> {
    await lockRow(tx, 'Meeting', id);
    const item = await tx.meeting.findUnique({ where: { id }, include: WITH_PEOPLE });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Meeting not found.');
    return item;
  }

  /** 403 for a meeting the person was not invited to (or that is not published yet). */
  async assertVisible(actor: Actor, id: string) {
    const seen = await this.db.meeting.count({ where: { AND: [{ id }, await this.access.where(actor)] } });
    if (!seen) throw RuleException.forbidden('Only the people invited to this meeting see it, once it is published.');
  }

  /**
   * The people chosen for a meeting, by name. Everyone must be an active
   * person of the cooperative, and a Board meeting only takes Board members.
   */
  async chosen(db: Db, item: { type: string; cooperativeId: string }, audience: InviteAudience | '', values: string[], field: string): Promise<string[]> {
    if (audience !== 'Specific members') return [];
    const { names, unknown } = await this.roster.resolve(item.cooperativeId, values, db);
    if (unknown.length) {
      throw new RuleException(`Not active people of the cooperative: ${unknown.join(', ')}.`, { [field]: `Not found: ${unknown.join(', ')}.` });
    }
    if (kindOf(item.type).reach !== 'board') return names;
    const { board } = await this.roster.people(item.cooperativeId, db);
    const others = names.filter((name) => !board.includes(name));
    if (others.length) throw new RuleException('A Board meeting invites Board members only.', { [field]: `Not on the Board: ${others.join(', ')}.` });
    return names;
  }

  when(row: Pick<Meeting, 'date' | 'time' | 'endTime' | 'timeZone'>) {
    return `${day(row.date)} ${row.time}${row.endTime ? `–${row.endTime}` : ''} (${zoneLabel(row.timeZone)})`;
  }

  log(tx: Tx, actor: Actor, row: Pick<Meeting, 'id' | 'cooperativeId'>, action: string, detail: string) {
    return this.audit.log(actor, { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, detail }, tx);
  }

  /** What the form says, checked and as it is stored. */
  private async content(db: Db, cooperativeId: string, input: SaveMeetingDto) {
    const { agendaItems, inviteMembers, answerDeadline, quorumRule, ...fields } = input;
    await this.checkPeople(cooperativeId, input, db);
    const kind = kindOf(input.type);
    const deadline = answerDeadline ? new Date(answerDeadline) : null;
    if (deadline && deadline > meetingTimes(input).start) assertFields({ answerDeadline: 'Close the answers before the meeting starts.' });
    return {
      ...fields,
      date: toDay(input.date),
      // With a timed agenda, the list is its topics (breaks and lunch left out).
      agenda: agendaItems.length ? agendaItems.filter((item) => item.kind === 'topic').map((item) => item.title) : input.agenda,
      agendaItems: agendaItems as Prisma.InputJsonValue,
      quorumRule: kind.fixedQuorum ? kind.quorum : (quorumRule ?? kind.quorum),
      inviteMembers: await this.chosen(db, { type: input.type, cooperativeId }, input.inviteAudience, inviteMembers, 'inviteMembers'),
      answerDeadline: deadline,
    };
  }

  /** The chairperson and the minute taker must be people of the cooperative. */
  private async checkPeople(cooperativeId: string, input: SaveMeetingDto, db: Db) {
    if (!input.chairperson && !input.minuteTaker) return;
    const people = new Set(await this.roster.roster(cooperativeId, { withStaff: true }, db));
    const missing = (name: string) => Boolean(name) && !people.has(name);
    assertFields({
      ...(missing(input.chairperson) ? { chairperson: 'Choose a person of the cooperative.' } : {}),
      ...(missing(input.minuteTaker) ? { minuteTaker: 'Choose a person of the cooperative.' } : {}),
    });
  }

  private pastDate(date: string): Record<string, string> {
    return date < kigaliToday() ? { date: 'Choose a date from today on.' } : {};
  }
}
