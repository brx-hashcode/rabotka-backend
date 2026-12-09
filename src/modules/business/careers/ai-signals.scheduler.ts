import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AI_SIGNALS_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { AiSignalsService } from './ai-signals.service';

const EVERY_2_MIN = { pattern: '*/2 * * * *' };
/** A sweep is up to ten checks, two model calls each: the lock must outlast it. */
const LOCK_MS = 16 * 60_000;

@Injectable()
export class AiSignalsScheduler implements OnModuleInit {
  private readonly logger = new Logger(AiSignalsScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly signals: AiSignalsService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      AI_SIGNALS_QUEUE,
      async () => {
        const done = await this.signals.sweep();
        if (done > 0) this.logger.log(`AI signals: ${done} applications read`);
      },
      { concurrency: 1, lockDuration: LOCK_MS, stalledInterval: LOCK_MS / 2 },
    );
    try {
      await this.queueService
        .getQueue(AI_SIGNALS_QUEUE)
        .add('sweep', {}, { repeat: EVERY_2_MIN });
    } catch (err) {
      this.logger.error('Failed to register the AI signals sweep', err);
    }
  }
}
