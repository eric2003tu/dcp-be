/**
 * Pure rules of the election plan flow (owner 2026-12-09): the order of the
 * dates, what a plan needs before it moves on, the calendar, the quorum and
 * the count. No database, no clock of their own.
 */

export const ELECTION_PLAN_STATUSES = [
  'Planning',
  'Committee review',
  'Pending',
  'Reverted',
  'Approved',
  'Invited',
  'Applications Open',
  'Applications Closed',
  'Candidates confirmed',
  'Candidates published',
  'Voting Open',
  'Voting Closed',
  'Results requested',
  'Results Published',
] as const;
export type ElectionPlanStatus = (typeof ELECTION_PLAN_STATUSES)[number];

/** The first of these and everything after it: the plan is published, so members see it. */
const from = (status: ElectionPlanStatus) => ELECTION_PLAN_STATUSES.slice(ELECTION_PLAN_STATUSES.indexOf(status));
export const PUBLISHED_STATUSES = from('Invited');
export const CANDIDATES_VISIBLE = from('Candidates published');
export const COUNTABLE = from('Voting Closed');
/** The plan is with the Supervisory Committee, which may still change it. */
export const WITH_COMMITTEE: readonly ElectionPlanStatus[] = ['Committee review', 'Reverted'];

export type PlanDates = {
  invitation: string;
  applicationDeadline: string;
  verificationDeadline: string;
  electionDate: string;
  votingStart: string;
  votingEnd: string;
};
export type PlanPosition = {
  id: string;
  title: string;
  seats: number;
  maxCandidates?: number | null | undefined;
  requirementIds: string[];
};

/** The dates in the order they must happen, with their labels (as on the form). */
export const PLAN_DATE_ORDER: { key: keyof PlanDates; label: string }[] = [
  { key: 'invitation', label: 'Invitation' },
  { key: 'applicationDeadline', label: 'Application deadline' },
  { key: 'verificationDeadline', label: 'Candidate review deadline' },
  { key: 'electionDate', label: 'Election date' },
  { key: 'votingStart', label: 'Voting starts' },
  { key: 'votingEnd', label: 'Voting ends' },
];

const DAY_MS = 86_400_000;

/**
 * Problems with the dates, keyed by field: each one is required and comes
 * after the one before it. Voting starts on or after the day of the election.
 */
export function planDateProblems(dates: Partial<PlanDates>): Record<string, string> {
  const problems: Record<string, string> = {};
  let previous: { key: keyof PlanDates; label: string; time: number } | null = null;
  for (const { key, label } of PLAN_DATE_ORDER) {
    const time = dates[key] ? Date.parse(dates[key]) : Number.NaN;
    if (Number.isNaN(time)) {
      problems[key] = `${label} is required.`;
      continue;
    }
    if (previous) {
      const byDay = key === 'votingStart' && previous.key === 'electionDate';
      const late = byDay ? Math.floor(time / DAY_MS) < Math.floor(previous.time / DAY_MS) : time <= previous.time;
      if (late) problems[key] = `${label} must be after ${previous.label.toLowerCase()}.`;
    }
    previous = { key, label, time };
  }
  return problems;
}

/** Everything that stops a plan from being sent or forwarded, keyed by form field. */
export function planProblems(plan: { title: string; venue: string; positions: PlanPosition[]; dates: Partial<PlanDates> }): Record<string, string> {
  const problems = planDateProblems(plan.dates);
  if (plan.title.trim().length < 3) problems['title'] = 'Give the plan a title.';
  if (!plan.venue.trim()) problems['venue'] = 'Venue is required.';
  if (!plan.positions.length) problems['positions'] = 'Add at least one position.';
  plan.positions.forEach((position, index) => {
    if (!position.title.trim()) problems[`positions.${index}.title`] = 'Position name is required.';
    if (position.seats < 1) problems[`positions.${index}.seats`] = 'At least 1 seat.';
    if (position.maxCandidates != null && position.maxCandidates < position.seats) {
      problems[`positions.${index}.maxCandidates`] = 'Cannot be fewer than the seats.';
    }
  });
  return problems;
}

/** Whether an instant of the plan has been reached ('' never is). */
export const reached = (date: string, now: Date) => Boolean(date) && Date.parse(date) <= now.getTime();

/** A step the calendar makes, with the instant it was planned for. */
export type CalendarMove = { to: ElectionPlanStatus; action: string; at: string };
const CALENDAR: Partial<Record<ElectionPlanStatus, { at: keyof PlanDates; to: ElectionPlanStatus; action: string }>> = {
  Invited: { at: 'invitation', to: 'Applications Open', action: 'Applications opened' },
  'Applications Open': { at: 'applicationDeadline', to: 'Applications Closed', action: 'Applications closed at the deadline' },
  'Candidates published': { at: 'votingStart', to: 'Voting Open', action: 'Voting opened' },
  'Voting Open': { at: 'votingEnd', to: 'Voting Closed', action: 'Voting closed' },
};
/** Statuses the calendar moves on by itself. */
export const CALENDAR_STATUSES = Object.keys(CALENDAR) as ElectionPlanStatus[];

/** The steps the calendar has made since, in order: more than one after a long pause. */
export function dueMoves(status: ElectionPlanStatus, dates: PlanDates, now: Date): CalendarMove[] {
  const moves: CalendarMove[] = [];
  for (let next = CALENDAR[status]; next && reached(dates[next.at], now); next = CALENDAR[next.to]) {
    moves.push({ to: next.to, action: next.action, at: dates[next.at] });
  }
  return moves;
}

/**
 * How many members a quorum rule asks for, out of `members`: "2/3", "two
 * thirds", "50% + 1", "half of the members", "absolute majority" or a plain
 * number. `null` when the words cannot be turned into a number: it is never
 * guessed.
 */
export function quorumRequired(rule: string, members: number): number | null {
  const text = rule.toLowerCase().replace(/[-–]/g, ' ');
  if (!text.trim()) return null;
  const plusOne = /\+\s*1\b|plus one/.test(text);
  const share = (part: number) => {
    if (!(part > 0 && part <= 1)) return null;
    // "50% + 1" of 101 members is 51: one more than half, rounded down.
    const count = plusOne ? Math.floor(members * part) + 1 : Math.ceil(members * part - 1e-9);
    return Math.min(count, members);
  };
  const fraction = /(\d+)\s*\/\s*(\d+)/.exec(text);
  if (fraction) return Number(fraction[2]) ? share(Number(fraction[1]) / Number(fraction[2])) : null;
  const percent = /(\d+(?:[.,]\d+)?)\s*%/.exec(text);
  if (percent) return share(Number(percent[1]!.replace(',', '.')) / 100);
  if (/two thirds?/.test(text)) return share(2 / 3);
  if (/three quarters?/.test(text)) return share(3 / 4);
  if (/majority|more than half/.test(text)) return Math.min(Math.floor(members / 2) + 1, members);
  if (/\bhalf\b/.test(text)) return share(1 / 2);
  const plain = /^\D*(\d+)\D*$/.exec(text);
  return plain ? Number(plain[1]) : null;
}

export type Outcome = { votes: number; percent: number; passed: boolean };

/**
 * The outcome of each candidate: the top `seats` with at least one vote are
 * elected. Candidates tied for the last seat are not elected: neither the
 * order of the list nor DCS chooses between them.
 */
export function outcomes(candidates: { id: string; votes: number }[], seats: number): { outcome: Map<string, Outcome>; tied: string[] } {
  const total = candidates.reduce((sum, candidate) => sum + candidate.votes, 0);
  const ranked = candidates.filter((candidate) => candidate.votes > 0).sort((a, b) => b.votes - a.votes);
  const last = ranked[seats - 1]?.votes;
  const next = ranked[seats]?.votes;
  const cut = last !== undefined && last === next ? last : undefined;
  const elected = new Set(ranked.slice(0, seats).filter((candidate) => candidate.votes !== cut).map((candidate) => candidate.id));
  return {
    outcome: new Map(
      candidates.map(({ id, votes }) => [
        id,
        { votes, percent: total ? Math.round((votes / total) * 1000) / 10 : 0, passed: elected.has(id) },
      ]),
    ),
    tied: cut === undefined ? [] : ranked.filter((candidate) => candidate.votes === cut).map((candidate) => candidate.id),
  };
}
