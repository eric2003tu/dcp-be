import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { ArrearsService } from './arrears.service.js';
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
  // Proof of payment (files) and in-app notices (accounts).
  imports: [FilesModule, AccountsModule],
  controllers: [MembersController, ShareCapitalController, MembershipController],
  providers: [NidaClient, MembersService, ShareCapitalService, MemberDocumentsService, MembershipDashboardService, ArrearsService],
  exports: [MembersService, ShareCapitalService],
})
export class MembershipModule {}
