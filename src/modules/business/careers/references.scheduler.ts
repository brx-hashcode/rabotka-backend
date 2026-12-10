import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { REFERENCE_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { ReferencesService } from './references.service';

/** Every hour: referees' reminder, and the requests that lapsed. */
const HOURLY = { pattern: '29 * * * *' };

@Injectable()
export class ReferencesScheduler implements OnModuleInit {
  private readonly logger = new Logger(ReferencesScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly references: ReferencesService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      REFERENCE_QUEUE,
      async () => {
        const reminded = await this.references.sweep();
        if (reminded > 0) {
          this.logger.log(`References: ${reminded} referee(s) reminded`);
        }
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(REFERENCE_QUEUE)
        .add('sweep', { type: 'sweep' }, { repeat: HOURLY });
    } catch (err) {
      this.logger.error('Failed to register the references sweep', err);
    }
  }
}
