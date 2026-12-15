import { z } from 'zod';
import { isoDay, recordMetaSchema } from '../../common/schemas.js';
import { DEFAULT_TIME_ZONE, TIME_ZONES } from '../meeting-time.js';

export const MEETING_TYPES = [
  'General Assembly',
  'Extraordinary General Assembly',
  'Board meeting',
  'Supervisory Committee meeting',
] as const;
export const QUORUM_RULES = ['2/3', '3/4', '1/2'] as const;
export const MEETING_STATUSES = ['Draft', 'Scheduled', 'Postponed', 'Completed', 'Cancelled'] as const;
export const RESPONSES = ['Pending', 'Accepted', 'Declined'] as const;
/** Where an answer came from. The web is the only channel today (no SMS or USSD gateway). */
export const RESPONSE_CHANNELS = ['web', 'ussd', 'sms'] as const;
/** How attendance was recorded: the person checked in on the web, or the Supervisory Committee recorded it. */
export const ATTENDANCE_METHODS = ['web', 'committee'] as const;
export const ATTENDANCE_STATUSES = ['Attended', 'Absent', 'Excused', 'Not checked in'] as const;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter the start time.');
const endTime = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter the end time as HH:MM.'), z.literal('')]);
const person = z.string().trim().max(200).default('');
/** Optional proof from `POST /membership/verify-id` that the person confirmed their member ID (must be valid when sent). */
const verificationToken = z.string().trim().max(2000).optional();

export const SaveMeetingDto = z
  .object({
    title: z.string().trim().min(5, 'Write a title of at least 5 characters.').max(200),
    /** Instructions for the invitees. */
    description: z.string().trim().max(5000).default(''),
    type: z.enum(MEETING_TYPES, 'Choose the meeting type.'),
    date: isoDay,
    time,
    /** HH:MM the same day, after the start; '' when not set (the meeting then counts 3 hours). */
    endTime: endTime.default(''),
    timeZone: z.enum(TIME_ZONES, 'Choose the time zone.').default(DEFAULT_TIME_ZONE),
    venue: z.string().trim().min(3, 'Enter where the meeting takes place.').max(200),
    quorumRule: z.enum(QUORUM_RULES, 'Choose the quorum rule.'),
    /** Agenda items, in order. */
    agenda: z.array(z.string().trim().min(1, 'An agenda item cannot be empty.').max(300, 'Keep each agenda item under 300 characters.')).max(30, 'Keep the agenda to 30 items.').default([]),
    /** A person of the cooperative. */
    chairperson: person,
    /** A person of the cooperative. */
    minuteTaker: person,
    /** https link to join online; '' for a meeting in person only. */
    onlineLink: z
      .union([z.string().trim().max(500).regex(/^https:\/\/[^\s/$.?#][^\s]*$/i, 'The online link must start with https://.'), z.literal('')])
      .default(''),
  })
  .refine((value) => !value.endTime || value.endTime > value.time, {
    path: ['endTime'],
    message: 'The end time must be after the start time.',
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
    /** The token of `POST /membership/verify-id`, when the person confirmed their member ID. */
    verificationToken,
  })
  .meta({ id: 'RespondInvitation' });
export type RespondInvitationDto = z.infer<typeof RespondInvitationDto>;

export const AttendanceDto = z
  .object({ present: z.array(z.string().trim().min(1)).max(5000) })
  .meta({ id: 'Attendance' });
export type AttendanceDto = z.infer<typeof AttendanceDto>;

export const CheckInDto = z
  .object({
    /** `web` ("self" is read as web). QR codes are not offered yet. */
    method: z.enum(['web', 'self'], 'Check in on the web (QR codes are not offered yet).').default('web'),
  })
  .meta({ id: 'CheckIn' });
export type CheckInDto = z.infer<typeof CheckInDto>;

export const InviteeDto = z.object({
  name: z.string(),
  response: z.enum(RESPONSES),
  /** Decline reasons are shown to the organisers; others see only their own. */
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
    endTime: z.string(),
    timeZone: z.string(),
    venue: z.string(),
    onlineLink: z.string(),
    agenda: z.array(z.string()),
    chairperson: z.string(),
    minuteTaker: z.string(),
    quorumRule: z.enum(QUORUM_RULES),
    status: z.enum(MEETING_STATUSES),
    invitees: z.array(InviteeDto),
    invitationsSentBy: z.string(),
    invitationsSentAt: z.string(),
    /** Present: self check-ins and the Supervisory Committee's record. */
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

/** The receipt of an answer to an invitation. */
export const ResponseReceiptDto = z
  .object({
    reference: z.string(),
    response: z.enum(['Accepted', 'Declined']),
    at: z.string(),
    channel: z.enum(RESPONSE_CHANNELS),
  })
  .meta({ id: 'ResponseReceipt' });

export const RespondResultDto = z
  .object({ message: z.string(), meeting: MeetingDto, receipt: ResponseReceiptDto })
  .meta({ id: 'RespondResult' });

export const ResponseChangeDto = z.object({
  reference: z.string(),
  from: z.enum(RESPONSES),
  to: z.enum(['Accepted', 'Declined']),
  at: z.string(),
  channel: z.enum(RESPONSE_CHANNELS),
  reason: z.string(),
  /** Whether the member ID was confirmed for this answer. */
  memberIdConfirmed: z.boolean(),
});

export const MyAttendanceDto = z.object({
  status: z.enum(['Attended', 'Absent']),
  method: z.enum(ATTENDANCE_METHODS),
  at: z.string(),
  reference: z.string(),
  recordedBy: z.string(),
});

export const MyResponseDto = z
  .object({
    current: z.object({ response: z.enum(RESPONSES), reason: z.string(), at: z.string() }),
    /** Every answer, oldest first. */
    history: z.array(ResponseChangeDto),
    /** Your attendance record, or null when none was recorded yet. */
    attendance: MyAttendanceDto.nullable(),
    /** When self check-in opens and closes (ISO), in server time. */
    checkIn: z.object({ opensAt: z.string(), closesAt: z.string() }),
  })
  .meta({ id: 'MyResponse' });
export type MyResponseDto = z.infer<typeof MyResponseDto>;

export const CheckInResultDto = z
  .object({
    message: z.string(),
    /** `Already checked in`: an earlier check-in, whose time and reference are given. */
    status: z.enum(['Checked in', 'Already checked in']),
    at: z.string(),
    reference: z.string(),
    meeting: MeetingDto,
  })
  .meta({ id: 'CheckInResult' });

export const InvitationLinkDto = z
  .object({ meetingId: z.string() })
  .meta({ id: 'InvitationLink' });

export const invitationToken = z.string().trim().regex(/^[A-Za-z0-9_-]{20,100}$/, 'This invitation link is not valid.');

/** The meeting report (spec §13): scheduled times, attendance apart from answers, agenda, resolutions, approval. */
export const MeetingReportDto = z
  .object({
    meeting: z.object({
      id: z.string(),
      title: z.string(),
      type: z.enum(MEETING_TYPES),
      cooperativeId: z.string(),
      cooperative: z.string(),
      date: z.string(),
      scheduledStart: z.string(),
      /** '' when the meeting has no end time. */
      scheduledEnd: z.string(),
      timeZone: z.string(),
      venue: z.string(),
      onlineLink: z.string(),
      status: z.enum(MEETING_STATUSES),
      statusReason: z.string(),
      description: z.string(),
    }),
    chairperson: z.string(),
    minuteTaker: z.string(),
    agenda: z.array(z.string()),
    invitations: z.object({
      invited: z.number(),
      accepted: z.number(),
      declined: z.number(),
      pending: z.number(),
      sentBy: z.string(),
      sentAt: z.string(),
    }),
    attendance: z.object({
      list: z.array(
        z.object({
          name: z.string(),
          /** Excused: declined in advance and did not attend. */
          status: z.enum(ATTENDANCE_STATUSES),
          method: z.union([z.enum(ATTENDANCE_METHODS), z.literal('')]),
          at: z.string(),
        }),
      ),
      attended: z.number(),
      absent: z.number(),
      excused: z.number(),
      notCheckedIn: z.number(),
      verifiedBy: z.string(),
    }),
    quorum: z.object({
      rule: z.enum(QUORUM_RULES),
      needed: z.number(),
      status: z.enum(['Not yet held', 'Met', 'Not met']),
      validatedBy: z.string(),
    }),
    /** Validated (published) minutes the reader may see; null before. */
    minutes: z
      .object({
        id: z.string(),
        summary: z.string(),
        resolutions: z.array(z.string()),
        actionItems: z.array(z.object({ task: z.string(), owner: z.string(), due: z.string(), done: z.boolean() })),
        takenBy: z.string(),
        validatedBy: z.string(),
        validatedAt: z.string(),
        audience: z.string(),
      })
      .nullable(),
    generatedAt: z.string(),
  })
  .meta({ id: 'MeetingReport' });
export type MeetingReportDto = z.infer<typeof MeetingReportDto>;
