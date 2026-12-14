import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ElectionsService } from './elections.service.js';

/**
 * Closes polls at the end of their voting window. It runs every minute and
 * once at start-up (a sleeping instance misses ticks); votes and listings
 * also close a due poll first, so a late vote is refused even between ticks.
 */
@Injectable()
export class ElectionsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ElectionsScheduler.name);
  private running = false;

  constructor(private readonly elections: ElectionsService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'close-due-elections' })
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const closed = await this.elections.closeDue();
      if (closed) this.logger.log(`Closed ${closed} poll${closed === 1 ? '' : 's'} at the end of the voting window.`);
    } catch (error) {
      this.logger.warn(`Could not close due polls: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
