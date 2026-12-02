import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { ComplianceModule } from '../compliance/compliance.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { GovernanceModule } from '../governance/governance.module.js';
import { MembershipModule } from '../membership/membership.module.js';
import { ProductionModule } from '../production/production.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';
import { SearchService } from './search.service.js';

/** Reports reuse each module's list (same permissions and scope); search covers every module the role can view. */
@Module({
  imports: [MembershipModule, GovernanceModule, ProductionModule, FinanceModule, AssetsModule, ComplianceModule],
  controllers: [ReportsController],
  providers: [ReportsService, SearchService],
})
export class ReportsModule {}
