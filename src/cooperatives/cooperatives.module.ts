import { Module } from '@nestjs/common';
import { CmisClient } from './cmis/cmis.client.js';
import { CooperativesController } from './cooperatives.controller.js';
import { CooperativesService } from './cooperatives.service.js';

@Module({
  controllers: [CooperativesController],
  providers: [CooperativesService, CmisClient],
  exports: [CooperativesService, CmisClient],
})
export class CooperativesModule {}
