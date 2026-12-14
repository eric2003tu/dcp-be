import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { CatalogueController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { CoopChainsService } from './coop-chains.service.js';
import { MarketService } from './market.service.js';
import { ProductionDashboardService } from './production-dashboard.service.js';
import { ProductionReportsService } from './production-reports.service.js';
import { RecordsController } from './records.controller.js';
import { RecordsService } from './records.service.js';
import { SeasonsService } from './seasons.service.js';

/** Seasons, the national catalogue, cooperative value chains, products, plans, harvests, sales, the market and reports. */
@Module({
  imports: [FilesModule],
  controllers: [CatalogueController, RecordsController],
  providers: [
    SeasonsService,
    CatalogueService,
    CoopChainsService,
    RecordsService,
    ProductionDashboardService,
    ProductionReportsService,
    MarketService,
  ],
  exports: [RecordsService],
})
export class ProductionModule {}
