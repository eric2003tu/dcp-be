import { day, iso } from '../common/dates.js';
import type { Member } from '../generated/prisma/client.js';
import { FilesService } from '../files/files.service.js';
import type { MemberCategory, MemberDto, MemberLocationDto, MemberStage } from './dto/member.dto.js';

/** Members are 16 or older; "Youth" is 16 to 35 years old. */
export const MIN_AGE = 16;
const YOUTH_MAX_AGE = 35;

/** How the reason starts when a membership ends because shares are not paid. */
export const SHARES_NOT_PAID = 'Shares not paid';

/** The sequence of a cooperative's membership numbers, and a number such as ABK-0204. */
export const memberCounter = (prefix: string) => `member:${prefix}`;
export const memberNumber = (prefix: string, value: number) => `${prefix}-${String(value).padStart(4, '0')}`;

/** Age on `today` (both YYYY-MM-DD). */
export function ageOn(dateOfBirth: string, today: string) {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

/** Youth or Adult from the year of birth alone (older records). */
export const ageGroup = (birthYear: number) =>
  new Date().getUTCFullYear() - birthYear <= YOUTH_MAX_AGE ? ('Youth' as const) : ('Adult' as const);

/** Youth or Adult, from the date of birth when DCS knows it. */
export const ageGroupOf = (member: { dateOfBirth: string; birthYear: number }, today: string) =>
  member.dateOfBirth ? (ageOn(member.dateOfBirth, today) <= YOUTH_MAX_AGE ? ('Youth' as const) : ('Adult' as const)) : ageGroup(member.birthYear);

/** The categories kept: the age group comes from the date of birth, never from the form. */
export function categoriesOf(ticked: readonly MemberCategory[], age: 'Youth' | 'Adult'): MemberCategory[] {
  return [age, ...(['PWD', 'Diaspora'] as const).filter((item) => ticked.includes(item))];
}

/** National ID shown to roles that do not verify members: only the last digits. */
export const maskNationalId = (id: string) =>
  id.length >= 16 ? `${id.slice(0, 1)} ${id.slice(1, 5)} • •••• ••• ${id.slice(-2)}` : id;

export type StatusChange = { at: string; by: string; status: string; reason: string };
/** The status history with one more change (the last 50 are kept). */
export const withStatus = (history: unknown, change: Omit<StatusChange, 'at'>): StatusChange[] =>
  [...(Array.isArray(history) ? (history as StatusChange[]) : []), { at: new Date().toISOString(), ...change }].slice(-50);

type Request = NonNullable<MemberDto['deactivationRequest']>;

/** The columns of the registration workflow, as the API returns them. */
export function workflowFields(row: Member, today: string) {
  const request = row.deactivationRequest as Request | null;
  const location = row.location as MemberLocationDto | null;
  const dateOfBirth = day(row.dateOfBirth);
  return {
    dateOfBirth,
    email: row.email,
    category: row.category.length ? (row.category as MemberCategory[]) : [ageGroupOf({ dateOfBirth, birthYear: row.birthYear }, today)],
    ...(location ? { location } : {}),
    stage: row.stage as MemberStage,
    stageReason: row.stageReason,
    resolution: FilesService.refs(row.resolution),
    ...(request ? { deactivationRequest: request } : {}),
    history: Array.isArray(row.statusHistory) ? (row.statusHistory as StatusChange[]) : [],
    overdueSince: day(row.overdueSince),
    cmisSentAt: iso(row.cmisSentAt),
  };
}
