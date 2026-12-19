import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { AppealsService } from './appeals.service.js';
import { CandidatesService } from './candidates.service.js';
import { ElectionPlansController } from './election-plans.controller.js';
import { ElectionPlansScheduler } from './election-plans.scheduler.js';
import { ElectionPlansService } from './election-plans.service.js';
import { AppealsController, ApplicationsController, CommitteeReviewsController, RequirementsController } from './plan-candidates.controller.js';
import { PlanPeopleService } from './plan-people.service.js';
import { RequirementsService } from './requirements.service.js';
import { VotingService } from './voting.service.js';

/** The election chain of the governance flow: plan, candidates, appeals, ballot and results. */
@Module({
  imports: [AccountsModule, FilesModule],
  controllers: [ElectionPlansController, RequirementsController, ApplicationsController, CommitteeReviewsController, AppealsController],
  providers: [ElectionPlansService, ElectionPlansScheduler, PlanPeopleService, RequirementsService, CandidatesService, AppealsService, VotingService],
  exports: [ElectionPlansService],
})
export class ElectionPlansModule {}
