import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CodesService } from './codes.service.js';
import { SecurityController } from './security.controller.js';
import { SecuritySettingsService } from './security-settings.service.js';
import { StepUpInterceptor } from './step-up.interceptor.js';
import { StepUpService } from './step-up.service.js';

/**
 * One-time codes by email: the second sign-in step for the roles the System
 * Administrator chooses, and approval codes for decisions (checked for the
 * whole API by `StepUpInterceptor`). Both are off until turned on.
 */
@Module({
  controllers: [SecurityController],
  providers: [
    CodesService,
    SecuritySettingsService,
    StepUpService,
    { provide: APP_INTERCEPTOR, useClass: StepUpInterceptor },
  ],
  exports: [CodesService, SecuritySettingsService],
})
export class SecurityModule {}
