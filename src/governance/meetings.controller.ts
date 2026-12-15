import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MeetingsService } from './meetings.service.js';
import {
  AttendanceDto,
  CheckInDto,
  CheckInResultDto,
  InvitationLinkDto,
  MeetingDto,
  MeetingReasonDto,
  MeetingReportDto,
  MyResponseDto,
  QuorumResultDto,
  RespondInvitationDto,
  RespondResultDto,
  ResumeMeetingDto,
  SaveMeetingDto,
  invitationToken,
} from './dto/meeting.dto.js';

const Result = z.object({ message: z.string(), meeting: MeetingDto });

@ApiTags('Governance · Meetings')
@ApiErrors()
@Controller('governance/meetings')
export class MeetingsController {
  constructor(private readonly meetings: MeetingsService) {}

  @Get()
  @Permission('governance.meeting.view', 'governance.invitation.view', 'governance.meeting.schedule', 'governance.attendee.verify')
  @ApiOperation({ summary: 'General assembly and other meetings in your scope, with invitations and attendance' })
  @ApiResult(MeetingDto, { isArray: true })
  list() {
    return this.meetings.list();
  }

  @Post()
  @Permission('governance.meeting.schedule')
  @ApiOperation({ summary: 'Schedule a meeting (saved as a draft; every member is on the invitation list)' })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveMeetingDto }) body: SaveMeetingDto) {
    return this.meetings.create(body);
  }

  @Patch(':id')
  @Permission('governance.meeting.update')
  @ApiOperation({ summary: 'Update a meeting; a new date or time asks invitees to confirm again' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveMeetingDto }) body: SaveMeetingDto) {
    return this.meetings.update(id, body);
  }

  @Post(':id/invitations')
  @HttpCode(200)
  @Permission('governance.meeting.invite')
  @ApiOperation({ summary: 'Send the invitations: the meeting becomes Scheduled' })
  @ApiResult(Result)
  invite(@Param('id', { schema: idParam }) id: string) {
    return this.meetings.sendInvitations(id);
  }

  @Post(':id/postpone')
  @HttpCode(200)
  @Permission('governance.meeting.postpone')
  @ApiOperation({ summary: 'Postpone a scheduled meeting (with the reason)' })
  @ApiResult(Result)
  postpone(@Param('id', { schema: idParam }) id: string, @Body({ schema: MeetingReasonDto }) body: MeetingReasonDto) {
    return this.meetings.postpone(id, body.reason);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Permission('governance.meeting.resume')
  @ApiOperation({ summary: 'Resume a postponed meeting on a new date' })
  @ApiResult(Result)
  resume(@Param('id', { schema: idParam }) id: string, @Body({ schema: ResumeMeetingDto }) body: ResumeMeetingDto) {
    return this.meetings.resume(id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Permission('governance.meeting.update')
  @ApiOperation({ summary: 'Cancel a meeting (with the reason)' })
  @ApiResult(Result)
  cancel(@Param('id', { schema: idParam }) id: string, @Body({ schema: MeetingReasonDto }) body: MeetingReasonDto) {
    return this.meetings.cancel(id, body.reason);
  }

  @Post(':id/respond')
  @HttpCode(200)
  @Permission('governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Accept or decline your invitation, or change your answer (a reason is needed to decline)',
    description:
      'Allowed until the meeting starts (server time, in the meeting\'s time zone): from the start, or once the meeting is no longer Scheduled, the answer is 409. An answer may carry the token of `POST /membership/verify-id` as `verificationToken`: the history then records the member ID as confirmed (a forged or expired token is 403 `MEMBER_ID_INVALID`). Every answer is kept in the response history and gets a receipt; the same answer twice records nothing new. Leaders cannot answer invitations they sent. Accepting is not attendance.',
  })
  @ApiResult(RespondResultDto)
  respond(@Param('id', { schema: idParam }) id: string, @Body({ schema: RespondInvitationDto }) body: RespondInvitationDto) {
    return this.meetings.respond(id, body);
  }

  @Get(':id/my-response')
  @Permission('governance.invitation.view', 'governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Your answer to the invitation, every change of it, and your attendance',
    description: 'Also says when self check-in opens and closes. Only your own answers are listed.',
  })
  @ApiResult(MyResponseDto)
  myResponse(@Param('id', { schema: idParam }) id: string) {
    return this.meetings.myResponse(id);
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @Permission('governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Check in to the meeting yourself (invitees)',
    description:
      'Any invitee, whatever they answered. Open from one hour before the start until the end (3 hours after the start when the meeting has no end time), Africa/Kigali, for a published meeting whose attendance is not verified yet; 409 otherwise, 403 when not invited. A second check-in answers the first one (`status: Already checked in`). Adds you to `present`; the Supervisory Committee still verifies the attendance before the quorum.',
  })
  @ApiResult(CheckInResultDto)
  checkIn(@Param('id', { schema: idParam }) id: string, @Body({ schema: CheckInDto }) body: CheckInDto) {
    return this.meetings.checkIn(id, body);
  }

  @Get(':id/report')
  @Permission('governance.meeting.view', 'governance.invitation.view', 'governance.meeting.schedule', 'governance.attendee.verify')
  @ApiOperation({
    summary: 'The meeting report: schedule, attendance apart from invitation answers, agenda, quorum and published minutes',
    description: 'Minutes appear once validated, and Board-only minutes only for the Board, the Supervisory Committee and oversight. Decline reasons are never in the report.',
  })
  @ApiResult(MeetingReportDto)
  report(@Param('id', { schema: idParam }) id: string) {
    return this.meetings.report(id);
  }

  @Post(':id/attendance')
  @HttpCode(200)
  @Permission('governance.attendee.verify')
  @ApiOperation({ summary: 'Verify the attendees (Supervisory Committee), from the meeting day' })
  @ApiResult(Result)
  attendance(@Param('id', { schema: idParam }) id: string, @Body({ schema: AttendanceDto }) body: AttendanceDto) {
    return this.meetings.recordAttendance(id, body);
  }

  @Post(':id/quorum')
  @HttpCode(200)
  @Permission('governance.quorum.validate')
  @ApiOperation({ summary: 'Validate the quorum (2/3, 3/4 or 1/2); a met quorum completes the meeting' })
  @ApiResult(QuorumResultDto)
  quorum(@Param('id', { schema: idParam }) id: string) {
    return this.meetings.validateQuorum(id);
  }
}

@ApiTags('Governance · Meetings')
@ApiErrors()
@Controller('governance/invitations')
export class InvitationsController {
  constructor(private readonly meetings: MeetingsService) {}

  @Get(':token')
  @Permission('governance.invitation.view', 'governance.meeting.view')
  @ApiOperation({
    summary: 'Open the secure link of an emailed invitation',
    description:
      'Answers the meeting the link was sent for, when it was sent to you and has not expired (a week after the meeting): 404 for a link of someone else or an unknown one, 410 once expired. The link holds no meeting id.',
  })
  @ApiResult(InvitationLinkDto)
  open(@Param('token', { schema: invitationToken }) token: string) {
    return this.meetings.openInvitation(token);
  }
}
