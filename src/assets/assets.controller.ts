import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { AssetsService } from './assets.service.js';
import {
  AssetDto,
  DepreciateDto,
  DepreciationDto,
  GeneratePlanDto,
  LiabilityDto,
  PayInstallmentDto,
  SaveAssetDto,
  SaveLiabilityDto,
} from './dto/assets.dto.js';

const AssetResult = z.object({ message: z.string(), asset: AssetDto });
const LiabilityResult = z.object({ message: z.string(), liability: LiabilityDto });
const DepreciationResult = z.object({ message: z.string(), assets: z.array(z.string()) });

@ApiTags('Assets and liabilities')
@ApiErrors()
@Controller()
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Get('assets')
  @Permission('assets.asset.view', 'assets.asset.record')
  @ApiOperation({ summary: 'The asset register with book values' })
  @ApiResult(AssetDto, { isArray: true })
  list() {
    return this.assets.assets();
  }

  @Post('assets')
  @Permission('assets.asset.record')
  @ApiOperation({ summary: 'Record an asset' })
  @ApiResult(AssetResult, { status: 201 })
  create(@Body({ schema: SaveAssetDto }) body: SaveAssetDto) {
    return this.assets.saveAsset(null, body);
  }

  @Patch('assets/:id')
  @Permission('assets.asset.update')
  @ApiOperation({ summary: 'Update an asset (custodian, status…; the cost is locked once depreciated)' })
  @ApiResult(AssetResult)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveAssetDto }) body: SaveAssetDto) {
    return this.assets.saveAsset(id, body);
  }

  @Get('assets/depreciation')
  @Permission('assets.depreciation.view', 'assets.depreciation.record')
  @ApiOperation({ summary: 'Depreciation recorded, by year' })
  @ApiResult(DepreciationDto, { isArray: true })
  depreciation() {
    return this.assets.depreciation();
  }

  @Post('assets/depreciation')
  @HttpCode(200)
  @Permission('assets.depreciation.record')
  @ApiOperation({ summary: "Depreciate every active asset for a year (those already done are skipped)" })
  @ApiResult(DepreciationResult)
  depreciateAll(@Body({ schema: DepreciateDto }) body: DepreciateDto) {
    return this.assets.depreciate(null, body.year);
  }

  @Post('assets/:id/depreciation')
  @HttpCode(200)
  @Permission('assets.depreciation.record')
  @ApiOperation({ summary: 'Depreciate one asset for a year' })
  @ApiResult(DepreciationResult)
  depreciateOne(@Param('id', { schema: idParam }) id: string, @Body({ schema: DepreciateDto }) body: DepreciateDto) {
    return this.assets.depreciate(id, body.year);
  }

  @Get('liabilities')
  @Permission('assets.liability.view', 'assets.liability.record-owed', 'assets.liability.record-receivable')
  @ApiOperation({ summary: 'Liabilities and loans, with their payment plans and outstanding amounts' })
  @ApiResult(LiabilityDto, { isArray: true })
  liabilities() {
    return this.assets.liabilities();
  }

  @Post('liabilities')
  @Permission('assets.liability.record-owed', 'assets.liability.record-receivable')
  @ApiOperation({ summary: 'Record a liability owed by the cooperative, or owed to it by a company or member' })
  @ApiResult(LiabilityResult, { status: 201 })
  createLiability(@Body({ schema: SaveLiabilityDto }) body: SaveLiabilityDto) {
    return this.assets.saveLiability(null, body);
  }

  @Patch('liabilities/:id')
  @Permission('assets.liability.record-owed', 'assets.liability.record-receivable')
  @ApiOperation({ summary: 'Update a liability' })
  @ApiResult(LiabilityResult)
  updateLiability(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveLiabilityDto }) body: SaveLiabilityDto) {
    return this.assets.saveLiability(id, body);
  }

  @Post('liabilities/:id/plan')
  @HttpCode(200)
  @Permission('assets.loan-plan.manage')
  @ApiOperation({ summary: 'Generate the loan payment plan (monthly; replaces unpaid installments)' })
  @ApiResult(LiabilityResult)
  plan(@Param('id', { schema: idParam }) id: string, @Body({ schema: GeneratePlanDto }) body: GeneratePlanDto) {
    return this.assets.generatePlan(id, body);
  }

  @Post('liabilities/:id/installments/:number/pay')
  @HttpCode(200)
  @Permission('assets.loan-plan.manage')
  @ApiOperation({ summary: 'Mark an installment paid, with the proof of payment' })
  @ApiResult(LiabilityResult)
  pay(
    @Param('id', { schema: idParam }) id: string,
    @Param('number', { schema: z.coerce.number().int().positive() }) number: number,
    @Body({ schema: PayInstallmentDto }) body: PayInstallmentDto,
  ) {
    return this.assets.payInstallment(id, number, body);
  }
}
