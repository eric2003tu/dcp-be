import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({ imports: [InboxModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
