import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam, messageSchema } from '../common/schemas.js';
import { MinutesService } from './minutes.service.js';
import {
  ActionItemDoneDto,
  AnswerMinutesRequestDto,
  AskMinutesDto,
  EmailMinutesDto,
  MinutesDecisionDto,
  MinutesDto,
  SaveMinutesDto,
  ShareMinutesDto,
  ShareResultDto,
  UpdateMinutesDto,
} from './dto/minutes.dto.js';

const Result = z.object({ message: z.string(), minutes: MinutesDto });
const personParam = z.string().trim().min(1).max(200);

@ApiTags('Governance · Minutes')
@ApiErrors()
@Controller('governance/minutes')
export class MinutesController {
  constructor(private readonly minutes: MinutesService) {}

  @Get()
  @Permission('governance.minutes.view', 'governance.minutes.take', 'governance.minutes.review', 'governance.minutes.validate')
  @ApiOperation({
    summary: 'Minutes and resolutions',
    description:
      'The people who take, review and validate minutes see them all. Anyone else sees validated minutes of the meetings they attended or were given; an invitee who was absent gets them with `restricted: true` and no content, to ask for them.',
  })
  @ApiResult(MinutesDto, { isArray: true })
  list() {
    return this.minutes.list();
  }

  @Post()
  @Permission('governance.minutes.take')
  @ApiOperation({
    summary: 'Record the minutes of a meeting that was held (draft, or sent for validation)',
    description:
      'The discussion goes item by item in `agendaDiscussions` (items of the meeting’s agenda) and the general points in `summary`. A resolution is its text, or its text with the decision, the votes (never more than the people present) and its agenda item.',
  })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveMinutesDto }) body: SaveMinutesDto) {
    return this.minutes.create(body);
  }

  @Patch(':id')
  @Permission('governance.minutes.update', 'governance.minutes.take')
  @ApiOperation({ summary: 'Change minutes: what you leave out is kept (409 once validated)' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: UpdateMinutesDto }) body: UpdateMinutesDto) {
    return this.minutes.update(id, body);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Permission('governance.minutes.validate', 'governance.minutes.review')
  @ApiOperation({ summary: 'Validate minutes (the people who attended can then read them), or return them with what to correct' })
  @ApiResult(Result)
  decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: MinutesDecisionDto }) body: MinutesDecisionDto) {
    return this.minutes.decide(id, body);
  }

  @Post(':id/share')
  @HttpCode(200)
  @Permission('governance.minutes.validate')
  @ApiOperation({
    summary: 'Share the validated resolutions with everyone they are for',
    description: 'All members, or the Board and the people invited, as the minutes’ `audience` says. SMS answers 400 until a provider is set up.',
  })
  @ApiResult(ShareResultDto)
  share(@Param('id', { schema: idParam }) id: string, @Body({ schema: ShareMinutesDto }) body: ShareMinutesDto) {
    return this.minutes.share(id, body);
  }

  @Post(':id/email')
  @HttpCode(200)
  @Permission('governance.minutes.take', 'governance.minutes.validate')
  @ApiOperation({
    summary: 'Send validated minutes as a PDF report to 1 to 20 email addresses',
    description: 'One email per address, inside DCS or not; nobody sees the others. 422 names the addresses that are wrong, 409 when the minutes are not validated or email is not set up.',
  })
  @ApiResult(messageSchema)
  email(@Param('id', { schema: idParam }) id: string, @Body({ schema: EmailMinutesDto }) body: EmailMinutesDto) {
    return this.minutes.email(id, body);
  }

  @Post(':id/requests')
  @HttpCode(200)
  @Permission('governance.minutes.view', 'governance.invitation.view')
  @ApiOperation({ summary: 'Ask for the minutes of a meeting you were invited to and missed' })
  @ApiResult(Result)
  ask(@Param('id', { schema: idParam }) id: string, @Body({ schema: AskMinutesDto }) body: AskMinutesDto) {
    return this.minutes.ask(id, body.reason);
  }

  @Put(':id/requests/:name')
  @Permission('governance.minutes.take')
  @ApiOperation({ summary: 'Share the minutes with the person who asked, or refuse with a reason (BOD Secretary)' })
  @ApiResult(Result)
  answer(
    @Param('id', { schema: idParam }) id: string,
    @Param('name', { schema: personParam }) name: string,
    @Body({ schema: AnswerMinutesRequestDto }) body: AnswerMinutesRequestDto,
  ) {
    return this.minutes.answer(id, name, body);
  }

  @Post(':id/action-items/:itemId')
  @HttpCode(200)
  @Permission('governance.minutes.view', 'governance.minutes.update', 'governance.minutes.take')
  @ApiOperation({ summary: 'Mark an action item done, or reopen it', description: 'The person responsible for the task, or whoever keeps the minutes.' })
  @ApiResult(Result)
  actionItem(
    @Param('id', { schema: idParam }) id: string,
    @Param('itemId', { schema: idParam }) itemId: string,
    @Body({ schema: ActionItemDoneDto }) body: ActionItemDoneDto,
  ) {
    return this.minutes.setActionItemDone(id, itemId, body.done);
  }
}
