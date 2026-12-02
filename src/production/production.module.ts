import { Module } from '@nestjs/common';
import { CatalogueController } from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';
import { CoopChainsService } from './coop-chains.service.js';
import { ProductionDashboardService } from './production-dashboard.service.js';
import { RecordsController } from './records.controller.js';
import { RecordsService } from './records.service.js';
import { SeasonsService } from './seasons.service.js';

/** Seasons, the national catalogue, cooperative value chains, products, plans, harvests and sales. */
@Module({
  controllers: [CatalogueController, RecordsController],
  providers: [SeasonsService, CatalogueService, CoopChainsService, RecordsService, ProductionDashboardService],
  exports: [RecordsService],
})
export class ProductionModule {}
