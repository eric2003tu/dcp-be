import { z } from 'zod';

export const CRITERION_SCOPES = ['both', 'board', 'committee'] as const;

export const TermLimitDto = z
  .object({
    termYears: z.number().int('Enter a whole number of years, from 1 to 10.').min(1).max(10),
    maxConsecutiveTerms: z.number().int().min(1, 'Enter a number from 1 to 5.').max(5, 'Enter a number from 1 to 5.'),
  })
  .meta({ id: 'TermLimit' });
export type TermLimitDto = z.infer<typeof TermLimitDto>;

export const ShareLimitDto = z
  .object({
    maxSharesPerMember: z
      .number('Enter a whole number of shares, 1 or more.')
      .int('Enter a whole number of shares, 1 or more.')
      .min(1, 'Enter a whole number of shares, 1 or more.')
      .max(10_000, 'Too high.'),
  })
  .meta({ id: 'ShareLimit' });
export type ShareLimitDto = z.infer<typeof ShareLimitDto>;

export const SaveCriterionDto = z
  .object({
    text: z.string().trim().min(5, 'Write the criterion (5 characters or more).').max(160, 'Keep it under 160 characters.'),
    /** Required: a candidate who does not meet it cannot stand. Otherwise recommended. */
    required: z.boolean().default(true),
    appliesTo: z.enum(CRITERION_SCOPES, 'Choose who the criterion applies to.').default('both'),
  })
  .meta({ id: 'SaveCriterion' });
export type SaveCriterionDto = z.infer<typeof SaveCriterionDto>;

export const CriterionDto = z.object({
  id: z.string(),
  text: z.string(),
  required: z.boolean(),
  appliesTo: z.enum(CRITERION_SCOPES),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export const GovernanceRulesDto = z
  .object({
    termYears: z.number(),
    maxConsecutiveTerms: z.number(),
    termUpdatedBy: z.string(),
    termUpdatedAt: z.string(),
    criteria: z.array(CriterionDto),
    /** Shares one member may hold in a cooperative, set by RCA. */
    maxSharesPerMember: z.number(),
    sharesUpdatedBy: z.string(),
    sharesUpdatedAt: z.string(),
  })
  .meta({ id: 'GovernanceRules' });
