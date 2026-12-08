import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AdminNotificationEvent } from '../../../common/events/admin-notification.events';
import { PRACTICAL_TEST_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import type { PracticalTestJob } from './practical-test.scheduler';

/**
 * An offer just published: its test is written by the AI in the background
 * (the call takes seconds, never inside the request). The job itself skips
 * missions, individual employers and an offer that already has a test.
 */
@Injectable()
export class PracticalTestListener {
  private readonly logger = new Logger(PracticalTestListener.name);

  constructor(private readonly queueService: QueueService) {}

  @OnEvent(AdminNotificationEvent.JOB_OFFER_CREATED, { async: true })
  async onOfferCreated(payload: { entityId?: string }): Promise<void> {
    const offerId = payload?.entityId;
    if (!offerId) return;
    try {
      await this.queueService
        .getQueue(PRACTICAL_TEST_QUEUE)
        .add(
          'generate',
          { type: 'generate', offerId } satisfies PracticalTestJob,
          {
            jobId: `test-generate:${offerId}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 60_000 },
            removeOnComplete: true,
            removeOnFail: 50,
          },
        );
    } catch (err) {
      this.logger.warn(
        `Could not queue the test of offer ${offerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
