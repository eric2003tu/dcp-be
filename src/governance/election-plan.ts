import { kigali } from './election-rules.js';

/**
 * The plan of an election, without a database: its calendar, what it asks of
 * a candidate and the steps it goes through (owner's plan-first flow):
 *
 *   Secretary plans → Supervisory Committee verifies → Chair publishes →
 *   members apply → Secretary screens → Committee approves → Chair publishes
 *   the list → members vote → Committee checks the count → Chair publishes
 *   the results.
 *
 * Moments are "YYYY-MM-DDTHH:mm" in Africa/Kigali, which sorts as text.
 */

export const PLAN_MOMENTS = [
  'applicationsOpen',
  'applicationsClose',
  'candidatesPublish',
  'appealsOpen',
  'appealsClose',
  'officialListPublish',
  'resultsPublish',
] as const;
export type PlanMoment = (typeof PLAN_MOMENTS)[number];
export type PlanMoments = Record<PlanMoment, string>;

export const MOMENT = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

const MOMENT_LABEL: Record<PlanMoment, string> = {
  applicationsOpen: 'start of applications',
  applicationsClose: 'deadline to apply',
  candidatesPublish: 'candidate list',
  appealsOpen: 'start of appeals',
  appealsClose: 'end of appeals',
  officialListPublish: 'official list',
  resultsPublish: 'elected candidates',
};

/** Now in Kigali, comparable with a plan's moments. */
export function kigaliMoment(now = new Date()) {
  const { day, time } = kigali(now);
  return `${day}T${time}`;
}

type Calendar = Partial<PlanMoments> & { votingDay: string; votingEnd?: string };

/**
 * Problems of a plan's calendar, by field. Only the moments that are set are
 * checked; `saved` is the plan being changed, whose dates may have passed.
 */
export function calendarProblems(input: Calendar, today: string, saved: Partial<PlanMoments> = {}): Record<string, string> {
  const fields: Record<string, string> = {};
  const at = (key: PlanMoment) => input[key] ?? '';
  const beforeVote = (key: PlanMoment, message: string) => {
    if (at(key) && at(key).slice(0, 10) >= input.votingDay) fields[key] ??= message;
  };
  const notPast = (key: PlanMoment, message: string) => {
    if (at(key) && at(key).slice(0, 10) < today && at(key) !== saved[key]) fields[key] ??= message;
  };
  const follows = (key: PlanMoment, other: PlanMoment, message: string, sameAllowed = false) => {
    if (!at(key) || !at(other)) return;
    if (sameAllowed ? at(key) < at(other) : at(key) <= at(other)) fields[key] ??= message;
  };
  notPast('applicationsOpen', 'Applications cannot start in the past.');
  beforeVote('applicationsOpen', 'Applications must start before the voting day.');
  notPast('applicationsClose', 'The deadline to apply cannot be in the past.');
  beforeVote('applicationsClose', 'Applications must end before the voting day, so the candidates can be checked.');
  follows('applicationsClose', 'applicationsOpen', 'Applications must end after they start.');
  follows('candidatesPublish', 'applicationsClose', 'Publish the candidate list after applications end.');
  beforeVote('candidatesPublish', 'Publish the candidate list before the voting day.');
  follows('appealsOpen', 'candidatesPublish', 'Appeals start once the candidate list is published, not before.', true);
  beforeVote('appealsOpen', 'Appeals must start before the voting day.');
  follows('appealsClose', 'appealsOpen', 'Appeals must end after they start.');
  beforeVote('appealsClose', 'Appeals must end before the voting day.');
  follows('officialListPublish', 'appealsClose', 'Publish the official list after appeals end.');
  beforeVote('officialListPublish', 'Publish the official list before the voting day.');
  if (at('resultsPublish') && at('resultsPublish') <= `${input.votingDay}T${input.votingEnd || '23:59'}`) {
    fields['resultsPublish'] = 'Publish the elected candidates after voting ends.';
  }
  return fields;
}

/** What a plan still lacks before it can be sent to the Supervisory Committee. */
export function missingFromPlan(plan: PlanMoments & { votingStart: string; votingEnd: string }) {
  return [
    ...PLAN_MOMENTS.filter((key) => !plan[key]).map((key) => MOMENT_LABEL[key]),
    ...(plan.votingStart && plan.votingEnd ? [] : ['voting hours']),
  ];
}

/** Applications are taken from their start to their deadline, while the election is open for them. */
export function applicationPhase(plan: Pick<PlanMoments, 'applicationsOpen' | 'applicationsClose'>, now = kigaliMoment()) {
  if (plan.applicationsClose && now >= plan.applicationsClose) return 'after' as const;
  return plan.applicationsOpen && now < plan.applicationsOpen ? ('before' as const) : ('open' as const);
}

/** A moment in words: "12 Dec 2026, 17:00" ('' stays ''). */
export function momentLabel(value: string) {
  const [date = '', time = ''] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) return '';
  const label = new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return time ? `${label}, ${time}` : label;
}

/** Moves a moment by whole days, keeping its hour ('' stays ''). */
export function shiftMoment(value: string, days: number) {
  if (!value) return '';
  const [date = '', time = ''] = value.split('T');
  return `${new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10)}T${time}`;
}

// ── What the plan asks of a candidate ──────────────────────────────────

export type PlanRequirement = {
  kind: 'document' | 'condition';
  code: string;
  label: string;
  required: boolean;
  appliesTo: 'both' | 'board' | 'committee';
  minimumLevel?: string;
  maxAgeMonths?: number;
};

export type RequirementItem = {
  /** `n:<index>` a national criterion, `n:terms` the term limit, `p:<index>` one of the plan. */
  id: string;
  kind: 'document' | 'condition';
  label: string;
  required: boolean;
  source: 'national' | 'plan';
  /** The national criterion's own id. */
  criterion?: string;
};

export type Evidence<File> = Omit<RequirementItem, 'criterion'> & { confirmed: boolean; file?: File };

/**
 * Everything an applicant answers: the national criteria for the body, the
 * term limit, then the plan's documents and conditions. The ids and the order
 * are the ones the application form uses.
 */
export function requirementItems(
  criteria: { id: string; text: string; required: boolean }[],
  rules: { maxConsecutiveTerms: number } | null,
  plan: PlanRequirement[],
): RequirementItem[] {
  return [
    ...criteria.map((entry, index) => ({
      id: `n:${index}`,
      kind: 'condition' as const,
      label: entry.text,
      required: entry.required,
      source: 'national' as const,
      criterion: entry.id,
    })),
    ...(rules && rules.maxConsecutiveTerms > 0
      ? [
          {
            id: 'n:terms',
            kind: 'condition' as const,
            label: `I have not already served ${rules.maxConsecutiveTerms} terms in a row on this body`,
            required: true,
            source: 'national' as const,
          },
        ]
      : []),
    ...plan.map((entry, index) => ({
      id: `p:${index}`,
      kind: entry.kind,
      label: entry.label,
      required: entry.required,
      source: 'plan' as const,
    })),
  ];
}

/** Required items without an answer: a document without a file, a condition not confirmed. */
export function missingEvidence(items: RequirementItem[], given: { id: string; confirmed: boolean; file?: unknown }[]) {
  const answers = new Map(given.map((entry) => [entry.id, entry]));
  return items.filter((item) => {
    if (!item.required) return false;
    const answer = answers.get(item.id);
    return item.kind === 'document' ? !answer?.file : !answer?.confirmed;
  });
}

/** The application form's field of an item, for the messages of a refused application. */
export const evidenceField = (item: Pick<RequirementItem, 'id' | 'kind'>) => `${item.kind === 'document' ? 'doc' : 'req'}:${item.id}`;

export const MEETS = 'Meets the requirements';
export const FAILS = 'Does not meet the requirements';

/** A candidate meets the requirements only when every required one is fulfilled. */
export const screeningOutcome = (checks: { ok: boolean; required: boolean }[]) =>
  checks.every((check) => check.ok || !check.required) ? MEETS : FAILS;

// ── The steps of the plan ──────────────────────────────────────────────

/** Statuses a person moves an election to; the voting steps have their own endpoints. */
export const STATUS_TARGETS = [
  'Committee review',
  'Plan review',
  'Nominations open',
  'Nominations closed',
  'Postponed',
  'Cancelled',
  'Planning',
] as const;
export type StatusTarget = (typeof STATUS_TARGETS)[number];

const STOPPED: StatusTarget[] = ['Postponed', 'Cancelled'];

const NEXT: Record<string, StatusTarget[]> = {
  Planning: ['Committee review', ...STOPPED],
  'Committee review': ['Plan review', 'Planning', ...STOPPED],
  'Plan review': ['Nominations open', 'Committee review', ...STOPPED],
  'Nominations open': ['Nominations closed', ...STOPPED],
  'Nominations closed': STOPPED,
  'Candidates review': STOPPED,
  'Board review': STOPPED,
  'RCA review': STOPPED,
  'Claims raised': STOPPED,
  'Approved by RCA': STOPPED,
  Published: STOPPED,
  Postponed: ['Planning', 'Cancelled'],
};

export const nextStatuses = (from: string): StatusTarget[] => NEXT[from] ?? [];

/** The plan is not published yet: members do not see it and it has no candidates. */
export const beforePublication = (status: string) => ['Planning', 'Committee review', 'Plan review'].includes(status);

/** Statuses in which the BOD Secretary screens applications. */
export const SCREENING = ['Nominations open', 'Nominations closed'];
/** Statuses in which the Supervisory Committee approves or rejects them. */
export const DECIDING = [...SCREENING, 'Candidates review'];
