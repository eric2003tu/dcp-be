import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ElectionPlansService } from './election-plans.service.js';

/**
 * Opens and closes the applications and the voting of election plans on their
 * dates. It runs every minute and once at start-up (a sleeping instance
 * misses ticks); reads and steps settle the plan first, so a late vote is
 * refused even between ticks.
 */
@Injectable()
export class ElectionPlansScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ElectionPlansScheduler.name);
  private running = false;

  constructor(private readonly plans: ElectionPlansService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'advance-election-plans' })
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const moved = await this.plans.settle();
      if (moved) this.logger.log(`Moved election plans on by their calendar (${moved} step${moved === 1 ? '' : 's'}).`);
    } catch (error) {
      this.logger.warn(`Could not move election plans on: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
