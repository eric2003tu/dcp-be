import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { RuleException } from '../common/rule.exception.js';
import { CodesService } from './codes.service.js';
import type { StepUpDto, StepUpVerifyDto } from './dto/security.dto.js';

/** Approval codes: the signed-in person asks for a code, then trades it for a one-decision token. */
@Injectable()
export class StepUpService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly codes: CodesService,
  ) {}

  async send(input: StepUpDto) {
    if (input.channel === 'sms') {
      throw new RuleException('DCS cannot send SMS yet (it has no SMS gateway). Choose email.', {
        channel: 'Choose email: SMS is not available.',
      });
    }
    const actor = await this.actors.current();
    const account = await this.db.account.findUniqueOrThrow({
      where: { id: actor.id },
      select: { id: true, name: true, email: true, cooperativeId: true },
    });
    const sent = await this.codes.send({ ...account, roleShortName: actor.roleShortName }, 'step-up', input.action);
    return { challengeId: sent.challenge, sentTo: sent.sentTo, expiresAt: sent.expiresAt };
  }

  async verify(input: StepUpVerifyDto) {
    const user = this.actors.user();
    await this.codes.verify(input.challengeId, input.code, 'step-up', user.id);
    return this.codes.issueToken(input.challengeId);
  }
}
