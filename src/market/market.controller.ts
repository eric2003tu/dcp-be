import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { idParam } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import type { Buyer } from '../generated/prisma/client.js';
import { BuyerOnly, BuyerToken, CurrentBuyer } from './buyer.guard.js';
import { BuyersService, toBuyer } from './buyers.service.js';
import {
  BuyerCodeDto,
  BuyerCodeSentDto,
  BuyerDto,
  BuyerSignInDto,
  BuyerSignUpDto,
  BuyerTokensDto,
  ProductOfferDto,
  PurchaseRequestDto,
  SendPurchaseRequestDto,
} from './dto/market.dto.js';
import { ProductOffersService } from './product-offers.service.js';
import { PurchaseRequestsService } from './purchase-requests.service.js';

/** Sign-in and code attempts per minute and IP. */
const ATTEMPTS = { default: { limit: 10, ttl: 60_000 } };

/** The public market: what visitors see, and the buyers' own accounts and requests. */
@ApiTags('Market')
@ApiErrors()
@Controller('market')
export class MarketController {
  constructor(
    private readonly offers: ProductOffersService,
    private readonly buyers: BuyersService,
    private readonly requests: PurchaseRequestsService,
  ) {}

  @Get('offers')
  @Public()
  @ApiOperation({ summary: 'Products on the market, the newest first', description: 'Open to every visitor: only products in stock and not past their last day. No member names.' })
  @ApiResult(ProductOfferDto, { isArray: true })
  listOffers() {
    return this.offers.publicList();
  }

  @Get('offers/:id')
  @Public()
  @ApiOperation({ summary: 'One product, in any status' })
  @ApiResult(ProductOfferDto)
  offer(@Param('id', { schema: idParam }) id: string) {
    return this.offers.publicOne(id);
  }

  @Post('buyers')
  @Public()
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @ApiOperation({
    summary: 'Ask for a buyer account: emails a 6-digit code',
    description:
      'Nothing is opened before `POST /market/buyers/verify` gets the code (10 minutes, one use, 5 tries). Send the same body again for a new code. 409 with `fields.email` when a buyer already uses the email. A buyer account opens the market only: it is not a DCS account.',
  })
  @ApiResult(BuyerCodeSentDto)
  signUp(@Body({ schema: BuyerSignUpDto }) body: BuyerSignUpDto) {
    return this.buyers.signUp(body);
  }

  @Post('buyers/verify')
  @Public()
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @ApiOperation({ summary: 'Open the buyer account with the emailed code, and sign in' })
  @ApiResult(BuyerTokensDto)
  verify(@Body({ schema: BuyerCodeDto }) body: BuyerCodeDto) {
    return this.buyers.verify(body);
  }

  @Post('auth/sign-in')
  @Public()
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @ApiOperation({ summary: 'Sign in as a buyer', description: 'The token works on the buyer routes of the market for 7 days, and on no DCS route.' })
  @ApiResult(BuyerTokensDto)
  signIn(@Body({ schema: BuyerSignInDto }) body: BuyerSignInDto) {
    return this.buyers.signIn(body);
  }

  @Post('auth/sign-out')
  @BuyerOnly()
  @HttpCode(204)
  @ApiOperation({ summary: 'End the buyer session' })
  async signOut(@BuyerToken() token: string) {
    await this.buyers.signOut(token);
  }

  @Get('buyers/me')
  @BuyerOnly()
  @ApiOperation({ summary: 'The signed-in buyer' })
  @ApiResult(BuyerDto)
  me(@CurrentBuyer() buyer: Buyer) {
    return toBuyer(buyer);
  }

  @Get('requests/mine')
  @BuyerOnly()
  @ApiOperation({ summary: "The buyer's own requests, the newest first" })
  @ApiResult(PurchaseRequestDto, { isArray: true })
  mine(@CurrentBuyer() buyer: Buyer) {
    return this.requests.mine(buyer);
  }

  @Post('requests')
  @BuyerOnly()
  @ApiOperation({
    summary: 'Ask to buy a product',
    description: 'The price is the one of the offer now. 409 when the product is off the market or the buyer already has an open request for it.',
  })
  @ApiResult(PurchaseRequestDto, { status: 201 })
  send(@CurrentBuyer() buyer: Buyer, @Body({ schema: SendPurchaseRequestDto }) body: SendPurchaseRequestDto) {
    return this.requests.send(buyer, body);
  }

  @Post('requests/:id/cancel')
  @BuyerOnly()
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a request the cooperative has not answered yet' })
  @ApiResult(PurchaseRequestDto)
  cancel(@CurrentBuyer() buyer: Buyer, @Param('id', { schema: idParam }) id: string) {
    return this.requests.cancel(buyer, id);
  }
}
