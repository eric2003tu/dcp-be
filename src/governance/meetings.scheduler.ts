import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MeetingInvitationsService } from './meeting-invitations.service.js';

/** Reminds the invitees who have not answered, a day before the answers close. */
@Injectable()
export class MeetingsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(MeetingsScheduler.name);

  constructor(private readonly invitations: MeetingInvitationsService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'remind-meeting-invitees' })
  async tick() {
    try {
      const reminded = await this.invitations.remindDue();
      if (reminded) this.logger.log(`Reminded the invitees of ${reminded} meeting${reminded === 1 ? '' : 's'} to answer.`);
    } catch (error) {
      this.logger.warn(`Could not send meeting reminders: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
