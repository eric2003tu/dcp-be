import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ActorService } from '../access/actor.service.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { GovernanceDashboardService } from './governance-dashboard.service.js';
import { RosterService } from './roster.service.js';
import { RulesService } from './rules.service.js';
import { DashboardQueryDto, GovernanceDashboardDto } from './dto/governance-dashboard.dto.js';
import { GovernanceRulesDto, SaveCriterionDto, ShareLimitDto, TermLimitDto } from './dto/rules.dto.js';

const RosterQueryDto = z.object({
  /** Also the cooperative's employees (e.g. to own action items). */
  withStaff: z.stringbool().default(false),
});

@ApiTags('Governance')
@ApiErrors()
@Controller('governance')
export class GovernanceController {
  constructor(
    private readonly dashboard: GovernanceDashboardService,
    private readonly rules: RulesService,
    private readonly roster: RosterService,
    private readonly actors: ActorService,
  ) {}

  @Get('dashboard')
  @Permission('governance.dashboard.view')
  @ApiOperation({
    summary: 'Governance dashboard',
    description:
      'For one cooperative: `election` (the latest held, or `electionId`: eligible, voted, turnout, voters by sex) and the figures of the meetings from `from` to `to`. Also, for everything in your area: election results per candidate, meetings by status and type, invitations, attendance, quorum, days left on the leaders’ term, minutes and action items. 403 for a cooperative outside your area, 404 for an unknown election.',
  })
  @ApiResult(GovernanceDashboardDto)
  overview(@Query({ schema: DashboardQueryDto }) query: DashboardQueryDto) {
    return this.dashboard.overview(query);
  }

  @Get('roster')
  @SignedIn()
  @ApiOperation({ summary: 'People of your cooperative (invitations, candidates, action-item owners)' })
  @ApiResult(z.array(z.string()))
  async people(@Query({ schema: RosterQueryDto }) query: z.infer<typeof RosterQueryDto>) {
    const actor = await this.actors.current();
    return this.roster.roster(actor.cooperativeId, { withStaff: query.withStaff });
  }

  @Get('rules')
  @SignedIn()
  @ApiOperation({ summary: 'National rules: term limit and criteria for leaders' })
  @ApiResult(GovernanceRulesDto)
  getRules() {
    return this.rules.get();
  }

  @Put('rules/term-limit')
  @Permission('governance.term-limit.set')
  @ApiOperation({ summary: 'Set the term length and the maximum consecutive terms' })
  @ApiResult(messageSchema)
  setTermLimit(@Body({ schema: TermLimitDto }) body: TermLimitDto) {
    return this.rules.setTermLimit(body);
  }

  @Put('rules/share-limit')
  @Permission('governance.rules.national')
  @ApiOperation({ summary: 'Set how many shares one member may hold (RCA)' })
  @ApiResult(messageSchema)
  setShareLimit(@Body({ schema: ShareLimitDto }) body: ShareLimitDto) {
    return this.rules.setShareLimit(body);
  }

  @Post('rules/criteria')
  @Permission('governance.leader-criteria.set')
  @ApiOperation({ summary: 'Add a criterion for leaders to be voted' })
  @ApiResult(z.object({ id: z.string(), message: z.string() }), { status: 201 })
  addCriterion(@Body({ schema: SaveCriterionDto }) body: SaveCriterionDto) {
    return this.rules.saveCriterion(null, body);
  }

  @Patch('rules/criteria/:id')
  @Permission('governance.leader-criteria.set')
  @ApiOperation({ summary: 'Update a criterion' })
  @ApiResult(z.object({ id: z.string(), message: z.string() }))
  updateCriterion(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveCriterionDto }) body: SaveCriterionDto) {
    return this.rules.saveCriterion(id, body);
  }

  @Delete('rules/criteria/:id')
  @HttpCode(204)
  @Permission('governance.leader-criteria.set')
  @ApiOperation({ summary: 'Remove a criterion' })
  async removeCriterion(@Param('id', { schema: idParam }) id: string) {
    await this.rules.removeCriterion(id);
  }
}
