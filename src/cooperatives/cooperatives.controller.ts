import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { CooperativesService } from './cooperatives.service.js';
import {
  ArchiveCooperativeDto,
  CmisInfoDto,
  CmisLookupQueryDto,
  CmisLookupResultDto,
  CooperativeDto,
  PortfolioDto,
  RegisterFromCmisDto,
  RegisteredCooperativeDto,
} from './dto/cooperatives.dto.js';

@ApiTags('Cooperatives')
@ApiErrors()
@Controller('cooperatives')
export class CooperativesController {
  constructor(private readonly cooperatives: CooperativesService) {}

  @Get()
  @SignedIn()
  @ApiOperation({ summary: 'Cooperatives in your scope (own, sector, district or all)' })
  @ApiResult(CooperativeDto, { isArray: true })
  list() {
    return this.cooperatives.list();
  }

  @Get('registry')
  @Permission('cooperatives.registry.view')
  @ApiOperation({ summary: 'Cooperatives registered in DCS, with their CMIS record' })
  @ApiResult(RegisteredCooperativeDto, { isArray: true })
  registry() {
    return this.cooperatives.registry();
  }

  @Get('portfolio')
  @Permission('cooperatives.portfolio.view')
  @ApiOperation({ summary: 'RCA portfolio: every cooperative’s health, activity and issues to follow up' })
  @ApiResult(PortfolioDto)
  portfolio() {
    return this.cooperatives.portfolio();
  }

  @Get('cmis')
  @Permission('cooperatives.cmis.retrieve')
  @ApiOperation({ summary: 'Whether CMIS is connected (else sample references to try)' })
  @ApiResult(CmisInfoDto)
  cmisInfo() {
    return this.cooperatives.cmisInfo();
  }

  @Get('cmis/registry')
  @Permission('cooperatives.cmis.retrieve')
  @ApiOperation({ summary: 'List the CMIS registry available to the configured development sandbox' })
  @ApiResult(z.array(z.object({
    cooperative: z.record(z.string(), z.unknown()), memberCount: z.number(), peopleCount: z.number(),
    synced: z.boolean(), syncedAt: z.string().nullable(), accountCount: z.number(),
  })))
  cmisRegistry() {
    return this.cooperatives.cmisRegistry();
  }

  @Post('cmis/sync-all')
  @HttpCode(200)
  @Permission('cooperatives.cmis.register')
  @ApiOperation({ summary: 'Sync all CMIS cooperatives, members and accounts (development sandbox)' })
  syncAllCmis() {
    return this.cooperatives.syncAllCmis();
  }

  @Post('cmis/sync')
  @HttpCode(200)
  @Permission('cooperatives.cmis.register')
  @ApiOperation({ summary: 'Sync one CMIS cooperative, members and accounts (development sandbox)' })
  syncCmis(@Body({ schema: CmisLookupQueryDto }) body: CmisLookupQueryDto) {
    return this.cooperatives.syncCmis(body.query);
  }

  @Get('cmis/lookup')
  @Permission('cooperatives.cmis.retrieve')
  @ApiOperation({ summary: 'Retrieve a cooperative from CMIS by Application Ref. No. or TIN and verify it' })
  @ApiResult(CmisLookupResultDto)
  lookup(@Query({ schema: CmisLookupQueryDto }) query: CmisLookupQueryDto) {
    return this.cooperatives.lookup(query.query);
  }

  @Post('cmis/register')
  @Permission('cooperatives.cmis.register')
  @ApiOperation({
    summary: 'Register a verified CMIS cooperative in DCS',
    description: 'Retrieved and verified again on the server. Refused when a check fails; warnings must be confirmed.',
  })
  @ApiResult(z.object({ id: z.string(), name: z.string(), message: z.string() }), { status: 201 })
  register(@Body({ schema: RegisterFromCmisDto }) body: RegisterFromCmisDto) {
    return this.cooperatives.register(body.query, body.confirmedWarnings);
  }

  @Get(':id')
  @SignedIn()
  @ApiOperation({ summary: 'One cooperative in your scope' })
  @ApiResult(CooperativeDto)
  get(@Param('id', { schema: idParam }) id: string) {
    return this.cooperatives.get(id);
  }

  @Delete(':id')
  @HttpCode(200)
  @Permission('cooperatives.registry.archive')
  @ApiOperation({
    summary: 'Delete a registered cooperative (it is archived, never erased)',
    description:
      'The cooperative leaves every list and its user accounts are closed (signed out, with the reason). Its members, finances, meetings and audit history are kept. The reason (5 characters or more) goes to the audit log.',
  })
  @ApiResult(messageSchema)
  archive(@Param('id', { schema: idParam }) id: string, @Body({ schema: ArchiveCooperativeDto }) body: ArchiveCooperativeDto) {
    return this.cooperatives.archive(id, body.reason);
  }
}
