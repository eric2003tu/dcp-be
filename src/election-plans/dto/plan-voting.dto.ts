import { z } from 'zod';
import { ELECTION_PLAN_STATUSES } from '../plan-rules.js';
import { personRefSchema } from './election-plan.dto.js';

export const PlanBallotDto = z
  .object({
    planId: z.string(),
    allowAbstain: z.boolean(),
    votingEnd: z.string(),
    zone: z.string(),
    positions: z.array(
      z.object({
        positionId: z.string(),
        title: z.string(),
        candidates: z.array(z.object({ applicationId: z.string(), name: z.string(), photoUrl: z.string().nullable().optional() })),
        voted: z.boolean().describe('You voted for this position (never for whom)'),
      }),
    ),
  })
  .meta({ id: 'PlanBallot' });
export type PlanBallotDto = z.infer<typeof PlanBallotDto>;

export const PlanVoteDto = z
  .object({
    positionId: z.string().trim().min(1, 'Choose a position.').max(80),
    applicationId: z.string().trim().min(1).max(120).nullable().describe('null = abstain, when the plan allows it'),
  })
  .meta({ id: 'CastPlanVote' });
export type PlanVoteDto = z.infer<typeof PlanVoteDto>;

export const PlanVoteReceiptDto = z
  .object({ reference: z.string(), positionId: z.string(), recordedAt: z.string() })
  .meta({ id: 'PlanVoteReceipt' });
export type PlanVoteReceiptDto = z.infer<typeof PlanVoteReceiptDto>;

export const VotingTallyDto = z
  .object({
    planId: z.string(),
    title: z.string(),
    status: z.enum(ELECTION_PLAN_STATUSES),
    zone: z.string(),
    votingStart: z.string(),
    votingEnd: z.string(),
    eligible: z.number().int(),
    voted: z.array(personRefSchema),
    notVoted: z.array(personRefSchema),
    positions: z
      .array(
        z.object({
          positionId: z.string(),
          title: z.string(),
          seats: z.number().int(),
          abstain: z.number().int(),
          candidates: z.array(z.object({ applicationId: z.string(), name: z.string(), votes: z.number().int() })),
        }),
      )
      .nullable()
      .describe('null while members still vote, so counts never influence the vote'),
  })
  .meta({ id: 'PlanVotingTally' });
export type VotingTallyDto = z.infer<typeof VotingTallyDto>;

export const PlanResultsDto = z
  .object({
    planId: z.string(),
    title: z.string(),
    electionDate: z.string(),
    closedAt: z.string(),
    venue: z.string(),
    zone: z.string(),
    eligible: z.number().int(),
    participation: z.number().int(),
    positions: z.array(
      z.object({
        positionId: z.string(),
        title: z.string(),
        candidates: z.array(
          z.object({
            applicationId: z.string(),
            name: z.string(),
            photoUrl: z.string().nullable().optional(),
            votes: z.number().int(),
            percent: z.number(),
            mark: z.number().nullable(),
            passed: z.boolean(),
          }),
        ),
      }),
    ),
    officer: z
      .object({ voted: z.number().int(), notVoted: z.number().int(), voters: z.array(z.string()) })
      .nullable()
      .optional()
      .describe('Supervisory Committee and Chair: who voted, never what they chose'),
  })
  .meta({ id: 'PlanResults' });
export type PlanResultsDto = z.infer<typeof PlanResultsDto>;
