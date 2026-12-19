import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiIdempotencyKey, IDEMPOTENCY_HEADER, requestKey } from '../common/idempotency.js';
import { idParam } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { CandidatesService } from './candidates.service.js';
import {
  AnswerInvitationDto,
  ElectionPlanDto,
  ElectionPlanInputDto,
  ElectionPlanSavedDto as Saved,
  InvitationSummaryDto,
  MyInvitationDto,
  PeopleQueryDto,
  personRefSchema,
  PlanReasonDto,
  PublishPlanDto,
} from './dto/election-plan.dto.js';
import { PlanSuggestDto, PlanSuggestedDto, PlanSuggestionDto } from './dto/plan-candidate.dto.js';
import { PlanBallotDto, PlanResultsDto, PlanVoteDto, PlanVoteReceiptDto, VotingTallyDto } from './dto/plan-voting.dto.js';
import { ElectionPlansService, READ_PLANS } from './election-plans.service.js';
import { VotingService } from './voting.service.js';

@ApiTags('Governance · Election plans')
@ApiErrors()
@Controller('governance/election-plans')
export class ElectionPlansController {
  constructor(
    private readonly plans: ElectionPlansService,
    private readonly candidates: CandidatesService,
    private readonly voting: VotingService,
  ) {}

  // ── The plan ─────────────────────────────────────────────────────────

  @Get()
  @Permission(...READ_PLANS)
  @ApiOperation({
    summary: 'Election plans in your scope, newest first',
    description:
      'Officers see every plan with its history; members the plans the Chair has published. The dates of each plan are applied first: applications open and close, voting opens and closes by themselves.',
  })
  @ApiResult(ElectionPlanDto, { isArray: true })
  list() {
    return this.plans.list();
  }

  @Get('people')
  @Permission(...READ_PLANS)
  @ApiOperation({ summary: 'Members who can be chosen: of your cooperative, or of the cooperative of a plan (`planId`)' })
  @ApiResult(personRefSchema, { isArray: true })
  people(@Query({ schema: PeopleQueryDto }) { planId }: PeopleQueryDto) {
    return this.plans.candidatesForBoard(planId);
  }

  @Get(':id')
  @Permission(...READ_PLANS)
  @ApiOperation({ summary: 'One election plan' })
  @ApiResult(ElectionPlanDto)
  get(@Param('id', { schema: idParam }) id: string) {
    return this.plans.get(id);
  }

  @Post()
  @Permission('governance.election.plan')
  @ApiOperation({ summary: 'Start an election plan (BOD Secretary)', description: 'A draft until it is sent: dates and settings may stay empty, and are never filled in for you.' })
  @ApiResult(Saved, { status: 201 })
  create(@Body({ schema: ElectionPlanInputDto }) body: ElectionPlanInputDto) {
    return this.plans.create(body);
  }

  @Put(':id')
  @Permission('governance.election.plan', 'governance.election.verify')
  @ApiOperation({ summary: 'Save the plan', description: 'The Secretary while it is a draft, the Supervisory Committee while it verifies it (409 otherwise).' })
  @ApiResult(Saved)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionPlanInputDto }) body: ElectionPlanInputDto) {
    return this.plans.update(id, body);
  }

  @Post(':id/send')
  @HttpCode(200)
  @Permission('governance.election.plan')
  @ApiOperation({ summary: 'Send the draft to the Supervisory Committee (BOD Secretary)', description: '422 with `fields` when something is missing or the dates are out of order; 409 once the invitation date has passed.' })
  @ApiResult(Saved)
  send(@Param('id', { schema: idParam }) id: string) {
    return this.plans.send(id);
  }

  @Post(':id/forward')
  @HttpCode(200)
  @Permission('governance.election.verify')
  @ApiOperation({ summary: 'Forward the verified plan to the Chair (Supervisory Committee)', description: 'Same checks as sending. After a revert, `version` goes up and `previous` keeps what the Chair saw.' })
  @ApiResult(Saved)
  forward(@Param('id', { schema: idParam }) id: string) {
    return this.plans.forward(id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Permission('governance.election.approve')
  @ApiOperation({ summary: 'Approve the plan (BOD Chairperson)' })
  @ApiResult(Saved)
  approve(@Param('id', { schema: idParam }) id: string) {
    return this.plans.approve(id);
  }

  @Post(':id/revert')
  @HttpCode(200)
  @Permission('governance.election.approve')
  @ApiOperation({ summary: 'Send a plan that is not published yet back to the Supervisory Committee, with a reason' })
  @ApiResult(Saved)
  revert(@Param('id', { schema: idParam }) id: string, @Body({ schema: PlanReasonDto }) { reason }: PlanReasonDto) {
    return this.plans.revert(id, reason);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Permission('governance.election.approve')
  @ApiOperation({ summary: 'Publish the approved plan and invite every member (BOD Chairperson)', description: 'Members are told in DCS and by email. Applications open on the invitation date.' })
  @ApiResult(Saved)
  publish(@Param('id', { schema: idParam }) id: string, @Body({ schema: PublishPlanDto }) { message }: PublishPlanDto) {
    return this.plans.publish(id, message);
  }

  @Post(':id/publish-candidates')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({ summary: 'Publish the candidates the Supervisory Committee confirmed (BOD Chairperson)' })
  @ApiResult(Saved)
  publishCandidates(@Param('id', { schema: idParam }) id: string) {
    return this.plans.publishCandidates(id);
  }

  // ── Invitations ──────────────────────────────────────────────────────

  @Get(':id/invitations/summary')
  @Permission('governance.election.approve')
  @ApiOperation({ summary: 'Answers to the invitation and progress towards the quorum (BOD Chairperson)', description: 'Counts only, never who gave which answer.' })
  @ApiResult(InvitationSummaryDto)
  invitationSummary(@Param('id', { schema: idParam }) id: string) {
    return this.voting.invitationSummary(id);
  }

  @Get(':id/invitations/mine')
  @Permission('governance.vote.cast')
  @ApiOperation({ summary: 'Your own answer to the invitation' })
  @ApiResult(MyInvitationDto)
  myInvitation(@Param('id', { schema: idParam }) id: string) {
    return this.voting.myInvitation(id);
  }

  @Post(':id/invitations/answer')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({ summary: 'Accept or decline the invitation', description: 'Declining needs a reason. The first answer stays: a second attempt returns it.' })
  @ApiIdempotencyKey()
  @ApiResult(MyInvitationDto)
  answer(@Param('id', { schema: idParam }) id: string, @Body({ schema: AnswerInvitationDto }) body: AnswerInvitationDto) {
    return this.voting.answer(id, body);
  }

  // ── Suggestions ──────────────────────────────────────────────────────

  @Get(':id/suggestions')
  @Permission(...READ_PLANS)
  @ApiOperation({ summary: 'Members suggested for each position', description: 'With how many members suggested them, never who.' })
  @ApiResult(PlanSuggestionDto, { isArray: true })
  suggestions(@Param('id', { schema: idParam }) id: string) {
    return this.candidates.suggestions(id);
  }

  @Post(':id/suggestions')
  @HttpCode(200)
  @Permission('governance.candidates.nominate')
  @ApiOperation({ summary: 'Suggest a member for a position', description: 'One per position while applications are open; the member is told.' })
  @ApiIdempotencyKey()
  @ApiResult(PlanSuggestedDto)
  suggest(@Param('id', { schema: idParam }) id: string, @Body({ schema: PlanSuggestDto }) body: PlanSuggestDto, @Headers(IDEMPOTENCY_HEADER) key?: string) {
    return this.candidates.suggest(id, body, requestKey(key));
  }

  // ── Voting ───────────────────────────────────────────────────────────

  @Get(':id/ballot')
  @Permission('governance.vote.cast')
  @ApiOperation({ summary: 'Your ballot: the candidates of each position and where you already voted' })
  @ApiResult(PlanBallotDto)
  ballot(@Param('id', { schema: idParam }) id: string) {
    return this.voting.ballot(id);
  }

  @Post(':id/ballot/votes')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({
    summary: 'Vote for a position, once',
    description: 'Only while voting is open. The vote is secret: DCS keeps that you voted, and adds the choice to the count without linking the two.',
  })
  @ApiIdempotencyKey()
  @ApiResult(PlanVoteReceiptDto)
  vote(@Param('id', { schema: idParam }) id: string, @Body({ schema: PlanVoteDto }) body: PlanVoteDto, @Headers(IDEMPOTENCY_HEADER) key?: string) {
    return this.voting.vote(id, body, requestKey(key));
  }

  @Get(':id/tally')
  @Permission('governance.results.verify', 'governance.election.approve')
  @ApiOperation({ summary: 'Who voted and who did not, and the count once voting is closed', description: 'Supervisory Committee and BOD Chairperson. `positions` is null while members still vote.' })
  @ApiResult(VotingTallyDto)
  tally(@Param('id', { schema: idParam }) id: string) {
    return this.voting.tally(id);
  }

  @Get(':id/results')
  @Permission(...READ_PLANS)
  @ApiOperation({ summary: 'The results', description: 'For everyone once published; for the Supervisory Committee and the Chair once the Committee sent them.' })
  @ApiResult(PlanResultsDto)
  results(@Param('id', { schema: idParam }) id: string) {
    return this.voting.results(id);
  }

  @Post(':id/results/request')
  @HttpCode(200)
  @Permission('governance.results.verify')
  @ApiOperation({
    summary: 'Send the counted results to the Chair (Supervisory Committee)',
    description: 'The candidates with the most votes take the seats of each position. Candidates tied for the last seat are not elected; the answer names the position.',
  })
  @ApiResult(Saved)
  requestResults(@Param('id', { schema: idParam }) id: string) {
    return this.voting.requestResults(id);
  }

  @Post(':id/results/publish')
  @HttpCode(200)
  @Permission('governance.election.close')
  @ApiOperation({ summary: 'Publish the elected team to every member (BOD Chairperson)' })
  @ApiResult(Saved)
  publishResults(@Param('id', { schema: idParam }) id: string) {
    return this.voting.publishResults(id);
  }
}
