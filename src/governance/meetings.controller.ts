import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MEETING_READ_KEYS } from './meeting-access.service.js';
import { MeetingAttendanceService } from './meeting-attendance.service.js';
import { MeetingInvitationsService } from './meeting-invitations.service.js';
import { MeetingStepsService } from './meeting-steps.service.js';
import { MeetingsService } from './meetings.service.js';
import {
  AttendanceDto,
  AttendanceTimesDto,
  CheckInDto,
  CheckInResultDto,
  CheckOutResultDto,
  ConveneMeetingDto,
  InvitationAudienceDto,
  InvitationLinkDto,
  InviteDto,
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
  constructor(
    private readonly meetings: MeetingsService,
    private readonly steps: MeetingStepsService,
    private readonly invitations: MeetingInvitationsService,
    private readonly attendances: MeetingAttendanceService,
  ) {}

  @Get()
  @Permission(...MEETING_READ_KEYS)
  @ApiOperation({
    summary: 'The meetings you may see, with their invitations and attendance',
    description:
      'The Secretary and the Chairperson see every meeting of the cooperative. Anyone else sees a meeting once it is published, when they are invited; the Supervisory Committee also the other published ones, whose attendance it verifies, and oversight the general assemblies.',
  })
  @ApiResult(MeetingDto, { isArray: true })
  list() {
    return this.meetings.list();
  }

  @Post()
  @Permission('governance.meeting.schedule')
  @ApiOperation({
    summary: 'Prepare a meeting (BOD Secretary): saved as a draft, nobody is invited yet',
    description:
      'Nine types. The three general assemblies have the quorum of the law (another `quorumRule` is 400), and those of March and October are held in their month. `inviteAudience` says who is asked to come; the type has the last word when the meeting is published.',
  })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveMeetingDto }) body: SaveMeetingDto) {
    return this.meetings.create(body);
  }

  @Patch(':id')
  @Permission('governance.meeting.schedule', 'governance.meeting.invite', 'governance.meeting.update')
  @ApiOperation({
    summary: 'Change a meeting',
    description:
      'The Secretary while it is a draft or sent back; the Chairperson while confirming it and once it is published (or postponed). 409 once it has started. Invitees are told of a change after publishing, and answer again when the date or time changes.',
  })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveMeetingDto }) body: SaveMeetingDto) {
    return this.meetings.update(id, body);
  }

  @Post(':id/send')
  @HttpCode(200)
  @Permission('governance.meeting.schedule')
  @ApiOperation({ summary: 'Send the meeting to the Chairperson to confirm and publish (needs an agenda)' })
  @ApiResult(Result)
  send(@Param('id', { schema: idParam }) id: string) {
    return this.steps.send(id);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Permission('governance.meeting.invite')
  @ApiOperation({
    summary: 'Approve and publish the meeting: the invitations go out (Chairperson)',
    description:
      'The server sets who is invited from the type: every member for an assembly, the committee for its own meeting, the Board (or the members chosen) for a Board meeting. Answers close at 17:00 the day before, unless the meeting says otherwise.',
  })
  @ApiResult(Result)
  publish(@Param('id', { schema: idParam }) id: string) {
    return this.steps.publish(id);
  }

  @Post(':id/revert')
  @HttpCode(200)
  @Permission('governance.meeting.invite')
  @ApiOperation({ summary: 'Send the meeting back to the Secretary, with what must change' })
  @ApiResult(Result)
  revert(@Param('id', { schema: idParam }) id: string, @Body({ schema: MeetingReasonDto }) body: MeetingReasonDto) {
    return this.steps.revert(id, body.reason);
  }

  @Post(':id/convene')
  @HttpCode(200)
  @Permission('governance.meeting.invite')
  @ApiOperation({
    summary: 'Approve the agenda and convene the meeting, or return it (Chairperson)',
    description: 'One address for both answers: `approve` does what `/publish` does, `return` what `/revert` does. Returning needs the reason.',
  })
  @ApiResult(Result)
  convene(@Param('id', { schema: idParam }) id: string, @Body({ schema: ConveneMeetingDto }) body: ConveneMeetingDto) {
    return body.decision === 'approve' ? this.steps.publish(id) : this.steps.revert(id, body.reason);
  }

  @Post(':id/invitations')
  @HttpCode(200)
  @Permission('governance.meeting.invite')
  @ApiOperation({
    summary: 'Invite an audience, or the people the meeting already says (no body)',
    description:
      'Publishes a meeting that waits for the Chairperson. On a published one it adds only the people not invited yet; who may be invited still depends on the type. 400 names people who are not active in the cooperative.',
  })
  @ApiResult(Result)
  invite(@Param('id', { schema: idParam }) id: string, @Body({ schema: InviteDto }) body: InviteDto) {
    return this.steps.invite(id, body);
  }

  @Post(':id/postpone')
  @HttpCode(200)
  @Permission('governance.meeting.postpone')
  @ApiOperation({ summary: 'Postpone a scheduled meeting (with the reason)' })
  @ApiResult(Result)
  postpone(@Param('id', { schema: idParam }) id: string, @Body({ schema: MeetingReasonDto }) body: MeetingReasonDto) {
    return this.steps.postpone(id, body.reason);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @Permission('governance.meeting.resume')
  @ApiOperation({ summary: 'Resume a postponed meeting on a new date' })
  @ApiResult(Result)
  resume(@Param('id', { schema: idParam }) id: string, @Body({ schema: ResumeMeetingDto }) body: ResumeMeetingDto) {
    return this.steps.resume(id, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Permission('governance.meeting.update')
  @ApiOperation({ summary: 'Cancel a meeting (with the reason)' })
  @ApiResult(Result)
  cancel(@Param('id', { schema: idParam }) id: string, @Body({ schema: MeetingReasonDto }) body: MeetingReasonDto) {
    return this.steps.cancel(id, body.reason);
  }

  @Post(':id/start')
  @HttpCode(200)
  @Permission('governance.meeting.update')
  @ApiOperation({ summary: 'Start the meeting, on its day (Chairperson)' })
  @ApiResult(Result)
  start(@Param('id', { schema: idParam }) id: string) {
    return this.steps.start(id);
  }

  @Post(':id/held')
  @HttpCode(200)
  @Permission('governance.meeting.update')
  @ApiOperation({ summary: 'Mark the meeting held: everyone still inside is checked out, and the minutes can be taken' })
  @ApiResult(Result)
  held(@Param('id', { schema: idParam }) id: string) {
    return this.steps.held(id);
  }

  @Post(':id/respond')
  @HttpCode(200)
  @Permission('governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Accept or decline your invitation, or change your answer (a reason is needed to decline)',
    description:
      'Allowed until the answer deadline of the meeting (server time): after it, or once the meeting is no longer Scheduled, the answer is 409. An answer may carry the token of `POST /membership/verify-id` as `verificationToken`: the history then records the member ID as confirmed (a forged or expired token is 403 `MEMBER_ID_INVALID`). Every answer is kept in the response history and gets a receipt; the same answer twice records nothing new. Everyone invited answers, the Chairperson who published it too. Accepting is not attendance.',
  })
  @ApiResult(RespondResultDto)
  respond(@Param('id', { schema: idParam }) id: string, @Body({ schema: RespondInvitationDto }) body: RespondInvitationDto) {
    return this.invitations.respond(id, body);
  }

  @Get(':id/my-response')
  @Permission('governance.invitation.view', 'governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Your answer to the invitation, every change of it, and your attendance',
    description: 'Also says when self check-in opens and closes. Only your own answers are listed.',
  })
  @ApiResult(MyResponseDto)
  myResponse(@Param('id', { schema: idParam }) id: string) {
    return this.invitations.myResponse(id);
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @Permission('governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({
    summary: 'Check in to the meeting yourself (invitees)',
    description:
      'Any invitee, whatever they answered. Open from one hour before the start until the end (3 hours after the start when the meeting has no end time), Africa/Kigali, or while the Chairperson keeps the meeting in progress, as long as the attendance is not verified; 409 otherwise, 403 when not invited. A second check-in answers the first one (`status: Already checked in`). Adds you to `present`; the Supervisory Committee still verifies the attendance before the quorum.',
  })
  @ApiResult(CheckInResultDto)
  checkIn(@Param('id', { schema: idParam }) id: string, @Body({ schema: CheckInDto }) body: CheckInDto) {
    return this.attendances.checkIn(id, body);
  }

  @Post(':id/check-out')
  @HttpCode(200)
  @Permission('governance.invitation.accept', 'governance.invitation.decline')
  @ApiOperation({ summary: 'Check yourself out when you leave (409 when not checked in, or already out)' })
  @ApiResult(CheckOutResultDto)
  checkOut(@Param('id', { schema: idParam }) id: string) {
    return this.attendances.checkOut(id);
  }

  @Post(':id/attendance-times')
  @HttpCode(200)
  @Permission('governance.attendee.verify', 'governance.meeting.schedule')
  @ApiOperation({
    summary: 'Record or correct when one invitee came and left (BOD Secretary or Supervisory Committee)',
    description:
      '`inAt: ""` removes the check-in. Open from an hour before the start until the attendance is verified; check-outs stay open while the meeting is in progress. 400 for a time still to come or a check-out before the check-in.',
  })
  @ApiResult(Result)
  attendanceTimes(@Param('id', { schema: idParam }) id: string, @Body({ schema: AttendanceTimesDto }) body: AttendanceTimesDto) {
    return this.attendances.recordTimes(id, body);
  }

  @Get(':id/report')
  @Permission(...MEETING_READ_KEYS)
  @ApiOperation({
    summary: 'The meeting report: schedule, attendance apart from invitation answers, agenda, quorum and published minutes',
    description: 'Minutes appear once validated, for the people who attended or were given them. Decline reasons are never in the report. 403 when you were not invited.',
  })
  @ApiResult(MeetingReportDto)
  report(@Param('id', { schema: idParam }) id: string) {
    return this.meetings.report(id);
  }

  @Post(':id/attendance')
  @HttpCode(200)
  @Permission('governance.attendee.verify')
  @ApiOperation({ summary: 'Verify the attendees (Supervisory Committee), once the meeting has started' })
  @ApiResult(Result)
  attendance(@Param('id', { schema: idParam }) id: string, @Body({ schema: AttendanceDto }) body: AttendanceDto) {
    return this.attendances.verify(id, body);
  }

  @Post(':id/quorum')
  @HttpCode(200)
  @Permission('governance.quorum.validate')
  @ApiOperation({ summary: 'Validate the quorum (2/3, 3/4 or 1/2) from the verified attendance' })
  @ApiResult(QuorumResultDto)
  quorum(@Param('id', { schema: idParam }) id: string) {
    return this.attendances.validateQuorum(id);
  }
}

@ApiTags('Governance · Meetings')
@ApiErrors()
@Controller('governance/invitations')
export class InvitationsController {
  constructor(private readonly invitations: MeetingInvitationsService) {}

  @Get(':token')
  @Permission('governance.invitation.view', 'governance.meeting.view')
  @ApiOperation({
    summary: 'Open the secure link of an emailed invitation',
    description:
      'Answers the meeting the link was sent for, when it was sent to you and has not expired (a week after the meeting): 404 for a link of someone else or an unknown one, 410 once expired. The link holds no meeting id.',
  })
  @ApiResult(InvitationLinkDto)
  open(@Param('token', { schema: invitationToken }) token: string) {
    return this.invitations.openInvitation(token);
  }
}

@ApiTags('Governance · Meetings')
@ApiErrors()
@Controller('governance/invitation-audiences')
export class InvitationAudiencesController {
  constructor(private readonly meetings: MeetingsService) {}

  @Get()
  @Permission('governance.meeting.schedule', 'governance.meeting.update', 'governance.meeting.invite')
  @ApiOperation({ summary: 'The groups a meeting may invite, with how many active people each has' })
  @ApiResult(InvitationAudienceDto, { isArray: true })
  list() {
    return this.meetings.audiences();
  }
}
