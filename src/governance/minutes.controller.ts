import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { MinutesService } from './minutes.service.js';
import { ActionItemDoneDto, MinutesDecisionDto, MinutesDto, SaveMinutesDto } from './dto/minutes.dto.js';

const Result = z.object({ message: z.string(), minutes: MinutesDto });

@ApiTags('Governance · Minutes')
@ApiErrors()
@Controller('governance/minutes')
export class MinutesController {
  constructor(private readonly minutes: MinutesService) {}

  @Get()
  @Permission('governance.minutes.view', 'governance.minutes.take', 'governance.minutes.review', 'governance.minutes.validate')
  @ApiOperation({
    summary: 'Minutes and resolutions',
    description: 'Members and oversight see validated minutes only; board-only minutes are hidden from members and staff.',
  })
  @ApiResult(MinutesDto, { isArray: true })
  list() {
    return this.minutes.list();
  }

  @Post()
  @Permission('governance.minutes.take')
  @ApiOperation({ summary: 'Record the minutes of a meeting (draft, or submit for validation)' })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveMinutesDto }) body: SaveMinutesDto) {
    return this.minutes.create(body);
  }

  @Patch(':id')
  @Permission('governance.minutes.update', 'governance.minutes.take')
  @ApiOperation({ summary: 'Update minutes (validated minutes are final)' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveMinutesDto }) body: SaveMinutesDto) {
    return this.minutes.update(id, body);
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Permission('governance.minutes.validate', 'governance.minutes.review')
  @ApiOperation({ summary: 'Validate and publish minutes, or return them with what to correct' })
  @ApiResult(Result)
  decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: MinutesDecisionDto }) body: MinutesDecisionDto) {
    return this.minutes.decide(id, body);
  }

  @Post(':id/action-items/:itemId')
  @HttpCode(200)
  @Permission('governance.minutes.update', 'governance.minutes.take')
  @ApiOperation({ summary: 'Mark an action item done, or reopen it' })
  @ApiResult(Result)
  actionItem(
    @Param('id', { schema: idParam }) id: string,
    @Param('itemId', { schema: idParam }) itemId: string,
    @Body({ schema: ActionItemDoneDto }) body: ActionItemDoneDto,
  ) {
    return this.minutes.setActionItemDone(id, itemId, body.done);
  }
}
