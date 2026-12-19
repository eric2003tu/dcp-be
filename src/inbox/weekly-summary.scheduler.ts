import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { WeeklySummaryService } from './weekly-summary.service.js';

/**
 * Monday at 07:00 in Kigali, then every hour of that day and at start-up: an
 * instance that slept at 07:00 still sends the summary, once.
 */
@Injectable()
export class WeeklySummaryScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(WeeklySummaryScheduler.name);
  private running = false;

  constructor(private readonly summary: WeeklySummaryService) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  @Cron('0 7-23 * * 1', { name: 'weekly-summary', timeZone: 'Africa/Kigali' })
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const sent = await this.summary.sendDue();
      if (sent) this.logger.log(`Sent the weekly summary to ${sent} Board Chair${sent === 1 ? '' : 's'}.`);
    } catch (error) {
      this.logger.warn(`Could not send the weekly summaries: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
