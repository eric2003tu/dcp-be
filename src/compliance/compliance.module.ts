import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { ComplianceController } from './compliance.controller.js';
import { ComplianceService } from './compliance.service.js';

/** Audits, inspections, arbitration, external RCA reviews, GA decisions and corrective actions. */
@Module({
  // Review documents (files) and notices to requesters (accounts).
  imports: [FilesModule, AccountsModule],
  controllers: [ComplianceController],
  providers: [ComplianceService],
  exports: [ComplianceService],
})
export class ComplianceModule {}
