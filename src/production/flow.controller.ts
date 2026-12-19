import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ConsolidationsService } from './consolidations.service.js';
import { ContributionsService } from './contributions.service.js';
import { TaxesService } from './taxes.service.js';
import {
  ConsolidateDto,
  ConsolidationDto,
  ConsolidationQueryDto,
  ContributionDto,
  SaleTaxTypeDto,
  SaveContributionDto,
  SaveSaleTaxTypeDto,
  StepReasonDto,
} from './dto/flow.dto.js';

const KINDS = ['plan', 'harvest', 'sale'] as const;
const keys = (step: string) => KINDS.map((kind) => `production.${kind}.${step}`);

const Consolidated = z.object({ message: z.string(), consolidation: ConsolidationDto });
const Contributed = z.object({ message: z.string(), contribution: ContributionDto });
const Taxed = z.object({ message: z.string(), tax: SaleTaxTypeDto });

@ApiTags('Production · Consolidation, contributions and taxes')
@ApiErrors()
@Controller('production')
export class ProductionFlowController {
  constructor(
    private readonly consolidations: ConsolidationsService,
    private readonly contributions: ContributionsService,
    private readonly taxes: TaxesService,
  ) {}

  // ── Consolidated plans, harvests and sales ──

  @Get('consolidations')
  @Permission(...keys('consolidated'), ...keys('details'))
  @ApiOperation({
    summary: "The seasons' consolidated plans, harvests or sales",
    description:
      'The figures fixed when staff consolidated each season, the same for every reader. Members’ entries are empty unless the reader holds `production.{kind}.details`.',
  })
  @ApiResult(ConsolidationDto, { isArray: true })
  list(@Query({ schema: ConsolidationQueryDto }) query: ConsolidationQueryDto) {
    return this.consolidations.list(query.kind);
  }

  @Post('consolidations')
  @Permission(...keys('consolidate'))
  @ApiOperation({
    summary: "Consolidate a season's plans, complete harvests or approved sales",
    description: 'Once per season, and again after it was returned (409 otherwise, and when there is nothing to consolidate).',
  })
  @ApiResult(Consolidated, { status: 201 })
  consolidate(@Body({ schema: ConsolidateDto }) body: ConsolidateDto) {
    return this.consolidations.consolidate(body);
  }

  @Post('consolidations/:id/verify')
  @HttpCode(200)
  @Permission(...keys('verify'))
  @ApiOperation({ summary: 'Supervisory Committee: verify a consolidated record' })
  @ApiResult(Consolidated)
  verify(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.consolidations.move(id, 'verify', body.reason);
  }

  @Post('consolidations/:id/approve')
  @HttpCode(200)
  @Permission(...keys('approve'))
  @ApiOperation({ summary: 'Board: approve a verified consolidated record' })
  @ApiResult(Consolidated)
  approve(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.consolidations.move(id, 'approve', body.reason);
  }

  @Post('consolidations/:id/return')
  @HttpCode(200)
  @Permission(...keys('verify'), ...keys('approve'))
  @ApiOperation({ summary: 'Send a consolidated record back to staff, with what must be corrected' })
  @ApiResult(Consolidated)
  sendBack(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.consolidations.move(id, 'return', body.reason);
  }

  // ── Taxes on sales ──

  @Get('taxes')
  @SignedIn()
  @ApiOperation({ summary: 'The types of tax on sales' })
  @ApiResult(SaleTaxTypeDto, { isArray: true })
  listTaxes() {
    return this.taxes.list();
  }

  @Post('taxes')
  @Permission('production.tax.set')
  @ApiOperation({ summary: 'Add a type of tax', description: 'It counts for the sales approved from now on.' })
  @ApiResult(Taxed, { status: 201 })
  addTax(@Body({ schema: SaveSaleTaxTypeDto }) body: SaveSaleTaxTypeDto) {
    return this.taxes.save(null, body);
  }

  @Patch('taxes/:id')
  @Permission('production.tax.set')
  @ApiOperation({ summary: 'Change, activate or deactivate a tax', description: 'Sales already approved keep the taxes fixed on them.' })
  @ApiResult(Taxed)
  updateTax(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveSaleTaxTypeDto }) body: SaveSaleTaxTypeDto) {
    return this.taxes.save(id, body);
  }

  // ── Production contributions ──

  @Get('contributions')
  @Permission('production.contribution.view')
  @ApiOperation({ summary: "Production contributions (a member's own; everyone's for staff, committees, DCO and BDE)" })
  @ApiResult(ContributionDto, { isArray: true })
  listContributions() {
    return this.contributions.list();
  }

  @Post('contributions')
  @Permission('production.contribution.record')
  @ApiOperation({
    summary: 'Record a production contribution',
    description: 'By Member ID: the name, telephone, cluster, value chain, category, variety, unit and value are filled in by the server.',
  })
  @ApiResult(Contributed, { status: 201 })
  recordContribution(@Body({ schema: SaveContributionDto }) body: SaveContributionDto) {
    return this.contributions.save(null, body);
  }

  @Patch('contributions/:id')
  @Permission('production.contribution.update')
  @ApiOperation({ summary: 'Correct a recorded or returned contribution; it is verified again' })
  @ApiResult(Contributed)
  updateContribution(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveContributionDto }) body: SaveContributionDto) {
    return this.contributions.save(id, body);
  }

  @Post('contributions/:id/verify')
  @HttpCode(200)
  @Permission('production.contribution.verify')
  @ApiOperation({ summary: 'Supervisory Committee: verify a recorded contribution' })
  @ApiResult(Contributed)
  verifyContribution(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.contributions.move(id, 'verify', body.reason);
  }

  @Post('contributions/:id/approve')
  @HttpCode(200)
  @Permission('production.contribution.approve')
  @ApiOperation({ summary: 'Board: approve a verified contribution, which can then be sold' })
  @ApiResult(Contributed)
  approveContribution(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.contributions.move(id, 'approve', body.reason);
  }

  @Post('contributions/:id/return')
  @HttpCode(200)
  @Permission('production.contribution.verify', 'production.contribution.approve')
  @ApiOperation({ summary: 'Return a contribution for correction (whoever has the current step)' })
  @ApiResult(Contributed)
  returnContribution(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.contributions.move(id, 'return', body.reason);
  }

  @Post('contributions/:id/reject')
  @HttpCode(200)
  @Permission('production.contribution.approve')
  @ApiOperation({ summary: 'Board: reject a verified contribution for good' })
  @ApiResult(Contributed)
  rejectContribution(@Param('id', { schema: idParam }) id: string, @Body({ schema: StepReasonDto }) body: StepReasonDto) {
    return this.contributions.move(id, 'reject', body.reason);
  }
}
