import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PRACTICAL_TEST_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { PracticalTestService } from './practical-test.service';

/**
 * Every 5 minutes: a test whose time ran out is graded on its saved answers
 * soon after, so the team hears of it without the candidate coming back.
 */
const EVERY_5_MIN = { pattern: '*/5 * * * *' };

/**
 * `sweep`: the 5-minute pass. `generate`: the AI writes the test of an
 * offer just published (see PracticalTestListener).
 */
export type PracticalTestJob =
  { type: 'sweep' } | { type: 'generate'; offerId: string };

@Injectable()
export class PracticalTestScheduler implements OnModuleInit {
  private readonly logger = new Logger(PracticalTestScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly tests: PracticalTestService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker<PracticalTestJob>(
      PRACTICAL_TEST_QUEUE,
      async (job) => {
        if (job.data.type === 'generate') {
          if (await this.tests.generateForOffer(job.data.offerId)) {
            this.logger.log(
              `Practical test written for offer ${job.data.offerId}`,
            );
          }
          return;
        }
        const graded = await this.tests.sweep();
        if (graded > 0) {
          this.logger.log(
            `Practical tests: ${graded} graded after time ran out`,
          );
        }
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(PRACTICAL_TEST_QUEUE)
        .add('sweep', { type: 'sweep' }, { repeat: EVERY_5_MIN });
    } catch (err) {
      this.logger.error('Failed to register the practical tests sweep', err);
    }
  }
}
