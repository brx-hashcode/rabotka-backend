import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { WORKER_SEARCH_QUEUE } from '../../common/services/queue/queue.module';
import { QueueService } from '../../common/services/queue/queue.service';
import { WorkerSearchIndexService } from './worker-search-index.service';

/** `index`: workers whose row changed, and a few rechecked. */
const EVERY_MINUTE = { pattern: '* * * * *' };
/** `reconcile`: documents of profiles that are gone. */
const HOURLY = { pattern: '41 * * * *' };

type WorkerSearchJob = { type: 'index' | 'reconcile' };

/** One job at a time: the embedder is shared with VoVa and the API. */
@Injectable()
export class WorkerSearchScheduler implements OnModuleInit {
  private readonly logger = new Logger(WorkerSearchScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly index: WorkerSearchIndexService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.index.configured()) {
      this.logger.log(
        'Worker search: Typesense not configured, Postgres search only',
      );
      return;
    }
    this.queueService.createWorker<WorkerSearchJob>(
      WORKER_SEARCH_QUEUE,
      async (job) => {
        if (job.data.type === 'reconcile') {
          const removed = await this.index.reconcile();
          if (removed > 0)
            this.logger.log(`Worker search: ${removed} documents removed`);
          return;
        }
        const seen = await this.index.indexPending();
        if (seen > 0)
          this.logger.debug(`Worker search: ${seen} workers looked at`);
      },
      { concurrency: 1 },
    );
    try {
      const queue = this.queueService.getQueue(WORKER_SEARCH_QUEUE);
      await queue.add('index', { type: 'index' }, { repeat: EVERY_MINUTE });
      await queue.add('reconcile', { type: 'reconcile' }, { repeat: HOURLY });
    } catch (err) {
      this.logger.error('Failed to register the worker search sweeps', err);
    }
  }
}
