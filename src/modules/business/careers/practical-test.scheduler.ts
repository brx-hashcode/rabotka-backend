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
 * offer just published (see PracticalTestListener). `regrade`: once at
 * start, the handed-in tests graded again with the current rules.
 */
export type PracticalTestJob =
  | { type: 'sweep' }
  | { type: 'regrade' }
  | { type: 'generate'; offerId: string };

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
        if (job.data.type === 'regrade') {
          const changed = await this.tests.regradeSubmitted();
          this.logger.log(`Practical tests: ${changed} regraded`);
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
      // Scores stored before a change in how answers are read catch up.
      await this.queueService
        .getQueue(PRACTICAL_TEST_QUEUE)
        .add('regrade', { type: 'regrade' }, { removeOnComplete: true });
    } catch (err) {
      this.logger.error('Failed to register the practical tests sweep', err);
    }
  }
}
