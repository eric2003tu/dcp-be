import { z } from 'zod';
import { fileRefSchema, filesInput, isoDay, recordMetaSchema } from '../../common/schemas.js';
import { ACTION_STATUSES, MINUTES_AUDIENCES, RESOLUTION_DECISIONS } from '../minutes-rules.js';

export const MINUTES_STATUSES = ['Draft', 'Pending validation', 'Returned', 'Validated'] as const;

const count = z.int().min(0).max(100_000);
const votesSchema = z.object({ for: count, against: count, abstain: count });
const agendaItem = z.string().trim().max(300);
const resolutionText = z.string().trim().min(1).max(2000);

/** What the minutes say. Every part may be left out when changing them: it is then kept. */
const content = {
  /** The general points of the discussion (older forms: the whole discussion). */
  summary: z.string().trim().max(20_000),
  /** Decisions and resolutions: the text alone, or with its decision, votes and agenda item. */
  resolutions: z
    .array(
      z.union([
        resolutionText,
        z.object({
          text: resolutionText,
          decision: z.enum(RESOLUTION_DECISIONS, 'Say whether it was adopted, rejected or deferred.').default('Adopted'),
          votes: votesSchema.nullish(),
          agendaItem: agendaItem.default(''),
        }),
      ]),
    )
    .max(100),
  /** One summary per agenda item discussed; `item` is the item as it is on the agenda. */
  agendaDiscussions: z.array(z.object({ item: agendaItem.min(1), summary: z.string().trim().max(10_000) })).max(30),
  /** Invitees who sent apologies, beyond those who declined the invitation. */
  apologies: z.array(z.object({ name: z.string().trim().min(1).max(200), reason: z.string().trim().max(500).default('') })).max(500),
  actionItems: z
    .array(
      z.object({
        task: z.string().trim().min(1).max(500),
        owner: z.string().trim().min(1, 'Every action item needs a responsible person.').max(120),
        due: isoDay,
        /** Kept as it is when left out. */
        status: z.enum(ACTION_STATUSES).optional(),
        agendaItem: agendaItem.optional(),
        urgent: z.boolean().optional(),
      }),
    )
    .max(100),
  /** The cooperative's own reference, e.g. 054.USC/MC/2/2015. */
  reference: z.string().trim().max(60),
  openingRemarks: z.string().trim().max(5000),
  /** Empty: all members after a general assembly, the Board otherwise. */
  audience: z.union([z.enum(MINUTES_AUDIENCES), z.literal('')]),
};

export const SaveMinutesDto = z
  .object({
    meetingId: z.string().trim().min(1, 'Choose the meeting.'),
    summary: content.summary.default(''),
    resolutions: content.resolutions.default([]),
    agendaDiscussions: content.agendaDiscussions.default([]),
    apologies: content.apologies.default([]),
    actionItems: content.actionItems.default([]),
    reference: content.reference.default(''),
    openingRemarks: content.openingRemarks.default(''),
    files: filesInput,
    audience: content.audience.default(''),
    /** Send for validation (needs at least one resolution) instead of saving a draft. */
    submit: z.boolean().default(false),
  })
  .meta({ id: 'SaveMinutes' });
export type SaveMinutesDto = z.infer<typeof SaveMinutesDto>;

export const UpdateMinutesDto = z
  .object({ ...content, meetingId: z.string().trim().min(1), files: filesInput.unwrap(), submit: z.boolean() })
  .partial()
  .meta({ id: 'UpdateMinutes' });
export type UpdateMinutesDto = z.infer<typeof UpdateMinutesDto>;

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

export const ShareMinutesDto = z
  .object({
    channels: z.array(z.enum(['in-app', 'email', 'sms'], 'Choose in-app, email or SMS.')).min(1, 'Choose how to share the resolutions.'),
    message: z.string().trim().max(500, 'Keep the message under 500 characters.').default(''),
  })
  .meta({ id: 'ShareMinutes' });
export type ShareMinutesDto = z.infer<typeof ShareMinutesDto>;

export const ShareResultDto = z.object({ message: z.string(), recipients: z.number() }).meta({ id: 'ShareResult' });

export const EmailMinutesDto = z
  .object({
    /** 1 to 20 distinct addresses, inside DCS or not; nobody sees the others. Wrong ones are named in a 422. */
    to: z.array(z.string().max(320)).max(200),
    message: z.string().trim().max(2000, 'Keep the message under 2,000 characters.').default(''),
    attach: z.literal('pdf').default('pdf'),
  })
  .meta({ id: 'EmailMinutes' });
export type EmailMinutesDto = z.infer<typeof EmailMinutesDto>;

export const AskMinutesDto = z
  .object({ reason: z.string().trim().min(5, 'Say why you need the minutes (5 characters or more).').max(1000) })
  .meta({ id: 'AskMinutes' });
export type AskMinutesDto = z.infer<typeof AskMinutesDto>;

export const AnswerMinutesRequestDto = z
  .object({
    decision: z.enum(['share', 'refuse'], 'Share the minutes or refuse.'),
    /** Required when refusing. */
    answer: z.string().trim().max(1000).default(''),
  })
  .refine((value) => value.decision === 'share' || value.answer.length >= 5, {
    path: ['answer'],
    message: 'Give the reason for refusing (5 characters or more).',
  })
  .meta({ id: 'AnswerMinutesRequest' });
export type AnswerMinutesRequestDto = z.infer<typeof AnswerMinutesRequestDto>;

export const ActionItemDto = z.object({
  id: z.string(),
  task: z.string(),
  owner: z.string(),
  due: z.string(),
  status: z.enum(ACTION_STATUSES),
  agendaItem: z.string(),
  urgent: z.boolean(),
  done: z.boolean(),
  doneBy: z.string(),
  doneAt: z.string(),
});

export const MinutesRequestDto = z.object({
  name: z.string(),
  reason: z.string(),
  at: z.string(),
  status: z.enum(['Waiting', 'Shared', 'Refused']),
  answeredBy: z.string(),
  answer: z.string(),
});

export const MinutesDto = recordMetaSchema
  .extend({
    meetingId: z.string(),
    meetingTitle: z.string(),
    /**
     * `true` for an invitee who missed the meeting and was not given the
     * minutes: they learn that the minutes exist and may ask for them, with
     * every content field empty.
     */
    restricted: z.boolean(),
    reference: z.string(),
    /** When the meeting really started and ended ('' when not recorded). */
    startedAt: z.string(),
    endedAt: z.string(),
    openingRemarks: z.string(),
    summary: z.string(),
    agendaDiscussions: z.array(z.object({ item: z.string(), summary: z.string() })),
    resolutions: z.array(z.string()),
    /** The same resolutions, in order, with their decision, votes and agenda item. */
    resolutionDetails: z.array(
      z.object({ text: z.string(), decision: z.enum(RESOLUTION_DECISIONS), votes: votesSchema.nullable(), agendaItem: z.string() }),
    ),
    actionItems: z.array(ActionItemDto),
    apologies: z.array(z.object({ name: z.string(), reason: z.string() })),
    /** The people recorded present, with the office each holds in DCS. */
    attendees: z.array(z.object({ name: z.string(), designation: z.string() })),
    attachments: z.array(z.string()),
    files: z.array(fileRefSchema),
    audience: z.enum(MINUTES_AUDIENCES),
    status: z.enum(MINUTES_STATUSES),
    takenBy: z.string(),
    reviewedBy: z.string(),
    reviewedAt: z.string(),
    validatedBy: z.string(),
    validatedAt: z.string(),
    returnReason: z.string(),
    /** People who missed the meeting and were given the minutes. */
    sharedWith: z.array(z.string()),
    /** Every request for the Secretary; for anyone else, their own. */
    requests: z.array(MinutesRequestDto),
  })
  .meta({ id: 'Minutes' });
export type MinutesDto = z.infer<typeof MinutesDto>;
