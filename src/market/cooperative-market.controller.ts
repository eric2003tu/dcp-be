import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { idParam } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { AnswerPurchaseRequestDto, ProductOfferDto, PurchaseRequestDto, SaveProductOfferDto } from './dto/market.dto.js';
import { ProductOffersService } from './product-offers.service.js';
import { PurchaseRequestsService } from './purchase-requests.service.js';

/** The cooperative's side of the market: its products, and the answers to buyers. */
@ApiTags('Production')
@ApiErrors()
@Controller('production/market')
export class CooperativeMarketController {
  constructor(
    private readonly offers: ProductOffersService,
    private readonly requests: PurchaseRequestsService,
  ) {}

  @Get('offers')
  @Permission('production.market.view')
  @ApiOperation({ summary: "The cooperative's products on the public market, in every status" })
  @ApiResult(ProductOfferDto, { isArray: true })
  listOffers() {
    return this.offers.list();
  }

  @Post('offers')
  @Permission('production.market.publish')
  @ApiOperation({ summary: 'Put a product on the public market' })
  @ApiResult(ProductOfferDto, { status: 201 })
  publish(@Body({ schema: SaveProductOfferDto }) body: SaveProductOfferDto) {
    return this.offers.create(body);
  }

  @Patch('offers/:id')
  @Permission('production.market.publish')
  @ApiOperation({ summary: 'Change a product on the market', description: 'Send every field. A quantity of 0 marks it sold out; 409 once it is withdrawn.' })
  @ApiResult(ProductOfferDto)
  change(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveProductOfferDto }) body: SaveProductOfferDto) {
    return this.offers.change(id, body);
  }

  @Post('offers/:id/withdraw')
  @Permission('production.market.publish')
  @HttpCode(200)
  @ApiOperation({ summary: 'Take a product off the market', description: 'Requests already sent stay and can still be answered.' })
  @ApiResult(ProductOfferDto)
  withdraw(@Param('id', { schema: idParam }) id: string) {
    return this.offers.withdraw(id);
  }

  @Get('requests')
  @Permission('production.market.view')
  @ApiOperation({ summary: "Buyers' requests, with who asks and how to reach them" })
  @ApiResult(PurchaseRequestDto, { isArray: true })
  listRequests() {
    return this.requests.list();
  }

  @Post('requests/:id/decision')
  @Permission('production.market.respond')
  @HttpCode(200)
  @ApiOperation({
    summary: "Accept or decline a buyer's request",
    description: 'Accepting takes the quantity off the offer (409 when not enough is left) and needs a phone number for the buyer; declining needs a reason. The buyer is emailed.',
  })
  @ApiResult(PurchaseRequestDto)
  answer(@Param('id', { schema: idParam }) id: string, @Body({ schema: AnswerPurchaseRequestDto }) body: AnswerPurchaseRequestDto) {
    return this.requests.answer(id, body);
  }
}
