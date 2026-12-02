import { Module } from '@nestjs/common';
import { MemberDocumentsService } from './member-documents.service.js';
import { MembersController } from './members.controller.js';
import { MembersService } from './members.service.js';
import { MembershipController } from './membership.controller.js';
import { MembershipDashboardService } from './membership-dashboard.service.js';
import { NidaClient } from './nida.client.js';
import { ShareCapitalController } from './share-capital.controller.js';
import { ShareCapitalService } from './share-capital.service.js';

/** The member register, share capital, cards and certificates. */
@Module({
  controllers: [MembersController, ShareCapitalController, MembershipController],
  providers: [NidaClient, MembersService, ShareCapitalService, MemberDocumentsService, MembershipDashboardService],
  exports: [MembersService, ShareCapitalService],
})
export class MembershipModule {}
