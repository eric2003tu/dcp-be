import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { BuyersService } from './buyers.service.js';
import { CooperativeMarketController } from './cooperative-market.controller.js';
import { MarketController } from './market.controller.js';
import { ProductOffersService } from './product-offers.service.js';
import { PurchaseRequestsService } from './purchase-requests.service.js';

/** The public market: products of the cooperatives, buyer accounts and requests to buy. */
@Module({
  imports: [AccountsModule],
  controllers: [MarketController, CooperativeMarketController],
  providers: [BuyersService, ProductOffersService, PurchaseRequestsService],
})
export class MarketModule {}
