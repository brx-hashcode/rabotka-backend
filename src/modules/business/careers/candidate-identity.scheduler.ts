import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { CANDIDATE_IDENTITY_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { CandidateIdentityService } from './candidate-identity.service';

/** Every hour: « Vérifier l'identité » requests nobody answered in time. */
const HOURLY = { pattern: '17 * * * *' };

@Injectable()
export class CandidateIdentityScheduler implements OnModuleInit {
  private readonly logger = new Logger(CandidateIdentityScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly identity: CandidateIdentityService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      CANDIDATE_IDENTITY_QUEUE,
      async () => {
        const closed = await this.identity.closeExpired();
        if (closed > 0) {
          this.logger.log(`Identity requests: ${closed} closed unanswered`);
        }
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(CANDIDATE_IDENTITY_QUEUE)
        .add('sweep', { type: 'sweep' }, { repeat: HOURLY });
    } catch (err) {
      this.logger.error('Failed to register the identity request sweep', err);
    }
  }
}
