import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { AnnouncementsController } from './announcements.controller.js';
import { AnnouncementsService } from './announcements.service.js';
import { ElectionsController } from './elections.controller.js';
import { ElectionsService } from './elections.service.js';
import { GovernanceController } from './governance.controller.js';
import { GovernanceDashboardService } from './governance-dashboard.service.js';
import { MeetingsController } from './meetings.controller.js';
import { MeetingsService } from './meetings.service.js';
import { MinutesController } from './minutes.controller.js';
import { MinutesService } from './minutes.service.js';
import { RosterService } from './roster.service.js';
import { RulesService } from './rules.service.js';

/** Elections, meetings, minutes, announcements and the national governance rules. */
@Module({
  imports: [FilesModule],
  controllers: [
    GovernanceController,
    AnnouncementsController,
    MeetingsController,
    MinutesController,
    ElectionsController,
  ],
  providers: [
    RosterService,
    AnnouncementsService,
    MeetingsService,
    MinutesService,
    ElectionsService,
    RulesService,
    GovernanceDashboardService,
  ],
  exports: [RosterService, MeetingsService, ElectionsService, AnnouncementsService],
})
export class GovernanceModule {}
