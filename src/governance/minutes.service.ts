import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AuditService } from '../audit/audit.service.js';
import { FilesService } from '../files/files.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { assertFields, RuleException } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, iso, toDay } from '../common/dates.js';
import type { Meeting, MeetingInvitee, Minutes, MinutesActionItem, MinutesRequest, Prisma } from '../generated/prisma/client.js';
import { meetingPage } from './meeting-notices.service.js';
import { minutesPdf } from './minutes-pdf.js';
import {
  audienceFor,
  contentProblems,
  MAX_RECIPIENTS,
  minutesVisibleTo,
  readsMinutes,
  recipientsOf,
  resolutionsOf,
  type Apology,
  type Discussion,
  type Resolution,
} from './minutes-rules.js';
import { RosterService } from './roster.service.js';
import type {
  AnswerMinutesRequestDto,
  EmailMinutesDto,
  MinutesDecisionDto,
  MinutesDto,
  SaveMinutesDto,
  ShareMinutesDto,
  UpdateMinutesDto,
} from './dto/minutes.dto.js';

const MODULE = 'Governance';
const PREPARE_KEYS = ['governance.minutes.take', 'governance.minutes.review', 'governance.minutes.validate'];
/** Who changes every task; its owner changes their own. */
const TASK_KEYS = ['governance.minutes.update', 'governance.minutes.take'];
const WITH_ALL = {
  actionItems: { orderBy: { position: 'asc' as const } },
  requests: { orderBy: { id: 'asc' as const } },
  meeting: { include: { invitees: { orderBy: { id: 'asc' as const } } } },
};
export type MinutesRow = Minutes & {
  actionItems: MinutesActionItem[];
  requests: MinutesRequest[];
  meeting: Meeting & { invitees: MeetingInvitee[] };
};

type ActionInput = SaveMinutesDto['actionItems'][number];
/** Who the minutes are sent back to, and who reads them: everything, only their own part, or that they exist. */
type Reader = { name: string; seesRequests: boolean };

const list = <T>(value: unknown) => (Array.isArray(value) ? (value as T[]) : []);
const json = (value: unknown) => value as Prisma.InputJsonValue;
/** "Done" and the older done flag say the same thing. */
const progress = (item: MinutesActionItem) => (item.done ? 'Done' : item.status === 'Done' ? 'Open' : item.status) as MinutesDto['actionItems'][number]['status'];

/**
 * The minutes of a meeting (owner, 2026-12-09): the BOD Secretary takes them
 * once it is held, the Chairperson validates them, and the people who were
 * there read them. An invitee who missed the meeting asks the Secretary.
 */
@Injectable()
export class MinutesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly roster: RosterService,
    private readonly notices: NoticesService,
    private readonly notifier: Notifier,
  ) {}

  toDto(row: MinutesRow, reader?: Reader, designations = new Map<string, string>()): MinutesDto {
    return {
      ...meta(row),
      meetingId: row.meetingId,
      meetingTitle: row.meetingTitle,
      restricted: false,
      reference: row.reference,
      startedAt: iso(row.meeting.startedAt),
      endedAt: iso(row.meeting.heldAt),
      openingRemarks: row.openingRemarks,
      summary: row.summary,
      agendaDiscussions: list<Discussion>(row.agendaDiscussions),
      resolutions: row.resolutions,
      resolutionDetails: resolutionsOf(row),
      actionItems: row.actionItems.map((item) => ({
        id: item.id,
        task: item.task,
        owner: item.owner,
        due: day(item.due),
        status: progress(item),
        agendaItem: item.agendaItem,
        urgent: item.urgent,
        done: item.done,
        doneBy: item.doneBy,
        doneAt: iso(item.doneAt),
      })),
      apologies: list<Apology>(row.apologies),
      attendees: row.meeting.present.map((name) => ({ name, designation: designations.get(`${row.cooperativeId}/${name}`) ?? '' })),
      attachments: row.attachments,
      files: FilesService.refs(row.files),
      audience: row.audience as MinutesDto['audience'],
      status: row.status as MinutesDto['status'],
      takenBy: row.takenBy,
      reviewedBy: row.reviewedBy,
      reviewedAt: iso(row.reviewedAt),
      validatedBy: row.validatedBy,
      validatedAt: iso(row.validatedAt),
      returnReason: row.returnReason,
      sharedWith: row.sharedWith,
      requests: row.requests
        .filter((request) => !reader || reader.seesRequests || request.name === reader.name)
        .map((request) => ({
          name: request.name,
          reason: request.reason,
          at: request.at.toISOString(),
          status: request.status as 'Waiting',
          answeredBy: request.answeredBy,
          answer: request.answer,
        })),
    };
  }

  /**
   * The people who take, review and validate minutes see them all; anyone
   * else the validated ones of meetings they attended or were given. An
   * invitee who was absent only learns that the minutes exist, to ask for them.
   */
  async list(): Promise<MinutesDto[]> {
    const actor = await this.actors.authorize('governance.minutes.view', ...PREPARE_KEYS);
    const [prepares, seesRequests] = await Promise.all([this.prepares(), this.actors.can('governance.minutes.take')]);
    const rows = await this.db.minutes.findMany({
      where: { ...scopeWhere(actor.scope), ...(prepares ? {} : { status: 'Validated' }) },
      include: WITH_ALL,
      orderBy: { updatedAt: 'desc' },
    });
    const readable = new Set(rows.filter((row) => readsMinutes(row, actor, prepares)));
    const shown = rows.filter((row) => readable.has(row) || (row.status === 'Validated' && this.invited(row, actor.name)));
    const names = [...new Set([...readable].flatMap((row) => row.meeting.present))];
    const designations = await this.roster.designations(names, [...new Set([...readable].map((row) => row.cooperativeId))]);
    const reader = { name: actor.name, seesRequests };
    return shown.map((row) => (readable.has(row) ? this.toDto(row, reader, designations) : this.restricted(row, reader)));
  }

  async create(input: SaveMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.take');
    if (!actor.cooperativeId) throw RuleException.forbidden('Only people of a cooperative can record its minutes.');
    return this.db.$transaction(async (tx) => {
      const meeting = await this.meeting(tx, actor, input.meetingId);
      if (await tx.minutes.findUnique({ where: { meetingId: meeting.id }, select: { id: true } })) {
        throw RuleException.conflict('Minutes for this meeting already exist. Open them to update.');
      }
      const resolutions = this.resolutions(input.resolutions);
      this.check({ ...input, resolutions }, meeting);
      const files = await this.files.attach(tx, actor, input.files);
      const row = await tx.minutes.create({
        data: {
          ...created(actor, `MIN-${meeting.id}`, meeting.cooperativeId),
          meetingId: meeting.id,
          meetingTitle: meeting.title,
          summary: input.summary,
          resolutions: resolutions.map(({ text }) => text),
          resolutionDetails: json(resolutions),
          agendaDiscussions: json(input.agendaDiscussions),
          apologies: json(input.apologies),
          reference: input.reference,
          openingRemarks: input.openingRemarks,
          files: json(files),
          audience: input.audience || audienceFor(meeting),
          status: input.submit ? 'Pending validation' : 'Draft',
          takenBy: actor.name,
          actionItems: { create: input.actionItems.map((item, position) => ({ ...this.action(actor, item), position })) },
        },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, 'Took the minutes', this.size(row));
      if (input.submit) await this.askValidation(tx, actor, row);
      return { message: input.submit ? 'Minutes sent to the Chairperson for validation.' : 'Minutes saved as a draft.', minutes: this.toDto(row) };
    });
  }

  /** Changes minutes that are not validated yet; what the request leaves out stays as it is. */
  async update(id: string, input: UpdateMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.update', 'governance.minutes.take');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status === 'Validated') throw RuleException.conflict('Validated minutes are final. Record a correction in new minutes.');
      const meeting = input.meetingId && input.meetingId !== item.meetingId ? await this.meeting(tx, actor, input.meetingId) : item.meeting;
      if (meeting.id !== item.meetingId && (await tx.minutes.findUnique({ where: { meetingId: meeting.id }, select: { id: true } }))) {
        throw RuleException.conflict('That meeting already has minutes.');
      }
      const before = resolutionsOf(item);
      const next = {
        summary: input.summary ?? item.summary,
        resolutions: input.resolutions ? this.resolutions(input.resolutions, before) : before,
        agendaDiscussions: input.agendaDiscussions ?? list<Discussion>(item.agendaDiscussions),
        apologies: input.apologies ?? list<Apology>(item.apologies),
        submit: input.submit ?? false,
      };
      this.check(next, meeting);
      if (input.actionItems) await this.saveActions(tx, actor, item, input.actionItems);
      const files = input.files ? await this.files.attach(tx, actor, input.files, FilesService.refs(item.files)) : undefined;
      const row = await tx.minutes.update({
        where: { id },
        data: {
          meetingId: meeting.id,
          meetingTitle: meeting.title,
          summary: next.summary,
          resolutions: next.resolutions.map(({ text }) => text),
          resolutionDetails: json(next.resolutions),
          agendaDiscussions: json(next.agendaDiscussions),
          apologies: json(next.apologies),
          ...(input.reference === undefined ? {} : { reference: input.reference }),
          ...(input.openingRemarks === undefined ? {} : { openingRemarks: input.openingRemarks }),
          ...(files ? { files: json(files) } : {}),
          ...(input.audience === undefined ? {} : { audience: input.audience || audienceFor(meeting) }),
          ...(next.submit ? { status: 'Pending validation', returnReason: '' } : {}),
          ...touched(actor),
        },
        include: WITH_ALL,
      });
      await this.log(tx, actor, row, next.submit ? 'Sent the minutes for validation' : 'Updated the minutes', this.size(row));
      if (next.submit) await this.askValidation(tx, actor, row);
      return { message: next.submit ? 'Minutes sent to the Chairperson for validation.' : 'Minutes saved.', minutes: this.toDto(row) };
    });
  }

  async decide(id: string, input: MinutesDecisionDto) {
    const validate = input.decision === 'validate';
    const actor = await this.actors.authorize(validate ? 'governance.minutes.validate' : 'governance.minutes.review');
    if (!validate && input.reason.length < 5) throw new RuleException('Say what must be corrected.', { reason: 'Required (5 characters or more).' });
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (item.status !== 'Pending validation') throw RuleException.conflict('Only minutes waiting for validation can be validated or returned.');
      if (item.takenBy === actor.name) throw RuleException.forbidden('Somebody else checks the minutes you took.');
      if (validate && !item.resolutions.length) throw new RuleException('Minutes need at least one resolution.');
      const row = await tx.minutes.update({
        where: { id },
        data: validate
          ? { status: 'Validated', validatedBy: actor.name, validatedAt: new Date(), returnReason: '', ...touched(actor) }
          : { status: 'Returned', returnReason: input.reason, reviewedBy: actor.name, reviewedAt: new Date(), ...touched(actor) },
        include: WITH_ALL,
      });
      const { present, invitees } = row.meeting;
      if (validate) {
        await this.tell(tx, row, present, `Minutes published: ${row.meetingTitle}`, `${this.size(row)}. Read them and the follow-up actions.`, actor.name);
        const absent = invitees.map((invitee) => invitee.name).filter((name) => !present.includes(name));
        await this.tell(tx, row, absent, `Minutes available: ${row.meetingTitle}`, 'You missed this meeting. Ask the Secretary if you need its minutes.', actor.name, '/governance/minutes');
      } else {
        await this.tell(tx, row, [row.takenBy], `Minutes to correct: ${row.meetingTitle}`, `Reason: ${input.reason}`, actor.name, '/governance/minutes');
      }
      await this.log(
        tx,
        actor,
        row,
        validate ? 'Validated the minutes; shared with the people who attended' : 'Returned the minutes',
        validate ? `${present.length} attended` : `Reason: ${input.reason}`,
      );
      return {
        message: validate ? 'Validated. The people who attended can now read them.' : 'Returned to the Secretary.',
        minutes: this.toDto(row),
        attended: present,
      };
    });
    const { attended, ...answer } = result;
    if (validate) this.emailPublished(answer.minutes, attended);
    return answer;
  }

  async setActionItemDone(id: string, itemId: string, done: boolean) {
    const actor = await this.actors.authorize('governance.minutes.view', ...TASK_KEYS);
    const keeps = (await Promise.all(TASK_KEYS.map((key) => this.actors.can(key)))).some(Boolean);
    return this.db.$transaction(async (tx) => {
      const minutes = await this.find(tx, actor, id);
      if (!keeps && !readsMinutes(minutes, actor, false)) throw RuleException.notFound('Minutes not found.');
      const item = minutes.actionItems.find((entry) => entry.id === itemId);
      if (!item) throw RuleException.notFound('Action item not found.');
      if (!keeps && item.owner !== actor.name) {
        throw RuleException.forbidden('Only the person responsible, or whoever keeps the minutes, changes this task.');
      }
      await tx.minutesActionItem.update({
        where: { id: itemId },
        data: { done, status: done ? 'Done' : 'Open', doneBy: done ? actor.name : '', doneAt: done ? new Date() : null },
      });
      const row = await tx.minutes.update({ where: { id }, data: touched(actor), include: WITH_ALL });
      await this.log(tx, actor, row, `${done ? 'Completed' : 'Reopened'} action item: ${item.task}`, `Responsible: ${item.owner}`);
      return { message: done ? 'Action item marked done.' : 'Action item reopened.', minutes: this.toDto(row, { name: actor.name, seesRequests: keeps }) };
    });
  }

  // ── After validation ─────────────────────────────────────────────────

  /** The Chair gives the validated minutes to everyone they are for, and tells them. */
  async share(id: string, input: ShareMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.validate');
    if (input.channels.includes('sms')) {
      throw new RuleException('DCS has no SMS provider yet. Share in the app or by email.', { channels: 'SMS is not available yet.' });
    }
    const result = await this.db.$transaction(async (tx) => {
      const item = await this.validated(tx, actor, id, 'Only validated minutes can be shared.');
      const people = await this.roster.people(item.cooperativeId, tx);
      const invited = item.meeting.invitees.map((invitee) => invitee.name);
      const names = [...new Set(item.audience === 'All members' ? people.everyone : [...people.board, ...invited])];
      const row = await tx.minutes.update({
        where: { id },
        data: { sharedWith: [...new Set([...item.sharedWith, ...names.filter((name) => !item.meeting.present.includes(name))])], ...touched(actor) },
        include: WITH_ALL,
      });
      const others = names.filter((name) => name !== actor.name);
      if (input.channels.includes('in-app')) {
        await this.tell(tx, row, others, `Resolutions: ${row.meetingTitle}`, input.message || `${this.size(row)} to read.`, actor.name);
      }
      await this.log(tx, actor, row, `Shared the resolutions with ${row.audience === 'All members' ? 'all members' : 'the Board'}`, `${names.length} people · ${input.channels.join(', ')}${input.message ? ` · “${input.message}”` : ''}${capacity(actor)}`);
      return { message: `Shared with ${names.length} ${names.length === 1 ? 'member' : 'members'}.`, recipients: names.length, others, row };
    });
    const { others, row, ...answer } = result;
    if (input.channels.includes('email')) {
      void this.notifier
        .people(row.cooperativeId, { names: others }, {
          subject: `Resolutions: ${row.meetingTitle}`,
          lines: [...(input.message ? [input.message] : []), `The resolutions of "${row.meetingTitle}" are published (${this.size(row)}).`],
          action: { label: 'Read the minutes', path: meetingPage(row.meetingId, '/minutes') },
        })
        .catch(() => undefined);
    }
    return answer;
  }

  /** Sends the validated minutes as a PDF report to any address, one email each. */
  async email(id: string, input: EmailMinutesDto) {
    const actor = await this.actors.authorize('governance.minutes.take', 'governance.minutes.validate');
    const { to, wrong } = recipientsOf(input.to);
    if (wrong.length) {
      throw RuleException.unprocessable(`Check ${wrong.length === 1 ? 'this address' : 'these addresses'}: ${wrong.join(', ')}.`, { to: `Not an email address: ${wrong.join(', ')}` });
    }
    if (!to.length) throw RuleException.unprocessable('Add at least one email address.', { to: 'Add an email address.' });
    if (to.length > MAX_RECIPIENTS) {
      throw RuleException.unprocessable(`Send to ${MAX_RECIPIENTS} addresses at most at a time.`, { to: `${to.length} addresses: at most ${MAX_RECIPIENTS}.` });
    }
    const refused = to.map((address) => this.notifier.undeliverable(address)).filter((why) => why !== null);
    if (refused.length) throw RuleException.conflict(`The minutes were not sent. ${[...new Set(refused)].join(' ')}`);

    const { row, cooperative } = await this.db.$transaction(async (tx) => {
      const row = await this.validated(tx, actor, id, 'Only validated minutes can be sent.');
      const cooperative = await tx.cooperative.findUnique({ where: { id: row.cooperativeId }, select: { name: true } });
      await this.log(tx, actor, row, `Sent the minutes by email to ${to.join(', ')}`, input.message);
      return { row, cooperative: cooperative?.name ?? '' };
    });
    const designations = await this.roster.designations(row.meeting.present, [row.cooperativeId]);
    const pdf = await minutesPdf({ minutes: this.toDto(row, undefined, designations), meeting: row.meeting, cooperative });
    this.notifier.minutesReport(to, { title: row.meetingTitle, date: day(row.meeting.date), cooperative, by: actor.name, message: input.message, pdf });
    return { message: `The minutes are on their way to ${to.length} ${to.length === 1 ? 'address' : 'addresses'}.` };
  }

  /** An invitee who missed the meeting asks the Secretary for its minutes. */
  async ask(id: string, reason: string) {
    const actor = await this.actors.authorize('governance.minutes.view', 'governance.invitation.view');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      if (!this.invited(item, actor.name)) throw RuleException.forbidden('Only people invited to the meeting may ask for its minutes.');
      if (item.status !== 'Validated') throw RuleException.conflict('These minutes are not validated yet.');
      if (item.meeting.present.includes(actor.name) || item.sharedWith.includes(actor.name)) throw RuleException.conflict('You can already read these minutes.');
      if (item.requests.some((request) => request.name === actor.name && request.status === 'Waiting')) {
        throw RuleException.conflict('Your request is already with the Secretary.');
      }
      await tx.minutesRequest.create({ data: { minutesId: id, name: actor.name, reason } });
      const row = await this.find(tx, actor, id);
      await this.notices.toHolders(tx, row.cooperativeId, 'governance.minutes.take', {
        kind: 'update',
        title: `${actor.name} asks for minutes`,
        detail: `${row.meetingTitle}: “${reason}”`,
        about: id,
        href: '/governance/minutes',
      });
      await this.log(tx, actor, row, 'Asked for the minutes', reason);
      return { message: 'Request sent to the Secretary.', minutes: this.restricted(row, { name: actor.name, seesRequests: false }) };
    });
  }

  /** The Secretary shares the minutes with the person who asked, or refuses with a reason. */
  async answer(id: string, name: string, input: AnswerMinutesRequestDto) {
    const actor = await this.actors.authorize('governance.minutes.take');
    return this.db.$transaction(async (tx) => {
      const item = await this.find(tx, actor, id);
      const asked = item.requests.filter((request) => request.name === name);
      if (!asked.length) throw RuleException.notFound(`${name} did not ask for these minutes.`);
      const request = asked.find((entry) => entry.status === 'Waiting');
      if (!request) throw RuleException.conflict('This request was already answered.');
      const shared = input.decision === 'share';
      await tx.minutesRequest.update({
        where: { id: request.id },
        data: { status: shared ? 'Shared' : 'Refused', answeredBy: actor.name, answeredAt: new Date(), answer: input.answer },
      });
      const row = await tx.minutes.update({
        where: { id },
        data: { ...(shared ? { sharedWith: [...new Set([...item.sharedWith, name])] } : {}), ...touched(actor) },
        include: WITH_ALL,
      });
      await this.tell(
        tx,
        row,
        [name],
        `${shared ? 'Minutes shared with you' : 'Minutes not shared'}: ${row.meetingTitle}`,
        shared ? input.answer || `${actor.name} shared them with you.` : `Reason: ${input.answer}`,
        actor.name,
        shared ? undefined : '/governance/minutes',
      );
      await this.log(tx, actor, row, shared ? `Shared the minutes with ${name}` : `Refused the minutes to ${name}`, input.answer);
      return { message: shared ? `Shared with ${name}.` : `Request of ${name} refused.`, minutes: this.toDto(row) };
    });
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async prepares() {
    return (await Promise.all(PREPARE_KEYS.map((key) => this.actors.can(key)))).some(Boolean);
  }

  private invited(row: MinutesRow, name: string) {
    return row.meeting.invitees.some((invitee) => invitee.name === name);
  }

  /** What an absent invitee sees: that the minutes exist, and their own request. */
  private restricted(row: MinutesRow, reader: Reader): MinutesDto {
    return {
      ...this.toDto(row, reader),
      restricted: true,
      reference: '',
      openingRemarks: '',
      summary: '',
      agendaDiscussions: [],
      resolutions: [],
      resolutionDetails: [],
      actionItems: [],
      apologies: [],
      attendees: [],
      attachments: [],
      files: [],
      sharedWith: [],
    };
  }

  /** The resolutions as stored; one sent as text keeps the details it had. */
  private resolutions(input: SaveMinutesDto['resolutions'], before: Resolution[] = []): Resolution[] {
    return input.map((entry) =>
      typeof entry === 'string'
        ? (before.find(({ text }) => text === entry) ?? { text: entry, decision: 'Adopted', votes: null, agendaItem: '' })
        : { ...entry, votes: entry.votes ?? null },
    );
  }

  private check(
    input: { summary: string; resolutions: Resolution[]; agendaDiscussions: Discussion[]; apologies: Apology[]; submit: boolean },
    meeting: MinutesRow['meeting'],
  ) {
    const discussed = input.agendaDiscussions.some(({ summary }) => summary.length > 0);
    assertFields({
      ...contentProblems(input, meeting),
      ...(!discussed && input.summary.length < 10 ? { summary: 'Summarise the discussion (10 characters or more).' } : {}),
      ...(input.submit && !input.resolutions.length ? { resolutions: 'Record at least one decision before submitting.' } : {}),
    });
  }

  private action(actor: Actor, { due, status = 'Open', agendaItem = '', urgent = false, ...item }: ActionInput) {
    const done = status === 'Done';
    return { ...item, due: toDay(due), status, agendaItem, urgent, done, doneBy: done ? actor.name : '', doneAt: done ? new Date() : null };
  }

  /** Items that stay (same task and owner) keep their progress unless the form says another. */
  private async saveActions(tx: Tx, actor: Actor, item: MinutesRow, input: ActionInput[]) {
    const kept = new Set<string>();
    for (const [position, entry] of input.entries()) {
      const previous = item.actionItems.find((existing) => existing.task === entry.task && existing.owner === entry.owner && !kept.has(existing.id));
      if (!previous) {
        const added = await tx.minutesActionItem.create({ data: { minutesId: item.id, ...this.action(actor, entry), position } });
        kept.add(added.id);
        continue;
      }
      kept.add(previous.id);
      const done = (entry.status ?? progress(previous)) === 'Done';
      await tx.minutesActionItem.update({
        where: { id: previous.id },
        data: {
          due: toDay(entry.due),
          position,
          ...(entry.agendaItem === undefined ? {} : { agendaItem: entry.agendaItem }),
          ...(entry.urgent === undefined ? {} : { urgent: entry.urgent }),
          ...(entry.status === undefined ? {} : { status: entry.status }),
          ...(done === previous.done ? {} : { done, doneBy: done ? actor.name : '', doneAt: done ? new Date() : null }),
        },
      });
    }
    await tx.minutesActionItem.deleteMany({ where: { minutesId: item.id, id: { notIn: [...kept] } } });
  }

  /** A meeting of the Secretary's cooperative that was held: its minutes can be taken. */
  private async meeting(tx: Tx, actor: Actor, meetingId: string) {
    const meeting = await tx.meeting.findUnique({ where: { id: meetingId }, include: WITH_ALL.meeting.include });
    if (!meeting || !actsOn(actor, meeting.cooperativeId)) {
      throw new RuleException('Choose a meeting of your cooperative.', { meetingId: 'Not found.' });
    }
    if (meeting.status !== 'Completed') {
      throw RuleException.conflict('Minutes are taken once the Chairperson marks the meeting held.', { meetingId: 'This meeting is not held yet.' });
    }
    return meeting;
  }

  private async find(tx: Tx, actor: Actor, id: string): Promise<MinutesRow> {
    await lockRow(tx, 'Minutes', id);
    const item = await tx.minutes.findUnique({ where: { id }, include: WITH_ALL });
    if (!item || !actsOn(actor, item.cooperativeId)) throw RuleException.notFound('Minutes not found.');
    return item;
  }

  private async validated(tx: Tx, actor: Actor, id: string, refusal: string) {
    const item = await this.find(tx, actor, id);
    if (item.status !== 'Validated') throw RuleException.conflict(refusal);
    if (!minutesVisibleTo(item.audience, actor.group)) throw RuleException.forbidden('These minutes are for the Board only.');
    return item;
  }

  private askValidation(tx: Tx, actor: Actor, row: MinutesRow) {
    return this.notices.toHolders(
      tx,
      row.cooperativeId,
      'governance.minutes.validate',
      { kind: 'update', title: `Minutes to validate: ${row.meetingTitle}`, detail: `${actor.name} took them: ${this.size(row)}.`, about: row.id, href: '/governance/minutes' },
      { except: actor.name },
    );
  }

  private tell(tx: Tx, row: MinutesRow, names: string[], title: string, detail: string, except: string, href = meetingPage(row.meetingId, '/minutes')) {
    return this.notices.toPeople(tx, row.cooperativeId, names, { kind: 'update', title, detail, about: row.id, href }, { except });
  }

  /** Emails the people who attended that the minutes are published (spec FR-10); never fails the request. */
  private emailPublished(minutes: MinutesDto, attended: string[]) {
    void this.notifier
      .minutesPublished(minutes.cooperativeId, attended, {
        meetingId: minutes.meetingId,
        meetingTitle: minutes.meetingTitle,
        resolutions: minutes.resolutions.length,
      })
      .catch(() => undefined);
  }

  private size(row: Pick<MinutesRow, 'resolutions' | 'actionItems'>) {
    const some = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
    return `${some(row.resolutions.length, 'resolution')}, ${some(row.actionItems.length, 'follow-up action')}`;
  }

  private log(tx: Tx, actor: Actor, row: Pick<MinutesRow, 'id' | 'cooperativeId'>, action: string, detail: string) {
    return this.audit.log(
      actor,
      { action, module: MODULE, recordId: row.id, cooperativeId: row.cooperativeId, ...(detail ? { detail } : {}) },
      tx,
    );
  }
}
