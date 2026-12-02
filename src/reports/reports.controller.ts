import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { ReportsService } from './reports.service.js';
import { SearchService } from './search.service.js';
import {
  REPORT_FAMILIES,
  ReportCatalogueDto,
  ReportDto,
  ReportQueryDto,
  SearchQueryDto,
  SearchResultDto,
  type ReportFamily,
} from './dto/reports.dto.js';
import { z } from 'zod';

@ApiTags('Reports and search')
@ApiErrors()
@Controller()
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly searcher: SearchService,
  ) {}

  @Get('reports')
  @Permission('reports.generate')
  @ApiOperation({ summary: 'The reports that can be generated' })
  @ApiResult(ReportCatalogueDto)
  catalogue() {
    return this.reports.catalogue();
  }

  @Get('reports/:family')
  @Permission('reports.generate')
  @ApiProduces('application/json', 'text/csv')
  @ApiOperation({
    summary: 'Generate a report (JSON, or CSV to download)',
    description:
      "Each role gets the report of the data it can see; the module's own permission applies too. The page exports the same rows to Excel and PDF.",
  })
  @ApiResult(ReportDto)
  async generate(
    @Param('family', { schema: z.enum(REPORT_FAMILIES) }) family: ReportFamily,
    @Query({ schema: ReportQueryDto }) query: ReportQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.reports.generate(family, query);
    if ('csv' in result) {
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      return result.csv;
    }
    return result.report;
  }

  @Get('search')
  @Permission('general.search')
  @ApiOperation({ summary: 'Search members, meetings, announcements, elections, products, transactions, assets and cases' })
  @ApiResult(SearchResultDto, { isArray: true })
  search(@Query({ schema: SearchQueryDto }) query: SearchQueryDto) {
    return this.searcher.search(query.q);
  }
}
