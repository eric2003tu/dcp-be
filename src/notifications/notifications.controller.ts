import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ActorService } from '../access/actor.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { Notifier } from './notifier.service.js';

const TestEmailDto = z
  .object({
    /** Where to send the test; your own account's address when left out. */
    to: z.email().optional(),
  })
  .meta({ id: 'TestEmail', example: { to: 'you@example.org' } });
type TestEmailDto = z.infer<typeof TestEmailDto>;

const TestEmailResultDto = z
  .object({ sent: z.boolean(), to: z.string(), messageId: z.string().optional(), reason: z.string().optional() })
  .meta({ id: 'TestEmailResult', example: { sent: true, to: 'you@example.org', messageId: '<5f2c…@dcs>' } });

@ApiTags('Administration · Email')
@ApiErrors()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notifier: Notifier,
    private readonly actors: ActorService,
    private readonly db: PrismaService,
  ) {}

  @Post('test-email')
  @HttpCode(200)
  @Permission('users.account.create')
  @ApiOperation({
    summary: 'Send a test email and wait for the mail server’s answer',
    description: 'System Administrator only. Use it to check MAIL_HOST, MAIL_USER and MAIL_PASS.',
  })
  @ApiResult(TestEmailResultDto)
  async test(@Body({ schema: TestEmailDto }) body: TestEmailDto) {
    const actor = await this.actors.authorize('users.account.create');
    const account = await this.db.account.findUniqueOrThrow({ where: { id: actor.id }, select: { name: true, email: true } });
    return this.notifier.test({ name: account.name, email: body.to ?? account.email });
  }
}
