import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ProductionDashboardService } from './production-dashboard.service.js';
import { RecordsService } from './records.service.js';
import { ProductDto, ProductStatusDto, SaveProductDto } from './dto/catalogue.dto.js';
import {
  CancelRecordDto,
  HarvestDto,
  PlanDto,
  ProductionDashboardDto,
  RECORD_KINDS,
  ReviewRecordDto,
  SaleDto,
  SaveHarvestDto,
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

  @Post('plans')
  @Permission('production.plan.create')
  @ApiOperation({ summary: 'Record a production plan in an open season' })
  @ApiResult(z.object({ message: z.string(), plan: PlanDto }), { status: 201 })
  createPlan(@Body({ schema: SavePlanDto }) body: SavePlanDto) {
    return this.records.savePlan(null, body);
  }

  @Patch('plans/:id')
  @Permission('production.plan.update')
  @ApiOperation({ summary: 'Update a plan (not validated or cancelled ones)' })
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

  @Post('harvests')
  @Permission('production.harvest.record', 'production.harvest.record-batch')
  @ApiOperation({ summary: 'Record a harvest at once (complete) or a batch (in progress)' })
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
  @ApiOperation({ summary: 'Record a sale (at most the validated stock)' })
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
