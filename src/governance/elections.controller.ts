import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { ElectionStepsService } from './election-steps.service.js';
import { ElectionsService } from './elections.service.js';
import {
  AddCandidateDto,
  ApplyDto,
  CandidatesByPositionDto,
  CastVoteDto,
  ConsentDto,
  DecideLeadersDto,
  DecideNominationDto,
  ElectionDto,
  ElectionNoteDto,
  ElectionResultDto as Result,
  ElectionStatusChangeDto,
  LeadersSubmissionDto,
  LeadersSubmissionResultDto,
  NominateDto,
  ParticipationResultDto,
  ReplaceCandidateDto,
  ReviewCandidateDto,
  SaveElectionDto,
  SaveRequirementsDto,
  ScreenCandidateDto,
  SubmitLeadersDto,
  VoteResultDto,
  WithdrawDto,
} from './dto/election.dto.js';

@ApiTags('Governance · Elections')
@ApiErrors()
@Controller('governance/elections')
export class ElectionsController {
  constructor(
    private readonly elections: ElectionsService,
    private readonly steps: ElectionStepsService,
  ) {}

  @Get()
  @Permission(
    'governance.election.view',
    'governance.election.plan',
    'governance.candidates.view',
    'governance.vote.cast',
    'governance.vote.results.view',
    'governance.candidates.nominate',
  )
  @ApiOperation({
    summary: 'Elections in your scope',
    description:
      'The BOD Secretary sees every plan; the Supervisory Committee and the Chair from the moment it is sent; everyone else once the Chair has published it. Candidates are shown once the list is published (earlier to the Secretary, the Committee, the Board and RCA); your own application always is. Vote counts are shown to members once the results are published, to officials once voting is closed. `ballots` holds only your own. Elections due are opened or closed first (Africa/Kigali).',
  })
  @ApiResult(ElectionDto, { isArray: true })
  list() {
    return this.elections.list();
  }

  @Post()
  @Permission('governance.election.plan')
  @ApiOperation({
    summary: 'Plan an election (BOD Secretary)',
    description: 'The plan is a draft until it is sent to the Supervisory Committee (PATCH …/status).',
  })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveElectionDto }) body: SaveElectionDto) {
    return this.elections.create(body);
  }

  @Patch(':id')
  @Permission('governance.election.update', 'governance.candidates.prepare')
  @ApiOperation({
    summary: 'Update the plan',
    description:
      'The BOD Secretary while it is a draft and until the Supervisory Committee has verified it; the Committee while it verifies it. Afterwards the Chair may still change the calendar, until voting starts (409 for anything else). Calendar moments left out keep their value.',
  })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveElectionDto }) body: SaveElectionDto) {
    return this.elections.update(id, body);
  }

  @Delete(':id')
  @Permission('governance.election.plan')
  @ApiOperation({ summary: 'Delete a draft plan that was never sent (BOD Secretary)' })
  @ApiResult(messageSchema)
  remove(@Param('id', { schema: idParam }) id: string) {
    return this.steps.remove(id);
  }

  @Patch(':id/status')
  @Permission(
    'governance.candidates.prepare',
    'governance.election.verify',
    'governance.election.approve',
    'governance.election.update',
    'governance.election.close',
  )
  @ApiOperation({
    summary: 'Move the plan to its next step',
    description:
      'Secretary: `Planning` → `Committee review`. Supervisory Committee, with its `verification`: → `Plan review` (every point correct) or back to `Planning`. Chair: → `Nominations open` (publishes the plan) or back to `Committee review` with a reason. `Nominations closed`: the Chair at any time, the Secretary once the deadline to apply has passed. `Postponed` (reason and new `votingDay`), `Cancelled` (reason) and back to `Planning` from `Postponed`: the Chair. Refused (409) from any other status, or when the dates of the plan have passed.',
  })
  @ApiResult(Result)
  setStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionStatusChangeDto }) body: ElectionStatusChangeDto) {
    return this.steps.setStatus(id, body);
  }

  @Put(':id/requirements')
  @Permission('governance.election.plan')
  @ApiOperation({
    summary: 'Set the documents and conditions asked of every candidate',
    description: 'Replaces the list, on top of the national criteria, until the Supervisory Committee has verified the plan (409 afterwards). Entries for the other body are left out.',
  })
  @ApiResult(Result)
  saveRequirements(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveRequirementsDto }) body: SaveRequirementsDto) {
    return this.steps.saveRequirements(id, body);
  }

  @Get(':id/candidates')
  @Permission('governance.candidates.view', 'governance.candidates.check', 'governance.election.view', 'governance.vote.cast')
  @ApiOperation({
    summary: 'Who applied for each position',
    description: 'Those who prepare or check the list see every application; members see the approved candidates once the list is published (403 before).',
  })
  @ApiResult(CandidatesByPositionDto, { isArray: true })
  candidates(@Param('id', { schema: idParam }) id: string) {
    return this.steps.candidates(id);
  }

  @Post(':id/candidates')
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Put a member forward (BOD Secretary, until the applications are sent to the Supervisory Committee)' })
  @ApiResult(Result, { status: 201 })
  addCandidate(@Param('id', { schema: idParam }) id: string, @Body({ schema: AddCandidateDto }) body: AddCandidateDto) {
    return this.elections.addCandidate(id, body);
  }

  @Post(':id/candidates/:candidateId/replace')
  @HttpCode(200)
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Replace a candidate RCA raised a claim on' })
  @ApiResult(Result)
  replace(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: ReplaceCandidateDto }) body: ReplaceCandidateDto,
  ) {
    return this.elections.replaceCandidate(id, candidateId, body.name);
  }

  @Delete(':id/candidates/:candidateId')
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Remove a candidate you put forward, before anyone decided on them' })
  @ApiResult(Result)
  removeCandidate(@Param('id', { schema: idParam }) id: string, @Param('candidateId', { schema: idParam }) candidateId: string) {
    return this.elections.removeCandidate(id, candidateId);
  }

  @Post(':id/candidates/:candidateId/review')
  @HttpCode(200)
  @Permission('governance.candidates.review')
  @ApiOperation({ summary: 'RCA: approve a candidate or raise a claim (with the reason)' })
  @ApiResult(Result)
  review(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: ReviewCandidateDto }) body: ReviewCandidateDto,
  ) {
    return this.elections.reviewCandidate(id, candidateId, body);
  }

  @Post(':id/candidates/:candidateId/screening')
  @HttpCode(200)
  @Permission('governance.candidates.prepare')
  @ApiOperation({
    summary: 'BOD Secretary: check an application, requirement by requirement',
    description:
      'From the moment applications open until they are sent to the Supervisory Committee. Every requirement of the election is answered; one not fulfilled needs a note. Never on your own application or suggestion (403).',
  })
  @ApiResult(Result)
  screen(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: ScreenCandidateDto }) body: ScreenCandidateDto,
  ) {
    return this.steps.screen(id, candidateId, body);
  }

  @Post(':id/send-to-committee')
  @HttpCode(200)
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Secretary: send the screened applications to the Supervisory Committee' })
  @ApiResult(Result)
  toCommittee(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'to-committee');
  }

  @Post(':id/return-candidates')
  @HttpCode(200)
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Supervisory Committee: send the applications back to the Secretary (say what to check again)' })
  @ApiResult(Result)
  returnCandidates(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionNoteDto }) body: ElectionNoteDto) {
    return this.elections.moveList(id, 'return-candidates', body.note);
  }

  @Post(':id/send-to-board')
  @HttpCode(200)
  @Permission('governance.candidates.check')
  @ApiOperation({ summary: 'Supervisory Committee: send the candidate list to the Chair' })
  @ApiResult(Result)
  toBoard(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'to-board');
  }

  @Post(':id/return')
  @HttpCode(200)
  @Permission('governance.election.approve', 'governance.candidates.submit')
  @ApiOperation({ summary: 'Chairperson: return the list to the Supervisory Committee (say what to change)' })
  @ApiResult(Result)
  returnList(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionNoteDto }) body: ElectionNoteDto) {
    return this.elections.moveList(id, 'return', body.note);
  }

  @Post(':id/approve-list')
  @HttpCode(200)
  @Permission('governance.election.approve')
  @ApiOperation({
    summary: 'Chairperson: approve the candidate list and publish it to all members',
    description: 'From Board review, with a candidate for every position. Refused (403) to whoever sent the list. Candidates are never sent to RCA: only the elected leaders are.',
  })
  @ApiResult(Result)
  approveList(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'approve-list');
  }

  @Post(':id/send-to-rca')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({ summary: 'Chairperson: resend a list RCA raised claims on', description: 'Only for lists RCA was already reviewing; new lists are published with …/approve-list.' })
  @ApiResult(Result)
  toRca(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'to-rca');
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({ summary: 'Chairperson: publish the list RCA approved to all members' })
  @ApiResult(Result)
  publish(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'publish');
  }

  @Post(':id/open')
  @HttpCode(200)
  @Permission('governance.election.invite')
  @ApiOperation({
    summary: 'Open the vote by hand within the voting window',
    description:
      'Voting opens by itself on the voting day (Africa/Kigali) once the list is published, and votes are taken between `votingStart` and `votingEnd`. The eligible members are counted when it opens.',
  })
  @ApiResult(Result)
  open(@Param('id', { schema: idParam }) id: string) {
    return this.elections.open(id);
  }

  @Post(':id/vote')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({
    summary: 'Vote: one secret ballot per member, inside the voting hours',
    description:
      'A candidate for every position (422 when one is missing). A ballot is cast once and never changed: a second one is refused (409), as is a vote after the voting hours.',
  })
  @ApiResult(VoteResultDto)
  vote(@Param('id', { schema: idParam }) id: string, @Body({ schema: CastVoteDto }) body: CastVoteDto) {
    return this.elections.vote(id, body);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permission('governance.election.close')
  @ApiOperation({
    summary: 'Close the vote early and count the results',
    description: 'Voting also closes on its own at the end of the voting window. Members see the results only once they are published.',
  })
  @ApiResult(Result)
  close(@Param('id', { schema: idParam }) id: string) {
    return this.elections.close(id);
  }

  @Post(':id/verify-results')
  @HttpCode(200)
  @Permission('governance.results.verify')
  @ApiOperation({
    summary: 'Supervisory Committee: check the count and send the results to the Chair',
    description: 'Once voting is closed, and once only (409). The results cannot be published before it.',
  })
  @ApiResult(Result)
  verifyResults(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionNoteDto }) body: ElectionNoteDto) {
    return this.elections.verifyResults(id, body.note);
  }

  @Post(':id/publish-results')
  @HttpCode(200)
  @Permission('governance.election.announce', 'governance.election.close')
  @ApiOperation({
    summary: 'Publish the checked results to members',
    description: 'From Closed to Results published, once the Supervisory Committee has checked the count (409 before). Candidates are emailed whether they were elected.',
  })
  @ApiResult(Result)
  publishResults(@Param('id', { schema: idParam }) id: string) {
    return this.elections.publishResults(id);
  }

  // ── Elected leaders sent to RCA ───────────────────────────────────────

  @Get(':id/rca-submission')
  @Permission('governance.candidates.submit', 'governance.election.view', 'governance.leaders.approve')
  @ApiOperation({
    summary: 'The elected leaders sent to RCA, and RCA’s answer',
    description: 'Before they are sent, `status` is `Not submitted` and `leaders` the winners of the published results.',
  })
  @ApiResult(LeadersSubmissionDto)
  submission(@Param('id', { schema: idParam }) id: string) {
    return this.steps.submission(id);
  }

  @Post(':id/rca-submission')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({
    summary: 'Chairperson: send the elected leaders to RCA',
    description:
      'Once the results are published. The winners come from the counted votes; a tie or a position without votes is refused (409, naming it). Candidates who were not elected are never sent. Again only after RCA returned the list.',
  })
  @ApiResult(LeadersSubmissionResultDto)
  submitLeaders(@Param('id', { schema: idParam }) id: string, @Body({ schema: SubmitLeadersDto }) body: SubmitLeadersDto) {
    return this.steps.submitLeaders(id, body);
  }

  @Post(':id/rca-submission/decision')
  @HttpCode(200)
  @Permission('governance.leaders.approve')
  @ApiOperation({ summary: 'RCA: approve the elected leaders, or return them with comments' })
  @ApiResult(LeadersSubmissionResultDto)
  decideLeaders(@Param('id', { schema: idParam }) id: string, @Body({ schema: DecideLeadersDto }) body: DecideLeadersDto) {
    return this.steps.decideLeaders(id, body);
  }

  // ── Members ──────────────────────────────────────────────────────────

  @Post(':id/participation')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({
    summary: 'Confirm you take part (participation register, not a vote)',
    description:
      'Once the list is published and until voting closes. Once per member and election: a repeat returns the first confirmation and does not count again.',
  })
  @ApiResult(ParticipationResultDto)
  participate(@Param('id', { schema: idParam }) id: string) {
    return this.elections.participate(id);
  }

  @Post(':id/applications')
  @Permission('governance.candidates.nominate')
  @ApiOperation({
    summary: 'Apply for a position (your own candidacy)',
    description:
      'Between the start and the end of applications. Answer every requirement in `evidence` (or confirm the national criteria in `criteria`); documents are uploaded first with POST /files. A required one missing is refused (422). One application per member and election (409).',
  })
  @ApiResult(Result, { status: 201 })
  apply(@Param('id', { schema: idParam }) id: string, @Body({ schema: ApplyDto }) body: ApplyDto) {
    return this.elections.apply(id, body);
  }

  @Post(':id/nominations')
  @Permission('governance.candidates.nominate')
  @ApiOperation({
    summary: 'Propose a candidate: yourself or another member',
    description:
      'Proposing yourself is an application: answer every requirement in `evidence` (422 when a required one is missing), once per election (409). Another member is emailed and may accept, with their documents, or refuse (POST …/consent); you cannot suggest someone for the position you applied for (409).',
  })
  @ApiResult(Result, { status: 201 })
  nominate(@Param('id', { schema: idParam }) id: string, @Body({ schema: NominateDto }) body: NominateDto) {
    return this.elections.nominate(id, body);
  }

  @Post(':id/nominations/:candidateId/consent')
  @HttpCode(200)
  @Permission('governance.candidates.nominate', 'governance.vote.cast')
  @ApiOperation({
    summary: 'The member proposed accepts to stand (confirming the criteria) or refuses',
  })
  @ApiResult(Result)
  consent(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: ConsentDto }) body: ConsentDto,
  ) {
    return this.elections.consent(id, candidateId, body);
  }

  @Post(':id/nominations/:candidateId/decision')
  @HttpCode(200)
  @Permission('governance.candidates.check')
  @ApiOperation({
    summary: 'Supervisory Committee: approve a candidate, or reject them with the reason',
    description:
      'From the moment applications open until the list goes to the Chair; never on your own application or suggestion (403). Approving needs every required item fulfilled in the Secretary’s screening (422). The proposer and the candidate are told.',
  })
  @ApiResult(Result)
  decideNomination(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: DecideNominationDto }) body: DecideNominationDto,
  ) {
    return this.elections.decideNomination(id, candidateId, body);
  }

  @Post(':id/applications/:candidateId/withdraw')
  @HttpCode(200)
  @Permission('governance.candidates.nominate', 'governance.vote.cast')
  @ApiOperation({
    summary: 'Withdraw your candidacy (or your proposal still waiting) before voting starts',
    description: 'Refused (409) at or after the start of the voting window.',
  })
  @ApiResult(Result)
  withdraw(
    @Param('id', { schema: idParam }) id: string,
    @Param('candidateId', { schema: idParam }) candidateId: string,
    @Body({ schema: WithdrawDto }) body: WithdrawDto,
  ) {
    return this.elections.withdraw(id, candidateId, body.reason);
  }
}
