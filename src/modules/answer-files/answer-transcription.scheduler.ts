import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ANSWER_TRANSCRIBE_QUEUE } from '../../common/services/queue/queue.module';
import { QueueService } from '../../common/services/queue/queue.service';
import { AnswerTranscriptionService } from './answer-transcription.service';

/** Every minute: a voice answer reads as text within a couple of minutes of applying. */
const EVERY_MINUTE = { pattern: '* * * * *' };

@Injectable()
export class AnswerTranscriptionScheduler implements OnModuleInit {
  private readonly logger = new Logger(AnswerTranscriptionScheduler.name);

  constructor(
    private readonly queueService: QueueService,
    private readonly transcription: AnswerTranscriptionService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queueService.createWorker(
      ANSWER_TRANSCRIBE_QUEUE,
      async () => {
        const done = await this.transcription.sweep();
        if (done > 0) this.logger.log(`Voice answers transcribed: ${done}`);
      },
      { concurrency: 1 },
    );
    try {
      await this.queueService
        .getQueue(ANSWER_TRANSCRIBE_QUEUE)
        .add('sweep', {}, { repeat: EVERY_MINUTE });
    } catch (err) {
      this.logger.error('Failed to register the voice answers sweep', err);
    }
  }
}
