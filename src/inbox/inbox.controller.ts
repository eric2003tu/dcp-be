import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ActorService } from '../access/actor.service.js';
import { SignedIn } from '../access/permission.decorator.js';
import { messageSchema } from '../common/schemas.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { ApprovalItemDto, ApprovalsQueryDto, NotificationDto, notificationId, NotificationsQueryDto, SeenDto, UpdatesDto, UpdatesQueryDto } from './dto/inbox.dto.js';
import { InboxNotificationsService } from './notifications.service.js';
import { WaitingService } from './waiting.service.js';

@ApiTags('Inbox')
@ApiErrors()
@Controller()
export class InboxController {
  constructor(
    private readonly waiting: WaitingService,
    private readonly notifications: InboxNotificationsService,
    private readonly actors: ActorService,
  ) {}

  @Get('approvals')
  @SignedIn()
  @ApiOperation({
    summary: 'Everything that waits for your decision, in one list',
    description:
      'Only records your privileges let you decide on, never your own; what waited longest comes first. Decide with the request in `decision`: `{decision}` in its path stands for the chosen decision, otherwise it goes in the `field` of the body. Refusing or returning needs a reason. `asDeputy` is true when you only stand in for the responsible leader. At most 100 records of a kind; new members come as one line.',
  })
  @ApiResult(ApprovalItemDto, { isArray: true })
  async approvals(@Query({ schema: ApprovalsQueryDto }) { module }: ApprovalsQueryDto) {
    return this.waiting.approvals(await this.actors.current(), module);
  }

  @Get('notifications')
  @SignedIn()
  @ApiOperation({
    summary: 'The bell: what waits for you, then your news',
    description: 'Up to three records of a kind are listed one by one, more become one line with their `count`. What you read is the same on every device; a line is unread again when its record comes back to you.',
  })
  @ApiResult(NotificationDto, { isArray: true })
  list(@Query({ schema: NotificationsQueryDto }) { unread }: NotificationsQueryDto) {
    return this.notifications.list(unread === 'true');
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @SignedIn()
  @ApiOperation({ summary: 'Mark every notification as read' })
  @ApiResult(messageSchema)
  readAll() {
    return this.notifications.markAllRead();
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  @SignedIn()
  @ApiOperation({ summary: 'Mark one notification as read' })
  @ApiResult(messageSchema)
  read(@Param('id', { schema: notificationId }) id: string) {
    return this.notifications.markRead([id]);
  }

  @Get('me/updates')
  @SignedIn()
  @ApiOperation({ summary: 'What waits for you, and the news since your last visit', description: '`since` replaces the last visit. The visit itself is recorded by `POST /me/updates/seen`.' })
  @ApiResult(UpdatesDto)
  updates(@Query({ schema: UpdatesQueryDto }) { since }: UpdatesQueryDto) {
    return this.notifications.updates(since);
  }

  @Post('me/updates/seen')
  @HttpCode(200)
  @SignedIn()
  @ApiOperation({ summary: 'Mark updates as seen, on every device' })
  @ApiResult(messageSchema)
  seen(@Body({ schema: SeenDto }) { ids }: SeenDto) {
    return this.notifications.markRead(ids);
  }
}
