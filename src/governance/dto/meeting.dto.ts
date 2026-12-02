import { z } from 'zod';
import { isoDay, recordMetaSchema } from '../../common/schemas.js';

export const MEETING_TYPES = [
  'General Assembly',
  'Extraordinary General Assembly',
  'Board meeting',
  'Supervisory Committee meeting',
] as const;
export const QUORUM_RULES = ['2/3', '3/4', '1/2'] as const;
export const MEETING_STATUSES = ['Draft', 'Scheduled', 'Postponed', 'Completed', 'Cancelled'] as const;

const time = z.string().regex(/^\d{2}:\d{2}$/, 'Enter the start time.');

export const SaveMeetingDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200),
    description: z.string().trim().max(5000).default(''),
    type: z.enum(MEETING_TYPES, 'Choose the meeting type.'),
    date: isoDay,
    time,
    venue: z.string().trim().min(3, 'Enter where the meeting takes place.').max(200),
    quorumRule: z.enum(QUORUM_RULES, 'Choose the quorum rule.'),
  })
  .meta({ id: 'SaveMeeting' });
export type SaveMeetingDto = z.infer<typeof SaveMeetingDto>;

export const MeetingReasonDto = z
  .object({ reason: z.string().trim().min(5, 'Give the reason (5 characters or more).').max(1000) })
  .meta({ id: 'MeetingReason' });
export type MeetingReasonDto = z.infer<typeof MeetingReasonDto>;

export const ResumeMeetingDto = z
  .object({ date: isoDay, time: time.optional() })
  .meta({ id: 'ResumeMeeting' });
export type ResumeMeetingDto = z.infer<typeof ResumeMeetingDto>;

export const RespondInvitationDto = z
  .object({
    response: z.enum(['Accepted', 'Declined']),
    /** Required when declining. */
    reason: z.string().trim().max(1000).default(''),
  })
  .meta({ id: 'RespondInvitation' });
export type RespondInvitationDto = z.infer<typeof RespondInvitationDto>;

export const AttendanceDto = z
  .object({ present: z.array(z.string().trim().min(1)).max(5000) })
  .meta({ id: 'Attendance' });
export type AttendanceDto = z.infer<typeof AttendanceDto>;

export const InviteeDto = z.object({
  name: z.string(),
  response: z.enum(['Pending', 'Accepted', 'Declined']),
  reason: z.string(),
  respondedAt: z.string(),
});

export const MeetingDto = recordMetaSchema
  .extend({
    title: z.string(),
    description: z.string(),
    type: z.enum(MEETING_TYPES),
    date: z.string(),
    time: z.string(),
    venue: z.string(),
    quorumRule: z.enum(QUORUM_RULES),
    status: z.enum(MEETING_STATUSES),
    invitees: z.array(InviteeDto),
    invitationsSentBy: z.string(),
    invitationsSentAt: z.string(),
    present: z.array(z.string()),
    attendanceVerifiedBy: z.string(),
    quorum: z.enum(['Not yet held', 'Met', 'Not met']),
    quorumValidatedBy: z.string(),
    /** Attendees needed for the quorum rule, e.g. 2/3 of 12 invitees = 8. */
    quorumNeeded: z.number(),
    statusReason: z.string(),
  })
  .meta({ id: 'Meeting' });
export type MeetingDto = z.infer<typeof MeetingDto>;

export const QuorumResultDto = z.object({ meeting: MeetingDto, needed: z.number(), message: z.string() });
