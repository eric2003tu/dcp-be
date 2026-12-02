import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { DashboardService } from './dashboard.service.js';
import { ActivitySummaryDto, FiguresDto } from './dto/dashboard.dto.js';

@ApiTags('Dashboard')
@ApiErrors()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('activities')
  @SignedIn()
  @ApiOperation({
    summary: 'Completion of the activities you follow, from 1 January to today',
    description: 'Audits, inspections, arbitration, RCA reviews, GA decisions, corrective actions, meetings and minutes follow-up.',
  })
  @ApiResult(ActivitySummaryDto)
  activities() {
    return this.dashboard.activities();
  }

  @Get('figures')
  @SignedIn()
  @ApiOperation({ summary: 'Live figures of the cooperatives in your scope, and what waits for your action' })
  @ApiResult(FiguresDto)
  figures() {
    return this.dashboard.figures();
  }
}
