import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { AnnouncementsService } from './announcements.service.js';
import { AnnouncementDto, AnnouncementStatusDto, SaveAnnouncementDto } from './dto/announcement.dto.js';

const Result = z.object({ message: z.string(), announcement: AnnouncementDto });

@ApiTags('Governance · Announcements')
@ApiErrors()
@Controller('governance/announcements')
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @Permission(
    'governance.announcement.view',
    'governance.announcement.create',
    'governance.announcement.update',
    'governance.announcement.close',
  )
  @ApiOperation({
    summary: 'Announcements you may see',
    description: 'Editors see drafts and scheduled ones; others see live announcements addressed to their group.',
  })
  @ApiResult(AnnouncementDto, { isArray: true })
  list() {
    return this.announcements.list();
  }

  @Post()
  @Permission('governance.announcement.create')
  @ApiOperation({ summary: 'Create an announcement (draft, publish now or schedule)' })
  @ApiResult(Result, { status: 201 })
  create(@Body({ schema: SaveAnnouncementDto }) body: SaveAnnouncementDto) {
    return this.announcements.create(body);
  }

  @Patch(':id')
  @Permission('governance.announcement.update')
  @ApiOperation({ summary: 'Update an announcement (not an archived one)' })
  @ApiResult(Result)
  update(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveAnnouncementDto }) body: SaveAnnouncementDto) {
    return this.announcements.update(id, body);
  }

  @Post(':id/status')
  @HttpCode(200)
  @Permission('governance.announcement.update', 'governance.announcement.close')
  @ApiOperation({ summary: 'Publish an announcement, or close and hide it (archive)' })
  @ApiResult(Result)
  setStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: AnnouncementStatusDto }) body: AnnouncementStatusDto) {
    return this.announcements.setStatus(id, body);
  }
}
