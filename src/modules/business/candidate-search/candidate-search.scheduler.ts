import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { CANDIDATE_SEARCH_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { CandidateIndexService } from './candidate-index.service';

/** `index`: CVs analysed since, and the back catalogue, a batch at a time. */
const EVERY_2_MIN = { pattern: '*/2 * * * *' };
/** `prune`: points of CVs forgotten or deleted. */
const HOURLY = { pattern: '17 * * * *' };

type CandidateSearchJob = { type: 'index' | 'prune' };

/** One job at a time: the embedder is shared with VoVa and the API. */
@Injectable()
export class CandidateSearchScheduler implements OnModuleInit {
  private readonly logger = new Logger(CandidateSearchScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly index: CandidateIndexService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker<CandidateSearchJob>(
      CANDIDATE_SEARCH_QUEUE,
      async (job) => {
        if (job.data.type === 'prune') {
          const removed = await this.index.prune();
          if (removed > 0) {
            this.logger.log(`Candidate search: ${removed} points removed`);
          }
          return;
        }
        const done = await this.index.indexPending();
        if (done > 0) this.logger.log(`Candidate search: ${done} CVs indexed`);
      },
      { concurrency: 1 },
    );
    try {
      const queue = this.queueService.getQueue(CANDIDATE_SEARCH_QUEUE);
      await queue.add('index', { type: 'index' }, { repeat: EVERY_2_MIN });
      await queue.add('prune', { type: 'prune' }, { repeat: HOURLY });
    } catch (err) {
      this.logger.error('Failed to register the candidate search sweeps', err);
    }
  }
}
