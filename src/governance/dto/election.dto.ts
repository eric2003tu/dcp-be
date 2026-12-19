import { z } from 'zod';
import { MOMENT, STATUS_TARGETS } from '../election-plan.js';
import { fileRefSchema, filesInput, isoDay, optionalDay, recordMetaSchema, text } from '../../common/schemas.js';

export const ELECTION_TYPES = ['Board of Directors', 'Supervisory Committee'] as const;
export type ElectionType = (typeof ELECTION_TYPES)[number];

/** Positions to fill for each type of election. */
export const POSITIONS: Record<ElectionType, string[]> = {
  'Board of Directors': ['Chairperson', 'Vice-Chairperson', 'Secretary', 'Advisor'],
  'Supervisory Committee': ['Chairperson', 'Vice-Chairperson', 'Secretary'],
};

export const ELECTION_STATUSES = [
  /** The Secretary prepares the plan (or corrects it). */
  'Planning',
  /** The Supervisory Committee verifies the plan. */
  'Committee review',
  /** The Chair approves the plan, which publishes it, or sends it back. */
  'Plan review',
  /** The plan is published: members apply or suggest. */
  'Nominations open',
  'Nominations closed',
  /** The Supervisory Committee approves or rejects the screened applications. */
  'Candidates review',
  'Postponed',
  'Cancelled',
  /** The Chair publishes the candidate list, or returns it to the Committee. */
  'Board review',
  'RCA review',
  'Claims raised',
  'Approved by RCA',
  'Published',
  'Voting',
  'Closed',
  /** The counts were checked and released to members. */
  'Results published',
] as const;
export type ElectionStatus = (typeof ELECTION_STATUSES)[number];

export const CANDIDATE_STATUSES = [
  /** A member's application or proposal, waiting for the BOD Secretary (and the nominee's consent). */
  'Nominated',
  /** Refused by the Secretary or by the nominee (reason in `claim`). */
  'Declined',
  'Proposed',
  'Approved',
  'Claim',
  'Replaced',
  /** The candidate withdrew before voting started. */
  'Withdrawn',
] as const;

/** HH:MM (24 h) in Africa/Kigali, or '' for no limit. */
const clock = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 08:00.'), z.literal('')]);

/** A moment of the plan's calendar, YYYY-MM-DDTHH:mm in Africa/Kigali, or '' when not set. */
const moment = z.union([z.string().regex(MOMENT, 'Use a day and an hour, e.g. 2026-12-01T17:00.'), z.literal('')]);

const calendar = {
  /** First and last moment to apply or suggest a candidate. */
  applicationsOpen: moment,
  applicationsClose: moment,
  /** When the Chair plans to publish the candidate list. */
  candidatesPublish: moment,
  /** First and last moment to appeal a candidate decision. */
  appealsOpen: moment,
  appealsClose: moment,
  /** When the official list, final after the appeals, is published. */
  officialListPublish: moment,
  /** When the elected candidates are published. */
  resultsPublish: moment,
};

export const SaveElectionDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200),
    type: z.enum(ELECTION_TYPES, 'Choose the election type.'),
    /** The usual positions of the body, plus any the plan adds. */
    positions: z.array(z.string().trim().min(2).max(80)).min(1, 'Choose at least one position.').max(10),
    votingDay: isoDay,
    /** Where members vote. */
    location: text(200).default(''),
    /** Voting opens at this time on the voting day (Africa/Kigali); '' = from the start of the day. */
    votingStart: clock.default(''),
    /** Voting closes at this time (Africa/Kigali); '' = at the end of the day. Voting closes on its own then. */
    votingEnd: clock.default(''),
    /** Last day to apply, without its hour: use `applicationsClose`, which wins when both are sent. */
    applicationDeadline: optionalDay.default(''),
    /** Voting hours: the same as `votingStart` and `votingEnd`, which they replace when sent. */
    votingOpens: clock.optional(),
    votingCloses: clock.optional(),
    /** The calendar. A moment left out keeps its value when a plan is changed. */
    ...z.object(calendar).partial().shape,
  })
  .meta({ id: 'SaveElection' });
export type SaveElectionDto = z.infer<typeof SaveElectionDto>;

export const AddCandidateDto = z
  .object({
    /** A member of the cooperative. */
    name: z.string().trim().min(2).max(120),
    position: z.string().trim().min(1),
  })
  .meta({ id: 'AddCandidate' });
export type AddCandidateDto = z.infer<typeof AddCandidateDto>;

export const ReplaceCandidateDto = z
  .object({ name: z.string().trim().min(2).max(120) })
  .meta({ id: 'ReplaceCandidate' });
export type ReplaceCandidateDto = z.infer<typeof ReplaceCandidateDto>;

export const ElectionNoteDto = z
  .object({ note: z.string().trim().max(2000).default('') })
  .meta({ id: 'ElectionNote' });
export type ElectionNoteDto = z.infer<typeof ElectionNoteDto>;

export const ReviewCandidateDto = z
  .object({
    decision: z.enum(['approve', 'claim']),
    /** Required for a claim. */
    reason: z.string().trim().max(2000).default(''),
  })
  .meta({ id: 'ReviewCandidate' });
export type ReviewCandidateDto = z.infer<typeof ReviewCandidateDto>;

export const CastVoteDto = z
  .object({
    /** Position → candidate id ('' to skip). One vote per member and position. */
    choices: z.record(z.string(), z.string()),
  })
  .meta({ id: 'CastVote' });
export type CastVoteDto = z.infer<typeof CastVoteDto>;

/** Ids of the leader criteria the candidate confirms meeting (every required one applying to the election). */
const criteria = z.array(z.string().trim().min(1).max(64)).max(50).default([]);

/** One requirement as the applicant answers it; its wording comes from the plan. */
const evidenceInput = z
  .array(
    z.object({
      /** `n:<index>`, `n:terms` or `p:<index>`. */
      id: z.string().trim().min(1).max(20),
      confirmed: z.boolean().default(false),
      /** A document uploaded first with POST /files. */
      file: z.object({ id: z.uuid() }).optional(),
    }),
  )
  .max(70)
  .default([]);

export const ApplyDto = z
  .object({
    position: z.string().trim().min(1, 'Choose a position.'),
    /** Why you stand: experience, plans. */
    statement: text(2000).default(''),
    criteria,
    evidence: evidenceInput,
    /** Eligibility documents and a passport-style photo (ids from POST /files). */
    files: filesInput,
  })
  .meta({ id: 'ApplyForPosition' });
export type ApplyDto = z.infer<typeof ApplyDto>;

export const NominateDto = z
  .object({
    /** The member proposed: yourself (an application) or another member (who must consent). */
    name: z.string().trim().min(2, 'Choose a member.').max(120),
    position: z.string().trim().min(1, 'Choose a position.'),
    /** Why this person. */
    reason: text(2000).default(''),
    /** When proposing yourself: the criteria you meet. */
    criteria,
    /** When proposing yourself: your answer to each requirement (422 when a required one is missing). */
    evidence: evidenceInput,
    files: filesInput,
  })
  .meta({ id: 'NominateCandidate' });
export type NominateDto = z.infer<typeof NominateDto>;

export const ConsentDto = z
  .object({
    accept: z.boolean(),
    /** Why you refuse (optional). */
    reason: text(2000).default(''),
    /** When accepting: the criteria you meet. */
    criteria,
    /** When accepting: your answer to each requirement, as in an application. */
    evidence: evidenceInput,
    files: filesInput,
  })
  .meta({ id: 'NominationConsent' });
export type ConsentDto = z.infer<typeof ConsentDto>;

export const DecideNominationDto = z
  .object({
    decision: z.enum(['accept', 'decline']),
    /** Required to decline: the member sees it. */
    reason: text(2000).default(''),
  })
  .meta({ id: 'NominationDecision' });
export type DecideNominationDto = z.infer<typeof DecideNominationDto>;

export const WithdrawDto = z
  .object({ reason: text(2000).default('') })
  .meta({ id: 'WithdrawCandidacy' });
export type WithdrawDto = z.infer<typeof WithdrawDto>;

// ── The plan's steps ─────────────────────────────────────────────────────

const requirementInput = z.object({
  /** document: each candidate uploads a file; condition: each one confirms it. */
  kind: z.enum(['document', 'condition']),
  code: z.string().trim().max(40).default('custom'),
  label: z.string().trim().min(2, 'Use 2 characters or more.').max(160),
  required: z.boolean(),
  appliesTo: z.enum(['both', 'board', 'committee']).default('both'),
  /** Certificate of higher education: the lowest accepted level. */
  minimumLevel: z.string().trim().max(60).optional(),
  /** Certificates: at most this many months old. */
  maxAgeMonths: z.number().int().min(1).max(120).optional(),
});

export const SaveRequirementsDto = z
  .object({ requirements: z.array(requirementInput).max(15, 'At most 15 requirements.') })
  .meta({ id: 'SaveElectionRequirements' });
export type SaveRequirementsDto = z.infer<typeof SaveRequirementsDto>;

const planCheck = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(200),
  ok: z.boolean(),
  /** Required (5 characters or more) when the point is not correct. */
  note: text(1000).default(''),
});

export const ElectionStatusChangeDto = z
  .object({
    to: z.enum(STATUS_TARGETS),
    /** Required to postpone, cancel or send a plan back (5 characters or more). */
    reason: text(2000).default(''),
    /** Required to postpone: the new voting day. */
    votingDay: isoDay.optional(),
    /** The Supervisory Committee's checks, when it sends the plan on or back. */
    verification: z.object({ checks: z.array(planCheck).min(1).max(20), note: text(2000).default('') }).optional(),
  })
  .meta({ id: 'ElectionStatusChange' });
export type ElectionStatusChangeDto = z.infer<typeof ElectionStatusChangeDto>;

export const ScreenCandidateDto = z
  .object({
    /** One answer for every requirement of the election. */
    checks: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(20),
          ok: z.boolean(),
          /** Required when the requirement is not fulfilled. */
          note: text(1000).default(''),
        }),
      )
      .max(70),
    /** Required when the applicant does not meet the requirements. */
    note: text(2000).default(''),
  })
  .meta({ id: 'ScreenCandidate' });
export type ScreenCandidateDto = z.infer<typeof ScreenCandidateDto>;

export const evidenceSchema = z.object({
  id: z.string(),
  kind: z.enum(['document', 'condition']),
  label: z.string(),
  required: z.boolean(),
  source: z.enum(['national', 'plan']),
  confirmed: z.boolean(),
  file: fileRefSchema.optional(),
});

const screeningSchema = z.object({
  by: z.string(),
  role: z.string(),
  at: z.string(),
  checks: z.array(z.object({ id: z.string(), label: z.string(), required: z.boolean(), ok: z.boolean(), note: z.string() })),
  outcome: z.enum(['Meets the requirements', 'Does not meet the requirements']),
  note: z.string(),
});

const verificationSchema = z.object({
  by: z.string(),
  role: z.string(),
  at: z.string(),
  outcome: z.enum(['Sent to the Chair', 'Sent back to the Secretary']),
  checks: z.array(z.object({ id: z.string(), label: z.string(), ok: z.boolean(), note: z.string() })),
  note: z.string(),
});

export const CandidateDto = z.object({
  id: z.string(),
  name: z.string(),
  position: z.string(),
  status: z.enum(CANDIDATE_STATUSES),
  /** RCA's claim, or why the proposal was declined. */
  claim: z.string(),
  replaces: z.string(),
  addedBy: z.string(),
  reviewedBy: z.string(),
  /** Counted votes: shown to members once the results are published, to officials once voting is closed. */
  votes: z.number(),
  /** Why the member applied or was proposed. */
  statement: z.string(),
  /** Documents of the application: shown to the candidate, the proposer and the reviewers only. */
  files: z.array(fileRefSchema),
  /** Leader criteria the candidate confirmed meeting. */
  criteria: z.array(z.string()),
  /** '' when the Secretary added the candidate; otherwise the nominee's answer. */
  consent: z.enum(['', 'Pending', 'Given', 'Refused']),
  submittedAt: z.string(),
  withdrawnAt: z.string(),
  withdrawReason: z.string(),
  /** What the applicant gave for each requirement: to the applicant, the Secretary, the Committee and the Board. */
  evidence: z.array(evidenceSchema).optional(),
  /** The Secretary's check of each requirement: to the Secretary, the Committee and the Board. */
  screening: screeningSchema.optional(),
});

/** Where the elected leaders stand with RCA, once the results are published. */
export const SUBMISSION_STATUSES = ['Not submitted', 'Submitted to RCA', 'Approved by RCA', 'Returned with comments'] as const;

export const ElectionDto = recordMetaSchema
  .extend({
    title: z.string(),
    type: z.enum(ELECTION_TYPES),
    positions: z.array(z.string()),
    votingDay: z.string(),
    location: z.string(),
    /** HH:MM in `timeZone`; '' = the whole voting day. */
    votingStart: z.string(),
    votingEnd: z.string(),
    timeZone: z.literal('Africa/Kigali'),
    /** When voting opens and closes, as instants. Voting closes on its own at `closes`. */
    window: z.object({ opens: z.string(), closes: z.string() }),
    /** The same hours as `votingStart` and `votingEnd`. */
    votingOpens: z.string(),
    votingCloses: z.string(),
    /** Last day to apply ('' = not set); its hour is in `applicationsClose`. */
    applicationDeadline: z.string(),
    /** The calendar: YYYY-MM-DDTHH:mm in `timeZone`, '' = not set. */
    ...z.object(Object.fromEntries(Object.keys(calendar).map((key) => [key, z.string()])) as Record<keyof typeof calendar, z.ZodString>).shape,
    /** What candidates provide on top of the national criteria. */
    requirements: z.array(
      z.object({
        kind: z.enum(['document', 'condition']),
        code: z.string(),
        label: z.string(),
        required: z.boolean(),
        appliesTo: z.enum(['both', 'board', 'committee']),
        minimumLevel: z.string().optional(),
        maxAgeMonths: z.number().optional(),
      }),
    ),
    /** The Supervisory Committee's last check of the plan; to those who prepare or follow elections. */
    verification: verificationSchema.optional(),
    /** Members may apply or propose candidates now. */
    proposalsOpen: z.boolean(),
    status: z.enum(ELECTION_STATUSES),
    /**
     * The list once published (earlier to the Board and RCA), plus your own
     * applications, proposals and nominations at every stage.
     */
    candidates: z.array(CandidateDto),
    /** Your own ballots only (the positions you voted for). Ballots are secret. */
    ballots: z.array(z.object({ voter: z.string(), position: z.string(), at: z.string(), receipt: z.string() })),
    /** Members who voted. */
    turnout: z.number(),
    eligible: z.number(),
    /** Members who confirmed they take part (the participation register). */
    participants: z.number(),
    /** Your own participation confirmation. */
    participation: z.object({ reference: z.string(), at: z.string() }).nullable(),
    /** Leader criteria that apply to this election (candidates confirm the required ones). */
    criteria: z.array(z.object({ id: z.string(), text: z.string(), required: z.boolean() })),
    /**
     * The last note of whoever sent the plan or the list back, for those who
     * prepare or review it; why it was postponed or cancelled, for everyone.
     */
    note: z.string(),
    planPublishedBy: z.string(),
    planPublishedAt: z.string(),
    publishedBy: z.string(),
    publishedAt: z.string(),
    openedAt: z.string(),
    closedAt: z.string(),
    /** Who closed the vote, or that it closed automatically. */
    closedBy: z.string(),
    /** The Supervisory Committee's check of the count, needed before the results are published. */
    resultsCheckedBy: z.string(),
    resultsCheckedAt: z.string(),
    resultsNote: z.string(),
    resultsPublishedBy: z.string(),
    resultsPublishedAt: z.string(),
    /** The elected leaders with RCA. */
    leadersStatus: z.enum(SUBMISSION_STATUSES),
    /** Who acts at this status. */
    step: z.object({ who: z.string(), what: z.string() }),
  })
  .meta({ id: 'Election' });
export type ElectionDto = z.infer<typeof ElectionDto>;

export const ElectionResultDto = z
  .object({ message: z.string(), election: ElectionDto })
  .meta({ id: 'ElectionResult' });

export const VoteResultDto = z
  .object({
    message: z.string(),
    election: ElectionDto,
    /** Confirms that the vote was cast, never for whom. A retry returns the same receipt. */
    receipt: z.object({ reference: z.string(), positions: z.array(z.string()), at: z.string() }),
  })
  .meta({ id: 'VoteResult' });

export const ParticipationResultDto = z
  .object({
    message: z.string(),
    /** Confirmation reference, e.g. ELC-7K2Q9M4D. A second confirmation returns the first one. */
    reference: z.string(),
    at: z.string(),
    election: ElectionDto,
  })
  .meta({ id: 'ParticipationResult' });

// ── Candidates by position ───────────────────────────────────────────────

export const CandidatesByPositionDto = z
  .object({
    position: z.string(),
    candidates: z.array(
      z.object({
        id: z.string(),
        /** The member's record in the register, '' when there is none. */
        memberId: z.string(),
        /** Membership number, e.g. ABK-0204. */
        memberNumber: z.string(),
        name: z.string(),
        appliedAt: z.string(),
        status: z.enum(['Applied', 'Approved', 'Rejected', 'Withdrawn']),
        /** Why it was rejected or withdrawn. */
        reason: z.string(),
      }),
    ),
  })
  .meta({ id: 'CandidatesByPosition' });
export type CandidatesByPositionDto = z.infer<typeof CandidatesByPositionDto>;

// ── Elected leaders sent to RCA ──────────────────────────────────────────

export const SubmitLeadersDto = z
  .object({
    termStart: isoDay,
    /** After `termStart`. */
    termEnd: isoDay,
    note: text(2000).default(''),
  })
  .meta({ id: 'SubmitLeaders' });
export type SubmitLeadersDto = z.infer<typeof SubmitLeadersDto>;

export const DecideLeadersDto = z
  .object({
    decision: z.enum(['approve', 'return']),
    /** Required to return (5 characters or more): the Chair reads them. */
    comments: text(2000).default(''),
  })
  .meta({ id: 'DecideLeaders' });
export type DecideLeadersDto = z.infer<typeof DecideLeadersDto>;

export const LeadersSubmissionDto = z
  .object({
    electionId: z.string(),
    status: z.enum(SUBMISSION_STATUSES),
    /** The winner of each position. Losing candidates are never sent. */
    leaders: z.array(
      z.object({
        position: z.string(),
        memberId: z.string(),
        memberNumber: z.string(),
        name: z.string(),
        votes: z.number(),
        /** Share of the votes cast for the position, 0–100. */
        sharePercent: z.number(),
      }),
    ),
    termStart: z.string(),
    termEnd: z.string(),
    note: z.string(),
    submittedBy: z.string(),
    submittedAt: z.string(),
    reviewedBy: z.string(),
    reviewedAt: z.string(),
    /** RCA's comments. */
    comments: z.string(),
  })
  .meta({ id: 'LeadersSubmission' });
export type LeadersSubmissionDto = z.infer<typeof LeadersSubmissionDto>;

export const LeadersSubmissionResultDto = z
  .object({ message: z.string(), submission: LeadersSubmissionDto })
  .meta({ id: 'LeadersSubmissionResult' });
