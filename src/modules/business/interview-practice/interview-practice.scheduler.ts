import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { INTERVIEW_PRACTICE_QUEUE } from '../../../common/services/queue/queue.module';
import { QueueService } from '../../../common/services/queue/queue.service';
import { InterviewPracticeService } from './interview-practice.service';

/** Every five minutes: debriefs that failed, and sessions past their keep. */
const EVERY_FIVE_MINUTES = { pattern: '*/5 * * * *' };

type PracticeJob = { practiceId?: string };

@Injectable()
export class InterviewPracticeScheduler implements OnModuleInit {
  private readonly logger = new Logger(InterviewPracticeScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly practice: InterviewPracticeService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker<PracticeJob>(
      INTERVIEW_PRACTICE_QUEUE,
      async (job) => {
        // A finished session: its debrief, right away.
        if (job.data?.practiceId) {
          await this.practice.writeDebrief(job.data.practiceId);
          return;
        }
        const { debriefs, deleted } = await this.practice.sweep();
        if (debriefs || deleted) {
          this.logger.log(
            `Practice sweep: ${debriefs} debrief(s) written, ${deleted} old session(s) deleted`,
          );
        }
      },
      { concurrency: 2 },
    );
    try {
      await this.queueService
        .getQueue(INTERVIEW_PRACTICE_QUEUE)
        .add('sweep', {}, { repeat: EVERY_FIVE_MINUTES });
    } catch (err) {
      this.logger.error('Failed to register the practice sweep', err);
    }
  }
}
