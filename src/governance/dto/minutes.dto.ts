import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, recordMetaSchema } from '../../common/schemas.js';

export const MINUTES_AUDIENCES = ['All members', 'Board of Directors'] as const;
export const MINUTES_STATUSES = ['Draft', 'Pending validation', 'Returned', 'Validated'] as const;

export const SaveMinutesDto = z
  .object({
    meetingId: z.string().trim().min(1, 'Choose the meeting.'),
    summary: z.string().trim().min(10, 'Summarise the discussion (10 characters or more).').max(20_000),
    /** Decisions and resolutions, one per entry. */
    resolutions: z.array(z.string().trim().min(1).max(2000)).max(100).default([]),
    actionItems: z
      .array(
        z.object({
          task: z.string().trim().min(1).max(500),
          owner: z.string().trim().min(1, 'Every action item needs a responsible person.').max(120),
          due: isoDay,
        }),
      )
      .max(100)
      .default([]),
    files: filesInput,
    /** Empty: the Board for board meetings, all members otherwise. */
    audience: z.union([z.enum(MINUTES_AUDIENCES), z.literal('')]).default(''),
    /** Send for validation (needs at least one resolution) instead of saving a draft. */
    submit: z.boolean().default(false),
  })
  .refine((body) => !body.submit || body.resolutions.length > 0, {
    path: ['resolutions'],
    message: 'Record at least one decision before submitting.',
  })
  .meta({ id: 'SaveMinutes' });
export type SaveMinutesDto = z.infer<typeof SaveMinutesDto>;

export const MinutesDecisionDto = z
  .object({
    decision: z.enum(['validate', 'return']),
    /** Required when returning: what must be corrected. */
    reason: z.string().trim().max(2000).default(''),
  })
  .meta({ id: 'MinutesDecision' });
export type MinutesDecisionDto = z.infer<typeof MinutesDecisionDto>;

export const ActionItemDoneDto = z.object({ done: z.boolean() }).meta({ id: 'ActionItemDone' });
export type ActionItemDoneDto = z.infer<typeof ActionItemDoneDto>;

export const ActionItemDto = z.object({
  id: z.string(),
  task: z.string(),
  owner: z.string(),
  due: z.string(),
  done: z.boolean(),
  doneBy: z.string(),
  doneAt: z.string(),
});

export const MinutesDto = recordMetaSchema
  .extend({
    meetingId: z.string(),
    meetingTitle: z.string(),
    summary: z.string(),
    resolutions: z.array(z.string()),
    actionItems: z.array(ActionItemDto),
    attachments: z.array(z.string()),
    files: z.array(fileRefSchema),
    audience: z.enum(MINUTES_AUDIENCES),
    status: z.enum(MINUTES_STATUSES),
    takenBy: z.string(),
    reviewedBy: z.string(),
    validatedBy: z.string(),
    validatedAt: z.string(),
    returnReason: z.string(),
  })
  .meta({ id: 'Minutes' });
export type MinutesDto = z.infer<typeof MinutesDto>;
