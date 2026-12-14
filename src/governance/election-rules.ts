import { randomInt } from 'node:crypto';

/**
 * Election rules that need no database: the voting window in Rwanda's time,
 * who sees what, term limits and receipt references. The service applies
 * them; the tests check them on their own.
 */

/** Elections are held in Rwanda. Kigali keeps UTC+2 all year (no daylight saving time). */
export const ELECTION_TIME_ZONE = 'Africa/Kigali';
const KIGALI_OFFSET = '+02:00';
const KIGALI_OFFSET_MS = 2 * 3_600_000;
const DAY_MS = 86_400_000;

/** Statuses every member of the cooperative sees: the list was published. */
export const PUBLIC_STATUSES = ['Published', 'Voting', 'Closed', 'Results published'] as const;

/** Candidate statuses that are on the list (or waiting for RCA). */
export const ON_LIST = ['Proposed', 'Approved', 'Claim'] as const;

/** A member's application or proposal still in play: a second one for the same position is refused. */
export const IN_PLAY = ['Nominated', ...ON_LIST] as const;

/** Statuses after which a candidacy can no longer be withdrawn. */
const VOTING_STARTED = ['Voting', 'Closed', 'Results published'];

export const isOnList = (status: string) => (ON_LIST as readonly string[]).includes(status);
export const isInPlay = (status: string) => (IN_PLAY as readonly string[]).includes(status);

/** HH:MM, 24-hour. */
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The calendar day (YYYY-MM-DD) and time (HH:MM) in Kigali at `now`. */
export function kigali(now = new Date()) {
  const local = new Date(now.getTime() + KIGALI_OFFSET_MS).toISOString();
  return { day: local.slice(0, 10), time: local.slice(11, 16) };
}

type Schedule = { votingDay: Date | string; votingStart?: string | null; votingEnd?: string | null };

const dayOf = (value: Date | string) => (typeof value === 'string' ? value : value.toISOString().slice(0, 10));

/**
 * When voting may happen: on the voting day in Kigali, from `votingStart`
 * (default the start of the day) to `votingEnd` (default the end of the day).
 */
export function votingWindow({ votingDay, votingStart, votingEnd }: Schedule) {
  const day = dayOf(votingDay);
  const opens = new Date(`${day}T${votingStart || '00:00'}:00${KIGALI_OFFSET}`);
  const closes = votingEnd
    ? new Date(`${day}T${votingEnd}:00${KIGALI_OFFSET}`)
    : new Date(new Date(`${day}T00:00:00${KIGALI_OFFSET}`).getTime() + DAY_MS);
  return { opens, closes };
}

export type VotingPhase = 'before' | 'open' | 'after';

export function votingPhase(schedule: Schedule, now = new Date()): VotingPhase {
  const { opens, closes } = votingWindow(schedule);
  if (now < opens) return 'before';
  return now < closes ? 'open' : 'after';
}

/** "12 Dec 2026, 09:00" in Kigali time, for messages. */
export function kigaliLabel(value: Date) {
  const { day, time } = kigali(value);
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const name = new Date(Date.UTC(year, month - 1, date)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${name}, ${time}`;
}

/** Problems with the schedule of an election plan, by field (empty when it is fine). */
export function scheduleProblems(
  input: { votingDay: string; votingStart: string; votingEnd: string; applicationDeadline: string },
  today: string,
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (input.votingDay < today) fields['votingDay'] = 'Choose a day from today on.';
  if (input.votingStart && !TIME.test(input.votingStart)) fields['votingStart'] = 'Use HH:MM, e.g. 08:00.';
  if (input.votingEnd && !TIME.test(input.votingEnd)) fields['votingEnd'] = 'Use HH:MM, e.g. 17:00.';
  if (
    TIME.test(input.votingStart) &&
    TIME.test(input.votingEnd) &&
    input.votingStart >= input.votingEnd
  ) {
    fields['votingEnd'] = 'Voting must close after it opens.';
  }
  if (input.applicationDeadline && input.applicationDeadline > input.votingDay) {
    fields['applicationDeadline'] = 'Applications must close by the voting day.';
  }
  return fields;
}

/** Whether members may still apply or propose candidates. */
export function proposalsOpen(
  election: { status: string; applicationDeadline?: Date | null },
  today: string,
) {
  if (election.status !== 'Planning') return false;
  return !election.applicationDeadline || dayOf(election.applicationDeadline) >= today;
}

/** Whether a candidacy can still be withdrawn: only before voting starts. */
export function canWithdraw(election: Schedule & { status: string }, now = new Date()) {
  if (VOTING_STARTED.includes(election.status)) return false;
  return votingPhase(election, now) === 'before';
}

/**
 * Terms in a row a member has served: the elections of the same body, newest
 * first, each given as the names elected in it. The count stops at the first
 * election the member did not win.
 */
export function consecutiveTerms(electedByElection: string[][], name: string) {
  let count = 0;
  for (const elected of electedByElection) {
    if (!elected.includes(name)) break;
    count++;
  }
  return count;
}

/** Which body a leader criterion applies to, for an election type. */
export const criterionScope = (type: string) => (type === 'Supervisory Committee' ? 'committee' : 'board');

export const criterionApplies = (appliesTo: string, type: string) =>
  appliesTo === 'both' || appliesTo === criterionScope(type);

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A random reference such as ELC-7K2Q9M4D: unguessable, and never derived from the person. */
export function reference(prefix: string, length = 8) {
  let value = '';
  for (let i = 0; i < length; i++) value += ALPHABET[randomInt(ALPHABET.length)];
  return `${prefix}-${value}`;
}

// ── History ────────────────────────────────────────────────────────────

/** Steps every member may follow in an election's history. */
const PUBLIC_EVENTS = [
  /^Candidate list published/,
  /^Opened voting/,
  /^Closed voting/,
  /^Voting closed automatically/,
  /^Published the results/,
];

export type HistoryViewer = {
  id: string;
  /** Holds `system-logs.view`: may see who voted and confirmed participation. */
  seesVoters: boolean;
  /** Prepares, reviews or plans elections: sees the preparation steps and notes. */
  prepares: boolean;
};

/** Whether an event is an election's (they are logged on the election record). */
export const isElectionEvent = (event: { module: string; recordId: string | null }) =>
  event.module === 'Governance' && Boolean(event.recordId?.startsWith('EL-'));

/**
 * Whether a reader sees an event of an election's history. Members see the
 * public steps and their own actions; never who voted (only the turnout) or
 * the Board's and RCA's notes.
 */
export function electionEventVisible(
  event: { action: string; actorId: string | null },
  viewer: HistoryViewer,
) {
  if (event.actorId && event.actorId === viewer.id) return true;
  if (/^(Cast a vote|Confirmed participation)/.test(event.action)) return viewer.seesVoters;
  if (PUBLIC_EVENTS.some((pattern) => pattern.test(event.action))) return true;
  return viewer.prepares || viewer.seesVoters;
}
