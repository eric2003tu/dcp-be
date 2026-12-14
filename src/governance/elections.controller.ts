import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ElectionsService } from './elections.service.js';
import {
  AddCandidateDto,
  ApplyDto,
  CastVoteDto,
  ConsentDto,
  DecideNominationDto,
  ElectionDto,
  ElectionNoteDto,
  ElectionResultDto as Result,
  NominateDto,
  ParticipationResultDto,
  ReplaceCandidateDto,
  ReviewCandidateDto,
  SaveElectionDto,
  VoteResultDto,
  WithdrawDto,
} from './dto/election.dto.js';

@ApiTags('Governance · Elections')
@ApiErrors()
@Controller('governance/elections')
export class ElectionsController {
  constructor(private readonly elections: ElectionsService) {}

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
      'Members see published elections, those open for proposals and those they applied or were proposed in; those who prepare or review the list see every stage. Candidates are shown once the list is published (earlier to the Board and RCA). Vote counts are shown to members once the results are published, to officials once voting is closed. `ballots` holds only your own. Polls past their voting window (Africa/Kigali) are closed first.',
  })
  @ApiResult(ElectionDto, { isArray: true })
  list() {
    return this.elections.list();
  }

  @Post()
  @Permission('governance.election.plan')
  @ApiOperation({ summary: 'Plan and schedule an election' })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveElectionDto }) body: SaveElectionDto) {
    return this.elections.create(body);
  }

  @Patch(':id')
  @Permission('governance.election.update')
  @ApiOperation({ summary: 'Update the plan or schedule (while planning or in Board review)' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveElectionDto }) body: SaveElectionDto) {
    return this.elections.update(id, body);
  }

  @Post(':id/candidates')
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Add a candidate (BOD Secretary, while planning)' })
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
  @ApiOperation({ summary: 'Remove a candidate (while planning)' })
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

  @Post(':id/send-to-board')
  @HttpCode(200)
  @Permission('governance.candidates.prepare')
  @ApiOperation({ summary: 'Secretary: send the candidate list to the Board' })
  @ApiResult(Result)
  toBoard(@Param('id', { schema: idParam }) id: string) {
    return this.elections.moveList(id, 'to-board');
  }

  @Post(':id/return')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({ summary: 'Chairperson: return the list to the Secretary (say what to change)' })
  @ApiResult(Result)
  returnList(@Param('id', { schema: idParam }) id: string, @Body({ schema: ElectionNoteDto }) body: ElectionNoteDto) {
    return this.elections.moveList(id, 'return', body.note);
  }

  @Post(':id/send-to-rca')
  @HttpCode(200)
  @Permission('governance.candidates.submit')
  @ApiOperation({ summary: 'Chairperson: send the list to RCA for review' })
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
    summary: 'Open the vote within the voting window (eligible members are counted then)',
    description: 'The window is the voting day in Africa/Kigali, between `votingStart` and `votingEnd` when they are set.',
  })
  @ApiResult(Result)
  open(@Param('id', { schema: idParam }) id: string) {
    return this.elections.open(id);
  }

  @Post(':id/vote')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({
    summary: 'Vote: one secret vote per member and position, inside the voting window',
    description:
      'A retry of a vote already recorded answers 200 with the same receipt and changes nothing. After the voting window the poll is closed and the vote refused (409).',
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

  @Post(':id/publish-results')
  @HttpCode(200)
  @Permission('governance.election.announce', 'governance.election.close')
  @ApiOperation({
    summary: 'Publish the checked results to members',
    description: 'From Closed to Results published. Candidates are emailed whether they were elected.',
  })
  @ApiResult(Result)
  publishResults(@Param('id', { schema: idParam }) id: string) {
    return this.elections.publishResults(id);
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
      'While the list is being prepared and until the application deadline. Confirm every required leader criterion; attach documents (ids from POST /files). One application per position (409); the BOD Secretary accepts or declines it.',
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
      'Proposing yourself is an application. Another member is emailed and must accept (POST …/consent) before the BOD Secretary can put them on the list. One proposal per member and position (409).',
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
  @Permission('governance.candidates.prepare')
  @ApiOperation({
    summary: 'BOD Secretary: accept a proposal onto the list, or decline it with the reason',
    description: 'A proposal of another member can be accepted only after they consented. The proposer and the nominee are emailed.',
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
