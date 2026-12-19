import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { CatalogueController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { ConsolidationsService } from './consolidations.service.js';
import { ContributionsService } from './contributions.service.js';
import { CoopChainsService } from './coop-chains.service.js';
import { ProductionFlowController } from './flow.controller.js';
import { MarketService } from './market.service.js';
import { PlansScheduler } from './plans.scheduler.js';
import { ProductionDashboardService } from './production-dashboard.service.js';
import { ProductionReportsService } from './production-reports.service.js';
import { RecordsController } from './records.controller.js';
import { RecordsService } from './records.service.js';
import { SeasonsService } from './seasons.service.js';
import { TaxesService } from './taxes.service.js';

/** Seasons, the national catalogue, value chains, products, plans, harvests, sales and their taxes, contributions, consolidated seasons, the market and reports. */
@Module({
  imports: [AccountsModule, FilesModule],
  controllers: [CatalogueController, ProductionFlowController, RecordsController],
  providers: [
    SeasonsService,
    CatalogueService,
    CoopChainsService,
    RecordsService,
    ProductionDashboardService,
    ProductionReportsService,
    MarketService,
    ConsolidationsService,
    ContributionsService,
    TaxesService,
    PlansScheduler,
  ],
  exports: [RecordsService],
})
export class ProductionModule {}
