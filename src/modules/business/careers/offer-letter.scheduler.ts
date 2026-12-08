import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { OFFER_LETTER_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { OfferLetterService } from './offer-letter.service';

/** Every hour: propositions nobody answered in time. */
const HOURLY = { pattern: '23 * * * *' };

@Injectable()
export class OfferLetterScheduler implements OnModuleInit {
  private readonly logger = new Logger(OfferLetterScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly letters: OfferLetterService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      OFFER_LETTER_QUEUE,
      async () => {
        const expired = await this.letters.closeExpired();
        if (expired > 0) {
          this.logger.log(`Offer letters: ${expired} expired unanswered`);
        }
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(OFFER_LETTER_QUEUE)
        .add('sweep', { type: 'sweep' }, { repeat: HOURLY });
    } catch (err) {
      this.logger.error('Failed to register the offer letter sweep', err);
    }
  }
}
