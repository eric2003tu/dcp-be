import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MeetingsService } from './meetings.service.js';
import {
  AttendanceDto,
  MeetingDto,
  MeetingReasonDto,
  QuorumResultDto,
  RespondInvitationDto,
  ResumeMeetingDto,
  SaveMeetingDto,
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
    summary: 'Accept or decline your invitation (a reason is needed to decline)',
    description: 'Leaders cannot answer invitations they sent.',
  })
  @ApiResult(Result)
  respond(@Param('id', { schema: idParam }) id: string, @Body({ schema: RespondInvitationDto }) body: RespondInvitationDto) {
    return this.meetings.respond(id, body);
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
