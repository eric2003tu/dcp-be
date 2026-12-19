import { addDays, day } from '../common/dates.js';
import { DEFAULT_TIME_ZONE, instantIn, meetingTimes, zoneLabel } from './meeting-time.js';

/**
 * The rules of a meeting (owner's workflow, 2026-12-09): which kinds there
 * are and what each needs, who may be invited, the steps between statuses,
 * the answer deadline and the attendance register. Pure functions.
 */

export const QUORUM_RULES = ['2/3', '3/4', '1/2'] as const;
export type QuorumRule = (typeof QUORUM_RULES)[number];

/** Who a kind of meeting reaches. `choice`: the Secretary says it. */
type Reach = 'everyone' | 'board' | 'committee' | 'both' | 'choice';

type MeetingKind = {
  quorum: QuorumRule;
  /** Set by the law: nobody chooses another. */
  fixedQuorum?: true;
  /** The month the law sets (1–12). */
  month?: number;
  reach: Reach;
  /** Start of the meeting's reference, e.g. GA-2026-04. */
  prefix: string;
};

export const MEETING_KINDS = {
  'General Assembly of March': { quorum: '2/3', fixedQuorum: true, month: 3, reach: 'everyone', prefix: 'GA' },
  'General Assembly of October': { quorum: '2/3', fixedQuorum: true, month: 10, reach: 'everyone', prefix: 'GA' },
  'Extraordinary General Assembly': { quorum: '3/4', fixedQuorum: true, reach: 'everyone', prefix: 'GA' },
  'Board meeting': { quorum: '1/2', reach: 'board', prefix: 'BM' },
  'Supervisory Committee meeting': { quorum: '1/2', reach: 'committee', prefix: 'SC' },
  'Joint committees meeting': { quorum: '1/2', reach: 'both', prefix: 'JC' },
  'Committee meeting with stakeholders': { quorum: '1/2', reach: 'choice', prefix: 'MT' },
  'Committee meeting with partners': { quorum: '1/2', reach: 'choice', prefix: 'MT' },
  'Other meeting': { quorum: '1/2', reach: 'choice', prefix: 'MT' },
  /** Meetings saved before the two ordinary assemblies had their own types. */
  'General Assembly': { quorum: '2/3', fixedQuorum: true, reach: 'everyone', prefix: 'GA' },
} as const satisfies Record<string, MeetingKind>;

export type MeetingType = keyof typeof MEETING_KINDS;
export const MEETING_TYPES = Object.keys(MEETING_KINDS) as [MeetingType, ...MeetingType[]];
export const kindOf = (type: string): MeetingKind => MEETING_KINDS[type as MeetingType] ?? MEETING_KINDS['Other meeting'];
/** Every member is invited, and oversight may follow it. */
export const isAssembly = (type: string) => kindOf(type).reach === 'everyone';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** What is wrong with the date and quorum of a kind of meeting, by field. */
export function kindProblems({ type, date, quorumRule }: { type: string; date: string; quorumRule?: string | undefined }): Record<string, string> {
  const kind = kindOf(type);
  const month = kind.month ? MONTHS[kind.month - 1] : '';
  return {
    ...(kind.month && Number(date.slice(5, 7)) !== kind.month ? { date: `The ${type} is held in ${month}. Pick a date in ${month}.` } : {}),
    ...(kind.fixedQuorum && quorumRule && quorumRule !== kind.quorum
      ? { quorumRule: `The law sets the quorum of the ${type}: ${kind.quorum} of members.` }
      : {}),
  };
}

// ── Who is invited ──────────────────────────────────────────────────────

export const INVITE_AUDIENCES = ['All members', 'Board of Directors', 'Supervisory Committee', 'Specific members'] as const;
export type InviteAudience = (typeof INVITE_AUDIENCES)[number];

export type MeetingPeople = { everyone: string[]; board: string[]; committee: string[] };

const union = (...lists: string[][]) => [...new Set(lists.flat())].sort((a, b) => a.localeCompare(b));

/**
 * Who a meeting invites. The kind decides: an assembly reaches every member
 * and a committee meeting that committee, nobody added or left out by hand;
 * a Board meeting the Board members chosen (all by default); any other
 * meeting the audience the Secretary set (the Board by default).
 */
export function inviteesOf(meeting: { type: string; inviteAudience: string; inviteMembers: string[] }, people: MeetingPeople): string[] {
  const chosen = new Set(meeting.inviteMembers);
  const picked = (from: string[]) => from.filter((name) => chosen.has(name));
  switch (kindOf(meeting.type).reach) {
    case 'everyone':
      return people.everyone;
    case 'committee':
      return people.committee;
    case 'both':
      return union(people.board, people.committee);
    case 'board':
      return meeting.inviteAudience === 'Specific members' && chosen.size ? picked(people.board) : people.board;
    case 'choice':
      switch (meeting.inviteAudience) {
        case 'All members':
          return people.everyone;
        case 'Supervisory Committee':
          return people.committee;
        case 'Specific members':
          return picked(union(people.everyone, people.board, people.committee));
        default:
          return people.board;
      }
  }
}

/** Attendees needed for a quorum rule, e.g. 2/3 of 12 invitees = 8. */
export function quorumNeeded(rule: string, invitees: number) {
  const [num = 2, den = 3] = rule.split('/').map(Number);
  return Math.ceil((invitees * num) / den);
}

// ── The workflow ────────────────────────────────────────────────────────

export const MEETING_STATUSES = ['Draft', 'Pending', 'Reverted', 'Scheduled', 'Postponed', 'In progress', 'Completed', 'Cancelled'] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

/** The statuses each step starts from. */
export const STEP_FROM = {
  send: ['Draft', 'Reverted'],
  publish: ['Pending'],
  revert: ['Pending'],
  invite: ['Scheduled'],
  postpone: ['Scheduled'],
  resume: ['Postponed'],
  cancel: ['Pending', 'Scheduled', 'Postponed'],
  start: ['Scheduled'],
  held: ['In progress'],
  attendance: ['In progress', 'Completed'],
  quorum: ['In progress', 'Completed'],
} as const satisfies Record<string, readonly MeetingStatus[]>;
export type MeetingStepName = keyof typeof STEP_FROM;
export const startsFrom = (step: MeetingStepName, status: string) => (STEP_FROM[step] as readonly string[]).includes(status);

/** Still being prepared: only the Secretary and the Chairperson see it. */
export const inPreparation = (status: string) => ['Draft', 'Pending', 'Reverted'].includes(status);

/** Who edits a meeting at each status; nobody once it runs. */
export const EDITED_BY: Partial<Record<string, { permission: string; refusal: string }>> = {
  Draft: { permission: 'governance.meeting.schedule', refusal: 'The Secretary prepares the meeting until it is sent to the Chairperson.' },
  Reverted: { permission: 'governance.meeting.schedule', refusal: 'The Secretary prepares the meeting until it is sent to the Chairperson.' },
  Pending: { permission: 'governance.meeting.invite', refusal: 'The meeting is with the Chairperson, who confirms or changes it.' },
  Scheduled: { permission: 'governance.meeting.update', refusal: 'Only the Chairperson changes a published meeting.' },
  Postponed: { permission: 'governance.meeting.update', refusal: 'Only the Chairperson changes a published meeting.' },
};

/** Answers close at this hour the evening before, unless the meeting sets another moment. */
export const ANSWER_DEADLINE_TIME = '17:00';
/** Invitees without an answer are reminded this long before the deadline. */
export const REMIND_BEFORE_MS = 24 * 3_600_000;

/**
 * The last moment to answer: the evening before the meeting. A meeting
 * published after that evening takes answers until it starts.
 */
export function answerDeadlineOf(meeting: { date: Date | string; time: string; timeZone?: string }, now = new Date()): Date {
  const date = typeof meeting.date === 'string' ? meeting.date : day(meeting.date);
  const evening = instantIn(addDays(date, -1), ANSWER_DEADLINE_TIME, meeting.timeZone || DEFAULT_TIME_ZONE);
  return now < evening ? evening : meetingTimes(meeting).start;
}

// ── The agenda ──────────────────────────────────────────────────────────

export const AGENDA_KINDS = ['topic', 'break', 'lunch'] as const;
export type AgendaItem = { kind: (typeof AGENDA_KINDS)[number]; title: string; presenter: string; duration: number };

/** Start and end of each timed item, from the start of the meeting. */
export function timetable<T extends AgendaItem>(start: string, items: T[]): (T & { start: string; end: string })[] {
  const [hours = 0, minutes = 0] = start.split(':').map(Number);
  const clock = (at: number) => `${String(Math.floor(at / 60) % 24).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
  let at = hours * 60 + minutes;
  return items.map((item) => {
    const from = at;
    at += item.duration;
    return { ...item, start: clock(from), end: clock(at) };
  });
}

// ── The attendance register ─────────────────────────────────────────────

export const END_OF_MEETING = 'End of the meeting';

type Times = { inAt: Date | null; outAt: Date | null };
const minute = (at: Date) => Math.floor(at.getTime() / 60_000);

/** Why these times cannot be recorded, by field. */
export function timesProblems({ inAt, outAt }: Times, now: Date): Record<string, string> {
  return {
    ...(inAt && minute(inAt) > minute(now) ? { inAt: 'The check-in is still to come.' } : {}),
    ...(outAt && !inAt ? { outAt: 'Record the check-in before the check-out.' } : {}),
    ...(outAt && minute(outAt) > minute(now)
      ? { outAt: 'The check-out is still to come.' }
      : outAt && inAt && minute(outAt) < minute(inAt)
        ? { outAt: 'The check-out is before the check-in.' }
        : {}),
  };
}

type Registered = { date: Date | string; time: string; endTime?: string; timeZone?: string; status: string; attendanceVerifiedBy: string };

/**
 * Why the register is closed for a check-in or a check-out now, or '' when it
 * is open: from an hour before the start until the attendance is verified; a
 * check-out still while the meeting runs.
 */
export function registerClosed(meeting: Registered, change: 'in' | 'out', now: Date): string {
  if (meeting.status === 'In progress') {
    return meeting.attendanceVerifiedBy && change === 'in' ? 'The attendance is verified: only check-outs are still recorded.' : '';
  }
  if (meeting.status === 'Completed') {
    return meeting.attendanceVerifiedBy ? 'The attendance is verified: the times can no longer be changed.' : '';
  }
  if (meeting.status !== 'Scheduled') return 'Attendance opens once the meeting is published, on the meeting day.';
  if (meeting.attendanceVerifiedBy) return 'The attendance is verified: the times can no longer be changed.';
  const { checkInOpens } = meetingTimes(meeting);
  return now < checkInOpens ? `Attendance opens an hour before the start (${zoneLabel(meeting.timeZone || DEFAULT_TIME_ZONE)}).` : '';
}
