import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { ScheduleModule } from '@nestjs/schedule';
import { validateEnv, type Env } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { HttpExceptionFilter } from './common/http-exception.filter.js';
import { RateLimitModule } from './rate-limit.module.js';
import { AccessModule } from './access/access.module.js';
import { AuditModule } from './audit/audit.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ProfileModule } from './profile/profile.module.js';
import { UsersModule } from './users/users.module.js';
import { AdminModule } from './admin/admin.module.js';
import { CooperativesModule } from './cooperatives/cooperatives.module.js';
import { FilesModule } from './files/files.module.js';
import { GovernanceModule } from './governance/governance.module.js';
import { ElectionPlansModule } from './election-plans/election-plans.module.js';
import { MembershipModule } from './membership/membership.module.js';
import { ProductionModule } from './production/production.module.js';
import { MarketModule } from './market/market.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { ComplianceModule } from './compliance/compliance.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { InboxModule } from './inbox/inbox.module.js';
import { ReportsModule } from './reports/reports.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // Scheduled jobs (overdue shares, election voting windows). Each job is
    // idempotent and also runs at start-up, since a sleeping instance misses ticks.
    ScheduleModule.forRoot(),
    DatabaseModule,
    // Order matters: authentication's guard sets the user, the throttler
    // counts per user, then authorization checks the matrix.
    AuthenticationModule.forRootAsync({
      isGlobal: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        accessToken: {
          key: config.get('JWT_SECRET', { infer: true }),
          ttl: config.get('ACCESS_TOKEN_TTL', { infer: true }),
          issuer: 'dcs-api',
          audience: 'dcs-web',
        },
        refreshToken: {
          ttl: config.get('SESSION_IDLE_TTL', { infer: true }),
          absoluteTtl: config.get('SESSION_ABSOLUTE_TTL', { infer: true }),
        },
      }),
    }),
    RateLimitModule,
    AuthorizationModule.forRoot(),
    AccessModule,
    AuditModule,
    NotificationsModule,
    HealthModule,
    AuthModule,
    ProfileModule,
    UsersModule,
    AdminModule,
    CooperativesModule,
    FilesModule,
    GovernanceModule,
    ElectionPlansModule,
    MembershipModule,
    ProductionModule,
    MarketModule,
    FinanceModule,
    AssetsModule,
    ComplianceModule,
    InboxModule,
    DashboardModule,
    ReportsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: HttpExceptionFilter }],
})
export class AppModule {}
