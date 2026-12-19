import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RecordsService } from './records.service.js';

/**
 * Closes the production plans whose last month is over, every night in
 * Kigali and once at start-up (a sleeping instance misses nights). Reads and
 * harvests already treat such a plan as closed.
 */
@Injectable()
export class PlansScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(PlansScheduler.name);
  private running = false;

  constructor(private readonly records: RecordsService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron('5 0 * * *', { name: 'close-due-plans', timeZone: 'Africa/Kigali' })
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const closed = await this.records.closeDuePlans();
      if (closed) this.logger.log(`Closed ${closed} production plan${closed === 1 ? '' : 's'} after the last month.`);
    } catch (error) {
      this.logger.warn(`Could not close due plans: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
