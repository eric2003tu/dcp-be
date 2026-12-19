import type { Actor } from '../common/actor.js';
import { kindOf } from './meeting-rules.js';

export const MINUTES_AUDIENCES = ['All members', 'Board of Directors'] as const;
export type MinutesAudience = (typeof MINUTES_AUDIENCES)[number];
export const RESOLUTION_DECISIONS = ['Adopted', 'Rejected', 'Deferred'] as const;
export const ACTION_STATUSES = ['Open', 'In progress', 'Done', 'Cancelled'] as const;

export type Votes = { for: number; against: number; abstain: number };
export type Resolution = { text: string; decision: (typeof RESOLUTION_DECISIONS)[number]; votes: Votes | null; agendaItem: string };
export type Discussion = { item: string; summary: string };
export type Apology = { name: string; reason: string };

/**
 * Board-only minutes are seen by the Board, the Supervisory Committee (which
 * reviews them) and oversight roles; never by ordinary members or staff.
 */
export const minutesVisibleTo = (audience: string, group: string) =>
  audience !== 'Board of Directors' || ['Board of Directors', 'Supervisory Committee', 'Oversight', 'Administration'].includes(group);

/** Who validated minutes are for when the Secretary does not say: everybody after a meeting of everybody, else the leaders. */
export const audienceFor = (meeting: { type: string; inviteAudience: string }): MinutesAudience =>
  kindOf(meeting.type).reach === 'everyone' || (kindOf(meeting.type).reach === 'choice' && meeting.inviteAudience === 'All members')
    ? 'All members'
    : 'Board of Directors';

type Readable = {
  status: string;
  audience: string;
  sharedWith: string[];
  meeting: { type: string; present: string[] };
};

/**
 * Who reads validated minutes (owner, 2026-12-09): the people recorded
 * present, whoever the Secretary shared them with, the people who prepare
 * them, and oversight for a general assembly.
 */
export function readsMinutes(item: Readable, actor: Pick<Actor, 'name' | 'group' | 'cooperativeId'>, preparesThem: boolean): boolean {
  if (preparesThem) return minutesVisibleTo(item.audience, actor.group);
  if (item.status !== 'Validated') return false;
  if (item.meeting.present.includes(actor.name) || item.sharedWith.includes(actor.name)) return true;
  return !actor.cooperativeId && kindOf(item.meeting.type).reach === 'everyone';
}

/** What is wrong with the content, against the meeting it is about, by field. */
export function contentProblems(
  content: { resolutions: Resolution[]; agendaDiscussions: Discussion[]; apologies: Apology[] },
  meeting: { agenda: string[]; present: string[]; invitees: { name: string }[] },
): Record<string, string> {
  const present = meeting.present.length;
  const tooMany = content.resolutions.find(({ votes }) => votes && votes.for + votes.against + votes.abstain > present);
  const offAgenda = content.agendaDiscussions.filter(({ item }) => !meeting.agenda.includes(item));
  const invited = new Set(meeting.invitees.map((invitee) => invitee.name));
  const strangers = content.apologies.filter(({ name }) => !invited.has(name));
  return {
    ...(tooMany ? { resolutions: `“${tooMany.text.slice(0, 60)}” has more votes than the ${present} people present.` } : {}),
    ...(offAgenda.length ? { agendaDiscussions: `Not on the agenda: ${offAgenda.map(({ item }) => item).join(', ')}.` } : {}),
    ...(strangers.length ? { apologies: `Not invited to the meeting: ${strangers.map(({ name }) => name).join(', ')}.` } : {}),
  };
}

/** The resolutions with their details; minutes written before details existed only have the text. */
export function resolutionsOf(row: { resolutions: string[]; resolutionDetails: unknown }): Resolution[] {
  const details = Array.isArray(row.resolutionDetails) ? (row.resolutionDetails as Resolution[]) : [];
  return row.resolutions.map((text, index) => {
    const detail = details[index]?.text === text ? details[index] : details.find((entry) => entry.text === text);
    return detail ?? { text, decision: 'Adopted', votes: null, agendaItem: '' };
  });
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const MAX_RECIPIENTS = 20;

/** The distinct addresses to send to, and the ones that are not addresses. */
export function recipientsOf(values: string[]) {
  const all = [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];
  return { to: all.filter((value) => EMAIL.test(value)), wrong: all.filter((value) => !EMAIL.test(value)) };
}
