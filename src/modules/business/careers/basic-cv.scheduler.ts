import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BASIC_CV_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { BasicCvService } from './basic-cv.service';

const EVERY_MINUTE = { pattern: '* * * * *' };
/** A sweep reads up to fifty files: the lock must outlast it. */
const LOCK_MS = 5 * 60_000;

@Injectable()
export class BasicCvScheduler implements OnModuleInit {
  private readonly logger = new Logger(BasicCvScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly basicCvs: BasicCvService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      BASIC_CV_QUEUE,
      async () => {
        const done = await this.basicCvs.sweep();
        if (done > 0) this.logger.log(`CVs scored without AI: ${done}`);
      },
      { concurrency: 1, lockDuration: LOCK_MS, stalledInterval: LOCK_MS / 2 },
    );
    try {
      await this.queueService
        .getQueue(BASIC_CV_QUEUE)
        .add('sweep', {}, { repeat: EVERY_MINUTE });
    } catch (err) {
      this.logger.error('Failed to register the CV scoring sweep', err);
    }
  }
}
