import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BUSINESS_AUTOMATION_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { AutomationsService } from './automations.service';

/** « Refus automatique »: every hour. */
const HOURLY = { pattern: '41 * * * *' };
/** « Rappel hebdomadaire »: Mondays, 8:00 in Brazzaville and Kinshasa. */
const MONDAY_MORNING = { pattern: '0 7 * * 1' };

@Injectable()
export class AutomationsScheduler implements OnModuleInit {
  private readonly logger = new Logger(AutomationsScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly automations: AutomationsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker<{ type: string }>(
      BUSINESS_AUTOMATION_QUEUE,
      async (job) => {
        if (job.data.type === 'waiting-reminder') {
          const told = await this.automations.remindWaiting();
          if (told > 0) this.logger.log(`Weekly reminder: ${told} businesses`);
          return;
        }
        await this.automations.refuseKnockedOut();
      },
      { concurrency: 1 },
    );
    try {
      const queue = this.queueService.getQueue(BUSINESS_AUTOMATION_QUEUE);
      await queue.add(
        'auto-refuse',
        { type: 'auto-refuse' },
        { repeat: HOURLY },
      );
      await queue.add(
        'waiting-reminder',
        { type: 'waiting-reminder' },
        { repeat: MONDAY_MORNING },
      );
    } catch (err) {
      this.logger.error('Failed to register the business automations', err);
    }
  }
}
