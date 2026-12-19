import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { AnnouncementsController } from './announcements.controller.js';
import { AnnouncementsService } from './announcements.service.js';
import { ElectionsController } from './elections.controller.js';
import { ElectionsService } from './elections.service.js';
import { ElectionStepsService } from './election-steps.service.js';
import { ElectionsScheduler } from './elections.scheduler.js';
import { GovernanceController } from './governance.controller.js';
import { GovernanceDashboardService } from './governance-dashboard.service.js';
import { MemberIdModule } from '../membership/member-id.module.js';
import { MeetingAccessService } from './meeting-access.service.js';
import { MeetingAttendanceService } from './meeting-attendance.service.js';
import { MeetingInvitationsService } from './meeting-invitations.service.js';
import { MeetingNoticesService } from './meeting-notices.service.js';
import { MeetingStepsService } from './meeting-steps.service.js';
import { InvitationAudiencesController, InvitationsController, MeetingsController } from './meetings.controller.js';
import { MeetingsScheduler } from './meetings.scheduler.js';
import { MeetingsService } from './meetings.service.js';
import { MinutesController } from './minutes.controller.js';
import { MinutesService } from './minutes.service.js';
import { RosterService } from './roster.service.js';
import { RuleDocumentsController } from './rule-documents.controller.js';
import { RuleDocumentsService } from './rule-documents.service.js';
import { RulesService } from './rules.service.js';

/** Elections, meetings, minutes, announcements and the national governance rules. */
@Module({
  // MemberIdModule also serves POST /membership/verify-id: meetings require it.
  imports: [AccountsModule, FilesModule, MemberIdModule],
  controllers: [
    GovernanceController,
    AnnouncementsController,
    MeetingsController,
    InvitationsController,
    InvitationAudiencesController,
    MinutesController,
    ElectionsController,
    RuleDocumentsController,
  ],
  providers: [
    RosterService,
    AnnouncementsService,
    MeetingAccessService,
    MeetingNoticesService,
    MeetingsService,
    MeetingStepsService,
    MeetingInvitationsService,
    MeetingAttendanceService,
    MeetingsScheduler,
    MinutesService,
    ElectionsService,
    ElectionStepsService,
    ElectionsScheduler,
    RulesService,
    RuleDocumentsService,
    GovernanceDashboardService,
  ],
  exports: [RosterService, MeetingsService, MeetingAccessService, ElectionsService, AnnouncementsService],
})
export class GovernanceModule {}
