import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { AnnouncementsController } from './announcements.controller.js';
import { AnnouncementsService } from './announcements.service.js';
import { ElectionsController } from './elections.controller.js';
import { ElectionsService } from './elections.service.js';
import { ElectionsScheduler } from './elections.scheduler.js';
import { GovernanceController } from './governance.controller.js';
import { GovernanceDashboardService } from './governance-dashboard.service.js';
import { MemberIdModule } from '../membership/member-id.module.js';
import { InvitationsController, MeetingsController } from './meetings.controller.js';
import { MeetingsService } from './meetings.service.js';
import { MinutesController } from './minutes.controller.js';
import { MinutesService } from './minutes.service.js';
import { RosterService } from './roster.service.js';
import { RulesService } from './rules.service.js';

/** Elections, meetings, minutes, announcements and the national governance rules. */
@Module({
  // MemberIdModule also serves POST /membership/verify-id: meetings require it.
  imports: [FilesModule, MemberIdModule],
  controllers: [
    GovernanceController,
    AnnouncementsController,
    MeetingsController,
    InvitationsController,
    MinutesController,
    ElectionsController,
  ],
  providers: [
    RosterService,
    AnnouncementsService,
    MeetingsService,
    MinutesService,
    ElectionsService,
    ElectionsScheduler,
    RulesService,
    GovernanceDashboardService,
  ],
  exports: [RosterService, MeetingsService, ElectionsService, AnnouncementsService],
})
export class GovernanceModule {}
