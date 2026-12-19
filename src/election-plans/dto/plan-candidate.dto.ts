import { z } from 'zod';
import { text } from '../../common/schemas.js';
import { personRefSchema, planFileSchema } from './election-plan.dto.js';

const fileId = z.uuid('Upload the document first.');

// ── Applications ───────────────────────────────────────────────────────

export const APPLICATION_STATUSES = ['Submitted', 'Verified', 'Rejected', 'Qualified', 'Not qualified', 'Withdrawn'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const PlanQueryDto = z.object({ planId: z.string().trim().min(1, 'Choose the election plan.').max(120) });
export type PlanQueryDto = z.infer<typeof PlanQueryDto>;

export const requirementCheckSchema = z
  .object({
    requirementId: z.string(),
    name: z.string(),
    result: z.enum(['pass', 'fail', 'pending']),
    reason: z.string().optional(),
  })
  .meta({ id: 'PlanRequirementCheck' });
export type RequirementCheck = z.infer<typeof requirementCheckSchema>;

export const PlanApplicationInputDto = z
  .object({
    planId: z.string().trim().min(1).max(120),
    positionId: z.string().trim().max(80).default(''),
    documents: z
      .object({ cv: fileId.optional(), certificate: fileId.optional(), discipline: fileId.optional(), criminal: fileId.optional() })
      .default({})
      .describe('Ids of documents uploaded with POST /files'),
    photoFileId: fileId.nullable().default(null),
  })
  .meta({ id: 'PlanApplicationInput' });
export type PlanApplicationInputDto = z.infer<typeof PlanApplicationInputDto>;

export const PlanApplicationDto = z
  .object({
    id: z.string(),
    planId: z.string(),
    planTitle: z.string(),
    positionId: z.string(),
    positionTitle: z.string(),
    candidate: personRefSchema,
    photo: planFileSchema.nullable().optional(),
    documents: z.array(planFileSchema).describe('For the candidate and whoever decides on the application; empty for others'),
    checks: z.array(requirementCheckSchema).describe('Empty for members other than the candidate'),
    status: z.enum(APPLICATION_STATUSES),
    reason: z.string().optional(),
    submittedAt: z.string(),
    outcome: z
      .object({ votes: z.number().int(), percent: z.number(), passed: z.boolean() })
      .nullable()
      .optional()
      .describe('Once the results may be read'),
    suggestions: z.number().int().optional().describe('Members who suggested this person for the position'),
  })
  .meta({ id: 'PlanApplication' });
export type PlanApplicationDto = z.infer<typeof PlanApplicationDto>;
export const PlanApplicationSavedDto = z
  .object({ message: z.string(), application: PlanApplicationDto })
  .meta({ id: 'PlanApplicationSaved' });

// ── Suggestions ────────────────────────────────────────────────────────

export const PlanSuggestDto = z
  .object({
    positionId: z.string().trim().min(1, 'Choose a position.').max(80),
    personId: z.string().trim().min(1, 'Choose a member.').max(120),
  })
  .meta({ id: 'PlanSuggest' });
export type PlanSuggestDto = z.infer<typeof PlanSuggestDto>;

export const PlanSuggestionDto = z
  .object({
    planId: z.string(),
    positionId: z.string(),
    positionTitle: z.string(),
    person: personRefSchema,
    count: z.number().int(),
    mine: z.boolean(),
    applied: z.boolean(),
  })
  .meta({ id: 'PlanSuggestion' });
export type PlanSuggestionDto = z.infer<typeof PlanSuggestionDto>;
export const PlanSuggestedDto = z
  .object({ message: z.string(), positionTitle: z.string(), person: personRefSchema, count: z.number().int() })
  .meta({ id: 'PlanSuggested' });

// ── Committee review ───────────────────────────────────────────────────

const decisionSchema = z.object({
  applicationId: z.string().trim().max(120).default(''),
  decision: z.enum(['Qualified', 'Not qualified']).nullable(),
  failedRequirementIds: z.array(z.string().max(80)).max(50).default([]),
  note: text(1000).optional(),
});
export const CommitteeDecisionDto = decisionSchema.meta({ id: 'PlanCommitteeDecision' });
export type CommitteeDecisionDto = z.infer<typeof CommitteeDecisionDto>;
export const CommitteeDecisionSavedDto = z
  .object({ message: z.string(), decision: CommitteeDecisionDto })
  .meta({ id: 'PlanCommitteeDecisionSaved' });

export const PositionReviewDto = z
  .object({
    planId: z.string(),
    positionId: z.string(),
    positionTitle: z.string(),
    locked: z.boolean().describe('The decisions are final and the members were told'),
    candidates: z.array(PlanApplicationDto),
    decisions: z.array(CommitteeDecisionDto),
  })
  .meta({ id: 'PlanPositionReview' });
export type PositionReviewDto = z.infer<typeof PositionReviewDto>;

export const SubmitReviewDto = z
  .object({ planId: z.string().trim().min(1).max(120), positionId: z.string().trim().min(1, 'Choose a position.').max(80) })
  .meta({ id: 'SubmitPlanReview' });
export type SubmitReviewDto = z.infer<typeof SubmitReviewDto>;
export const ReviewLockedDto = z.object({ message: z.string(), locked: z.boolean() }).meta({ id: 'PlanReviewLocked' });
export const ConfirmCandidatesDto = z.object({ planId: z.string().trim().min(1).max(120) }).meta({ id: 'ConfirmPlanCandidates' });
export type ConfirmCandidatesDto = z.infer<typeof ConfirmCandidatesDto>;

// ── Appeals ────────────────────────────────────────────────────────────

export const APPEAL_STATUSES = ['Submitted', 'Under review', 'Upheld', 'Dismissed'] as const;

export const AppealInputDto = z
  .object({
    applicationId: z.string().trim().min(1, 'Choose the application.').max(120),
    reason: text(2000).default(''),
    fileIds: z.array(fileId).max(10).default([]),
  })
  .meta({ id: 'PlanAppealInput' });
export type AppealInputDto = z.infer<typeof AppealInputDto>;

export const AppealDto = z
  .object({
    id: z.string(),
    applicationId: z.string(),
    planTitle: z.string(),
    positionTitle: z.string(),
    candidate: personRefSchema,
    reason: z.string(),
    documents: z.array(planFileSchema),
    status: z.enum(APPEAL_STATUSES),
    decisionReason: z.string().optional(),
    submittedAt: z.string(),
    decidedAt: z.string().optional(),
    decidedBy: z.string().optional(),
    committeeReasons: z.array(z.string()),
    notified: z.array(z.object({ name: z.string(), role: z.string(), at: z.string() })).describe('Staff told about the appeal'),
  })
  .meta({ id: 'PlanAppeal' });
export type AppealDto = z.infer<typeof AppealDto>;
export const AppealSavedDto = z.object({ message: z.string(), appeal: AppealDto }).meta({ id: 'PlanAppealSaved' });

export const DecideAppealDto = z
  .object({ decision: z.enum(['Upheld', 'Dismissed'], 'Uphold or dismiss the appeal.'), reason: text(2000).default('') })
  .meta({ id: 'DecidePlanAppeal' });
export type DecideAppealDto = z.infer<typeof DecideAppealDto>;
