import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MarketService } from './market.service.js';
import { ProductionDashboardService } from './production-dashboard.service.js';
import { ProductionReportsService } from './production-reports.service.js';
import { RecordsService } from './records.service.js';
import { ProductDto, ProductStatusDto, SaveProductDto } from './dto/catalogue.dto.js';
import {
  CancelRecordDto,
  HarvestDto,
  HarvestReportDto,
  HarvestReportQueryDto,
  MarketDto,
  MarketOfferDto,
  MarketOfferStatusDto,
  PlanDto,
  PlanReportDto,
  PlanReportQueryDto,
  ProductionDashboardDto,
  RECORD_KINDS,
  ReserveYieldDto,
  ReservedYieldDto,
  ReviewRecordDto,
  SaleDto,
  SalePaymentDto,
  SaveHarvestDto,
  SaveMarketOfferDto,
  SavePlanDto,
  SaveSaleDto,
  StockQueryDto,
  type RecordKind,
} from './dto/records.dto.js';

const kindParam = z.enum(RECORD_KINDS);
const AnyRecord = z.object({ message: z.string(), record: z.union([PlanDto, HarvestDto, SaleDto]) });

@ApiTags('Production · Plans, harvests and sales')
@ApiErrors()
@Controller('production')
export class RecordsController {
  constructor(
    private readonly records: RecordsService,
    private readonly dashboard: ProductionDashboardService,
    private readonly reports: ProductionReportsService,
    private readonly market: MarketService,
  ) {}

  @Get('dashboard')
  @Permission('production.dashboard.view', 'production.plan.view')
  @ApiOperation({ summary: 'Production dashboard: planned vs harvested (overall and per producer), sales' })
  @ApiResult(ProductionDashboardDto)
  overview() {
    return this.dashboard.overview();
  }

  // ── Products ──

  @Get('products')
  @SignedIn()
  @ApiOperation({ summary: "The cooperatives' products" })
  @ApiResult(ProductDto, { isArray: true })
  products() {
    return this.records.products();
  }

  @Post('products')
  @Permission('production.crop.create')
  @ApiOperation({ summary: "Add a product in one of the cooperative's value chains" })
  @ApiResult(z.object({ message: z.string(), product: ProductDto }), { status: 201 })
  createProduct(@Body({ schema: SaveProductDto }) body: SaveProductDto) {
    return this.records.saveProduct(null, body);
  }

  @Patch('products/:id')
  @Permission('production.crop.update')
  @ApiOperation({ summary: 'Update a product' })
  @ApiResult(z.object({ message: z.string(), product: ProductDto }))
  updateProduct(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveProductDto }) body: SaveProductDto) {
    return this.records.saveProduct(id, body);
  }

  @Post('products/:id/status')
  @HttpCode(200)
  @Permission('production.crop.update')
  @ApiOperation({ summary: 'Activate or deactivate a product' })
  @ApiResult(z.object({ message: z.string(), product: ProductDto }))
  productStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: ProductStatusDto }) body: ProductStatusDto) {
    return this.records.setProductStatus(id, body.status);
  }

  // ── Plans ──

  @Get('plans')
  @Permission('production.plan.view', 'production.plan.create', 'production.plan.validate')
  @ApiOperation({ summary: 'Production plans, with the validated harvest against each' })
  @ApiResult(PlanDto, { isArray: true })
  plans() {
    return this.records.plans();
  }

  @Get('plans/report')
  @Permission('production.plan.view', 'production.plan.create', 'production.plan.validate', 'production.dashboard.view')
  @ApiOperation({
    summary: 'Production plan report: land, inputs, labour and costs per plan',
    description:
      'Plans not cancelled, filtered by season, cluster, value chain, crop category and crop (case-insensitive). Each row has its inputs and labour with their totals, the grand total, and the plan’s dates (or its season’s).',
  })
  @ApiResult(PlanReportDto)
  planReport(@Query({ schema: PlanReportQueryDto }) query: PlanReportQueryDto) {
    return this.reports.planReport(query);
  }

  @Post('plans')
  @Permission('production.plan.create')
  @ApiOperation({
    summary: 'Record a production plan in an open season',
    description:
      'One plan per producer, crop and season (409 otherwise). Dates within the season. Inputs (qty × unit price) and labour (people × days × daily rate) may carry proofs of payment (file ids from POST /files); the server computes the totals. Cluster, value chain and crop category come from the product.',
  })
  @ApiResult(z.object({ message: z.string(), plan: PlanDto }), { status: 201 })
  createPlan(@Body({ schema: SavePlanDto }) body: SavePlanDto) {
    return this.records.savePlan(null, body);
  }

  @Patch('plans/:id')
  @Permission('production.plan.update')
  @ApiOperation({ summary: 'Update a plan (not validated or cancelled ones); the same rules as recording one' })
  @ApiResult(z.object({ message: z.string(), plan: PlanDto }))
  updatePlan(@Param('id', { schema: idParam }) id: string, @Body({ schema: SavePlanDto }) body: SavePlanDto) {
    return this.records.savePlan(id, body);
  }

  // ── Harvests ──

  @Get('harvests')
  @Permission('production.harvest.view', 'production.harvest.record', 'production.harvest.validate')
  @ApiOperation({ summary: 'Harvests (your own, or everyone’s for validators and staff)' })
  @ApiResult(HarvestDto, { isArray: true })
  harvests() {
    return this.records.harvests();
  }

  @Get('harvests/report')
  @Permission('production.harvest.view', 'production.harvest.record', 'production.harvest.validate', 'production.dashboard.view')
  @ApiOperation({
    summary: 'Harvest report: per producer and product, harvested, kept back, sold and left to sell',
    description:
      'Validated harvests. Yield on cooperative land is counted apart: it is the cooperative’s. Producers who reach only their own harvests get only their own figures.',
  })
  @ApiResult(HarvestReportDto)
  harvestReport(@Query({ schema: HarvestReportQueryDto }) query: HarvestReportQueryDto) {
    return this.reports.harvestReport(query);
  }

  @Post('harvests')
  @Permission('production.harvest.record', 'production.harvest.record-batch')
  @ApiOperation({
    summary: 'Record a harvest at once (complete) or a batch (in progress)',
    description:
      'The batches of a plan cover at most its land (400 on `area` otherwise). Completing is refused until they cover all of it (409) and happens by itself when they do; it sends every batch of the plan for validation, and the plan then takes no new batch (409).',
  })
  @ApiResult(z.object({ message: z.string(), harvest: HarvestDto }), { status: 201 })
  createHarvest(@Body({ schema: SaveHarvestDto }) body: SaveHarvestDto) {
    return this.records.saveHarvest(null, body);
  }

  @Patch('harvests/:id')
  @Permission('production.harvest.update')
  @ApiOperation({ summary: 'Update a harvest in progress, or mark it complete' })
  @ApiResult(z.object({ message: z.string(), harvest: HarvestDto }))
  updateHarvest(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveHarvestDto }) body: SaveHarvestDto) {
    return this.records.saveHarvest(id, body);
  }

  @Post('harvests/:id/reserve')
  @HttpCode(200)
  @Permission('production.harvest.update')
  @ApiOperation({
    summary: 'Keep back yield of a harvest: for food, for seeds and for the cooperative',
    description: 'The rest of the net harvest is available for sale. Yield already sold cannot be kept back; cooperative land keeps nothing back (its yield is the cooperative’s).',
  })
  @ApiResult(ReservedYieldDto)
  reserve(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReserveYieldDto }) body: ReserveYieldDto) {
    return this.records.reserve(id, body);
  }

  // ── Sales ──

  @Get('sales')
  @Permission('production.sale.view', 'production.sale.record', 'production.sale.validate')
  @ApiOperation({ summary: 'Sales (your own, or everyone’s for validators and staff)' })
  @ApiResult(SaleDto, { isArray: true })
  sales() {
    return this.records.sales();
  }

  @Get('stock')
  @Permission('production.sale.record', 'production.sale.view', 'production.sale.validate')
  @ApiOperation({ summary: "A producer's validated stock of a product (what can still be sold)" })
  @ApiResult(z.object({ member: z.string(), productId: z.string(), product: z.string(), stock: z.number() }))
  stock(@Query({ schema: StockQueryDto }) query: StockQueryDto) {
    return this.records.stock(query.member, query.productId);
  }

  @Post('sales')
  @Permission('production.sale.record')
  @ApiOperation({
    summary: 'Record a sale (at most the producer’s stock)',
    description:
      'Stock: validated harvest on the producer’s own land, less what is kept back and sold. Payment: `paymentStatus` (Paid, Partially paid, Not paid, Pending), `amountPaid` and `paymentMethod`; older clients may still send `payment`.',
  })
  @ApiResult(z.object({ message: z.string(), sale: SaleDto }), { status: 201 })
  createSale(@Body({ schema: SaveSaleDto }) body: SaveSaleDto) {
    return this.records.saveSale(null, body);
  }

  @Patch('sales/:id')
  @Permission('production.sale.update')
  @ApiOperation({ summary: 'Update a sale waiting for validation or returned' })
  @ApiResult(z.object({ message: z.string(), sale: SaleDto }))
  updateSale(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveSaleDto }) body: SaveSaleDto) {
    return this.records.saveSale(id, body);
  }

  @Post('sales/:id/payment')
  @HttpCode(200)
  @Permission('production.sale.update')
  @ApiOperation({ summary: 'Record what the buyer paid (also on a validated sale, e.g. the balance)' })
  @ApiResult(z.object({ message: z.string(), sale: SaleDto }))
  salePayment(@Param('id', { schema: idParam }) id: string, @Body({ schema: SalePaymentDto }) body: SalePaymentDto) {
    return this.records.recordPayment(id, body);
  }

  // ── Market linkage ──

  @Get('market')
  @Permission('production.market.view', 'production.market.offer')
  @ApiOperation({ summary: 'Market linkage: offers of unsold yield, and what each producer has not sold yet' })
  @ApiResult(MarketDto)
  marketOffers() {
    return this.market.market();
  }

  @Post('market')
  @Permission('production.market.offer')
  @ApiOperation({ summary: 'Offer unsold yield to buyers (at most the stock not already offered)' })
  @ApiResult(z.object({ message: z.string(), offer: MarketOfferDto }), { status: 201 })
  offer(@Body({ schema: SaveMarketOfferDto }) body: SaveMarketOfferDto) {
    return this.market.offer(body);
  }

  @Post('market/:id/status')
  @HttpCode(200)
  @Permission('production.market.offer')
  @ApiOperation({ summary: 'Close an open offer: sold (then record the sale) or withdrawn' })
  @ApiResult(z.object({ message: z.string(), offer: MarketOfferDto }))
  offerStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: MarketOfferStatusDto }) body: MarketOfferStatusDto) {
    return this.market.setStatus(id, body);
  }

  // ── Cancel and validate ──

  @Post(':kind/:id/cancel')
  @HttpCode(200)
  @Permission('production.plan.cancel', 'production.harvest.cancel', 'production.sale.cancel')
  @ApiOperation({ summary: 'Cancel a plan, harvest or sale (not a validated one)' })
  @ApiResult(AnyRecord)
  cancel(
    @Param('kind', { schema: kindParam }) kind: RecordKind,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: CancelRecordDto }) body: CancelRecordDto,
  ) {
    return this.records.cancel(kind, id, body.reason);
  }

  @Post(':kind/:id/review')
  @HttpCode(200)
  @Permission('production.plan.validate', 'production.harvest.validate', 'production.sale.validate')
  @ApiOperation({ summary: 'Validate or return a plan, harvest or sale (never your own)' })
  @ApiResult(AnyRecord)
  review(
    @Param('kind', { schema: kindParam }) kind: RecordKind,
    @Param('id', { schema: idParam }) id: string,
    @Body({ schema: ReviewRecordDto }) body: ReviewRecordDto,
  ) {
    return this.records.review(kind, id, body);
  }
}
