import { z } from 'zod';
import { isoDay, recordMetaSchema } from '../../common/schemas.js';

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
] as const;
export type ElectionStatus = (typeof ELECTION_STATUSES)[number];

export const SaveElectionDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200),
    type: z.enum(ELECTION_TYPES, 'Choose the election type.'),
    positions: z.array(z.string().trim().min(1)).min(1, 'Choose at least one position.').max(10),
    votingDay: isoDay,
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
    /** Position → candidate id. One vote per member and position. */
    choices: z.record(z.string(), z.string()),
  })
  .meta({ id: 'CastVote' });
export type CastVoteDto = z.infer<typeof CastVoteDto>;

export const CandidateDto = z.object({
  id: z.string(),
  name: z.string(),
  position: z.string(),
  status: z.enum(['Proposed', 'Approved', 'Claim', 'Replaced']),
  claim: z.string(),
  replaces: z.string(),
  addedBy: z.string(),
  reviewedBy: z.string(),
  /** Counted votes; shown once voting is closed. */
  votes: z.number(),
});

export const ElectionDto = recordMetaSchema
  .extend({
    title: z.string(),
    type: z.enum(ELECTION_TYPES),
    positions: z.array(z.string()),
    votingDay: z.string(),
    status: z.enum(ELECTION_STATUSES),
    /** Empty until the list is published, unless your role reviews candidates. */
    candidates: z.array(CandidateDto),
    /** Your own ballots only (the positions you voted for). Ballots are secret. */
    ballots: z.array(z.object({ voter: z.string(), position: z.string(), at: z.string() })),
    /** Members who voted. */
    turnout: z.number(),
    eligible: z.number(),
    note: z.string(),
    publishedBy: z.string(),
    publishedAt: z.string(),
    /** Who acts at this status. */
    step: z.object({ who: z.string(), what: z.string() }),
  })
  .meta({ id: 'Election' });
export type ElectionDto = z.infer<typeof ElectionDto>;
