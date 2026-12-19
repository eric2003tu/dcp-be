import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiIdempotencyKey, IDEMPOTENCY_HEADER, requestKey } from '../common/idempotency.js';
import { idParam } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { AppealsService } from './appeals.service.js';
import { CandidatesService } from './candidates.service.js';
import { ElectionPlanSavedDto, PlanReasonDto, RequirementVersionDto, RequirementVersionSavedDto, SaveRequirementVersionDto } from './dto/election-plan.dto.js';
import {
  AppealDto,
  AppealInputDto,
  AppealSavedDto,
  CommitteeDecisionDto,
  CommitteeDecisionSavedDto,
  ConfirmCandidatesDto,
  DecideAppealDto,
  PlanApplicationDto,
  PlanApplicationInputDto,
  PlanApplicationSavedDto,
  PlanQueryDto,
  PositionReviewDto,
  requirementCheckSchema,
  ReviewLockedDto,
  SubmitReviewDto,
} from './dto/plan-candidate.dto.js';
import { READ_PLANS } from './election-plans.service.js';
import { RequirementsService } from './requirements.service.js';

const TAG = 'Governance · Election candidates';

@ApiTags(TAG)
@ApiErrors()
@Controller('governance/election-requirements')
export class RequirementsController {
  constructor(private readonly requirements: RequirementsService) {}

  @Get('versions')
  @Permission('governance.requirements.save', ...READ_PLANS)
  @ApiOperation({ summary: 'What candidates need for each position, every saved version', description: 'Newest first. A saved version never changes: plans keep the one they were made with.' })
  @ApiResult(RequirementVersionDto, { isArray: true })
  versions() {
    return this.requirements.versions();
  }

  @Post('versions')
  @Permission('governance.requirements.save')
  @ApiOperation({ summary: 'Save the requirements as a new version (System Administrator)' })
  @ApiResult(RequirementVersionSavedDto, { status: 201 })
  save(@Body({ schema: SaveRequirementVersionDto }) body: SaveRequirementVersionDto) {
    return this.requirements.save(body);
  }
}

@ApiTags(TAG)
@ApiErrors()
@Controller('governance/applications')
export class ApplicationsController {
  constructor(private readonly candidates: CandidatesService) {}

  @Get()
  @Permission(...READ_PLANS)
  @ApiOperation({
    summary: 'Applications of an election plan (`planId`)',
    description: 'Officers see every application, members the accepted candidates once the Chair published them. Documents are listed only for the candidate and those who decide on them.',
  })
  @ApiResult(PlanApplicationDto, { isArray: true })
  forPlan(@Query({ schema: PlanQueryDto }) { planId }: PlanQueryDto) {
    return this.candidates.forPlan(planId);
  }

  @Get('mine')
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Your own applications' })
  @ApiResult(PlanApplicationDto, { isArray: true })
  mine() {
    return this.candidates.mine();
  }

  @Get('checks')
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'What DCS checks about you before you apply: ID, share capital, roles elsewhere' })
  @ApiResult(requirementCheckSchema, { isArray: true })
  checks(@Query({ schema: PlanQueryDto }) { planId }: PlanQueryDto) {
    return this.candidates.checks(planId);
  }

  @Post()
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Apply for a position', description: '422 when applications are closed, you already applied, a check fails or a document is missing. Upload the documents first (POST /files).' })
  @ApiIdempotencyKey()
  @ApiResult(PlanApplicationSavedDto, { status: 201 })
  apply(@Body({ schema: PlanApplicationInputDto }) body: PlanApplicationInputDto, @Headers(IDEMPOTENCY_HEADER) key?: string) {
    return this.candidates.apply(body, requestKey(key));
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Withdraw your own application, with a reason, until voting starts' })
  @ApiResult(PlanApplicationSavedDto)
  withdraw(@Param('id', { schema: idParam }) id: string, @Body({ schema: PlanReasonDto }) { reason }: PlanReasonDto) {
    return this.candidates.withdraw(id, reason);
  }
}

@ApiTags(TAG)
@ApiErrors()
@Controller('governance/committee-reviews')
export class CommitteeReviewsController {
  constructor(private readonly candidates: CandidatesService) {}

  @Get()
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Each position with its candidates and your decisions (Supervisory Committee)' })
  @ApiResult(PositionReviewDto, { isArray: true })
  reviews() {
    return this.candidates.reviews();
  }

  @Put('decisions/:applicationId')
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Approve or reject a candidate', description: 'Rejecting needs a requirement not met or a note. It can change until the position is made final. Nobody decides on their own application.' })
  @ApiResult(CommitteeDecisionSavedDto)
  decide(@Param('applicationId', { schema: idParam }) id: string, @Body({ schema: CommitteeDecisionDto }) body: CommitteeDecisionDto) {
    return this.candidates.decide(id, body);
  }

  @Post('submit')
  @HttpCode(200)
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Make the decisions of a position final and tell each member' })
  @ApiResult(ReviewLockedDto)
  submit(@Body({ schema: SubmitReviewDto }) { planId, positionId }: SubmitReviewDto) {
    return this.candidates.submit(planId, positionId);
  }

  @Post('confirm')
  @HttpCode(200)
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Confirm the candidates and ask the Chair to publish them' })
  @ApiResult(ElectionPlanSavedDto)
  confirm(@Body({ schema: ConfirmCandidatesDto }) { planId }: ConfirmCandidatesDto) {
    return this.candidates.confirm(planId);
  }
}

@ApiTags(TAG)
@ApiErrors()
@Controller('governance/appeals')
export class AppealsController {
  constructor(private readonly appeals: AppealsService) {}

  @Get()
  @Permission('governance.appeal.decide')
  @ApiOperation({ summary: 'Appeals of candidates who were not accepted (BOD Chairperson, RCA, district)' })
  @ApiResult(AppealDto, { isArray: true })
  list() {
    return this.appeals.list();
  }

  @Get('mine')
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Your own appeals' })
  @ApiResult(AppealDto, { isArray: true })
  mine() {
    return this.appeals.mine();
  }

  @Get(':id')
  @Permission('governance.appeal.decide', 'governance.candidates.nominate')
  @ApiOperation({ summary: 'One appeal, for the candidate and those who decide' })
  @ApiResult(AppealDto)
  get(@Param('id', { schema: idParam }) id: string) {
    return this.appeals.get(id);
  }

  @Post()
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Appeal when your application was not accepted, until voting starts', description: 'One open appeal per application. The Chair, RCA and the officers of the district are told.' })
  @ApiResult(AppealSavedDto, { status: 201 })
  create(@Body({ schema: AppealInputDto }) body: AppealInputDto) {
    return this.appeals.create(body);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Permission('governance.appeal.decide')
  @ApiOperation({ summary: 'Uphold or dismiss an appeal, with the reason (BOD Chairperson, RCA, district)', description: 'Upheld before voting starts, the member becomes a candidate.' })
  @ApiResult(AppealSavedDto)
  decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: DecideAppealDto }) body: DecideAppealDto) {
    return this.appeals.decide(id, body);
  }
}
