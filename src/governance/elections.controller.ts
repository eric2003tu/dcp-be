import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ElectionsService } from './elections.service.js';
import {
  AddCandidateDto,
  CastVoteDto,
  ElectionDto,
  ElectionNoteDto,
  ReplaceCandidateDto,
  ReviewCandidateDto,
  SaveElectionDto,
} from './dto/election.dto.js';

const Result = z.object({ message: z.string(), election: ElectionDto });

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
  )
  @ApiOperation({
    summary: 'Elections in your scope',
    description:
      'Candidates are shown once the list is published (earlier to the Board and RCA); vote counts once voting is closed. `ballots` holds only your own.',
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
  @ApiOperation({ summary: 'Open the vote on voting day (eligible members are counted then)' })
  @ApiResult(Result)
  open(@Param('id', { schema: idParam }) id: string) {
    return this.elections.open(id);
  }

  @Post(':id/vote')
  @HttpCode(200)
  @Permission('governance.vote.cast')
  @ApiOperation({ summary: 'Vote: one secret vote per member and position' })
  @ApiResult(Result)
  vote(@Param('id', { schema: idParam }) id: string, @Body({ schema: CastVoteDto }) body: CastVoteDto) {
    return this.elections.vote(id, body);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permission('governance.election.close')
  @ApiOperation({ summary: 'Close the vote and count the results' })
  @ApiResult(Result)
  close(@Param('id', { schema: idParam }) id: string) {
    return this.elections.close(id);
  }
}
