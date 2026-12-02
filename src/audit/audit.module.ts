import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';
import { SystemLogsController } from './system-logs.controller.js';
import { SystemLogsService } from './system-logs.service.js';

/** The system log. Global: every feature writes to it. */
@Global()
@Module({
  controllers: [SystemLogsController],
  providers: [AuditService, SystemLogsService],
  exports: [AuditService],
})
export class AuditModule {}
