import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { CAREERS_ALERT_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { CareersAlertsService } from './careers-alerts.service';

/** Once a day, in the morning where Rabotka's businesses are. */
const DAILY = { pattern: '0 8 * * *', tz: 'Africa/Brazzaville' };

@Injectable()
export class CareersAlertsScheduler implements OnModuleInit {
  private readonly logger = new Logger(CareersAlertsScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly alerts: CareersAlertsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      CAREERS_ALERT_QUEUE,
      async () => {
        const sent = await this.alerts.sendDigests();
        if (sent > 0) this.logger.log(`Job alerts: ${sent} digests sent`);
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(CAREERS_ALERT_QUEUE)
        .add('digest', { type: 'digest' }, { repeat: DAILY });
    } catch (err) {
      this.logger.error('Failed to register the job alert digests', err);
    }
  }
}
