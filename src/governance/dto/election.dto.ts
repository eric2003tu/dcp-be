import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, optionalDay, recordMetaSchema, text } from '../../common/schemas.js';

export const ELECTION_TYPES = ['Board of Directors', 'Supervisory Committee'] as const;
export type ElectionType = (typeof ELECTION_TYPES)[number];

/** Positions to fill for each type of election. */
export const POSITIONS: Record<ElectionType, string[]> = {
  'Board of Directors': ['Chairperson', 'Vice-Chairperson', 'Secretary', 'Advisor'],
  'Supervisory Committee': ['Chairperson', 'Vice-Chairperson', 'Secretary'],
};

export const ELECTION_STATUSES = [
  'Planning',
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

export const SaveElectionDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200),
    type: z.enum(ELECTION_TYPES, 'Choose the election type.'),
    positions: z.array(z.string().trim().min(1)).min(1, 'Choose at least one position.').max(10),
    votingDay: isoDay,
    /** Where members vote. */
    location: text(200).default(''),
    /** Voting opens at this time on the voting day (Africa/Kigali); '' = from the start of the day. */
    votingStart: clock.default(''),
    /** Voting closes at this time (Africa/Kigali); '' = at the end of the day. Voting closes on its own then. */
    votingEnd: clock.default(''),
    /** Last day to apply or propose candidates; '' = while the list is being prepared. */
    applicationDeadline: optionalDay.default(''),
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

export const ApplyDto = z
  .object({
    position: z.string().trim().min(1, 'Choose a position.'),
    /** Why you stand: experience, plans. */
    statement: text(2000).default(''),
    criteria,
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
});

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
    /** Last day to apply or propose candidates ('' = while the list is being prepared). */
    applicationDeadline: z.string(),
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
    /** The Board's or RCA's last note; only for those who prepare or review the list. */
    note: z.string(),
    publishedBy: z.string(),
    publishedAt: z.string(),
    openedAt: z.string(),
    closedAt: z.string(),
    /** Who closed the vote, or that it closed automatically. */
    closedBy: z.string(),
    resultsPublishedBy: z.string(),
    resultsPublishedAt: z.string(),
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
