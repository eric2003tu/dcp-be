import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ElectionsService } from './elections.service.js';

/**
 * Opens published elections on their voting day and closes polls at the end
 * of their voting hours. It runs every minute and once at start-up (a
 * sleeping instance misses ticks); votes and listings also do it first, so a
 * late vote is refused even between ticks.
 */
@Injectable()
export class ElectionsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ElectionsScheduler.name);
  private running = false;

  constructor(private readonly elections: ElectionsService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'advance-due-elections' })
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const { opened, closed } = await this.elections.advanceDue();
      if (opened) this.logger.log(`Opened ${opened} poll${opened === 1 ? '' : 's'} on voting day.`);
      if (closed) this.logger.log(`Closed ${closed} poll${closed === 1 ? '' : 's'} at the end of the voting window.`);
    } catch (error) {
      this.logger.warn(`Could not open or close due polls: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
