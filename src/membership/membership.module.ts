import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { CooperativesModule } from '../cooperatives/cooperatives.module.js';
import { ArrearsService } from './arrears.service.js';
import { CommitmentsService } from './commitments.service.js';
import { MemberCmisService } from './member-cmis.service.js';
import { MemberDocumentsService } from './member-documents.service.js';
import { MemberStepsService } from './member-steps.service.js';
import { MembersController } from './members.controller.js';
import { MembersService } from './members.service.js';
import { MembershipController } from './membership.controller.js';
import { MembershipDashboardService } from './membership-dashboard.service.js';
import { NidaClient } from './nida.client.js';
import { PaymentChainService } from './payment-chain.service.js';
import { RefundsController } from './refunds.controller.js';
import { ShareCapitalController } from './share-capital.controller.js';
import { ShareCapitalService } from './share-capital.service.js';
import { ShareValueService } from './share-value.service.js';

/** The member register, share capital, cards and certificates. */
@Module({
  // Proof of payment (files), in-app notices (accounts) and CMIS (cooperatives).
  imports: [FilesModule, AccountsModule, CooperativesModule],
  controllers: [MembersController, ShareCapitalController, RefundsController, MembershipController],
  providers: [
    NidaClient,
    MembersService,
    MemberStepsService,
    MemberCmisService,
    ShareCapitalService,
    ShareValueService,
    PaymentChainService,
    CommitmentsService,
    MemberDocumentsService,
    MembershipDashboardService,
    ArrearsService,
  ],
  exports: [MembersService, ShareCapitalService],
})
export class MembershipModule {}
