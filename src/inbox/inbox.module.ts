import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { InboxController } from './inbox.controller.js';
import { InboxNotificationsService } from './notifications.service.js';
import { WaitingService } from './waiting.service.js';
import { WeeklySummaryScheduler } from './weekly-summary.scheduler.js';
import { WeeklySummaryService } from './weekly-summary.service.js';

@Module({
  imports: [AccountsModule],
  controllers: [InboxController],
  providers: [WaitingService, InboxNotificationsService, WeeklySummaryService, WeeklySummaryScheduler],
  exports: [WaitingService],
})
export class InboxModule {}
