import { Injectable, Logger } from '@nestjs/common';
import {
  CvScreeningResumeStatus,
  ExternalApplicationStatus,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/services/prisma/prisma.service';
import { StorageService } from '../../../common/services/storage/storage.service';
import { basicCv } from '../applicant-score/basic-cv-score';
import { RECRUITING } from './retain-seat';
import { storedCvText } from './stored-cv-text';

const PER_SWEEP = 50;
/** A file that cannot be fetched is given up on after these: ten hours. */
const MAX_TRIES = 20;
const RETRY_MS = 30 * 60_000;

/** The CVs still to score: waiting candidates of offers that recruit. */
const DUE = {
  cv_basic_at: null,
  cv_storage_key: { not: null },
  cv_removed_at: null,
  status: ExternalApplicationStatus.PENDING,
  // The AI analysis says more: nothing to add once it is in.
  OR: [
    { cv_resume_id: null },
    { cv_resume: { status: { not: CvScreeningResumeStatus.SCORED } } },
  ],
  job_offer: { deleted_at: null, status: { in: RECRUITING } },
} satisfies Prisma.ExternalApplicationWhereInput;

/** Whether a listed candidate's score without AI is still to come. */
export function basicCvPending(a: {
  cv_basic_at: Date | null;
  cv_basic_tries: number;
  cv_storage_key: string | null;
  cv_removed_at: Date | null;
  status: ExternalApplicationStatus;
  cv_resume: { status: CvScreeningResumeStatus } | null;
  job_offer: { status: string };
}): boolean {
  return (
    !a.cv_basic_at &&
    // Failed twice: it may take hours, nobody waits for it on screen.
    a.cv_basic_tries < 2 &&
    !!a.cv_storage_key &&
    !a.cv_removed_at &&
    a.status === ExternalApplicationStatus.PENDING &&
    a.cv_resume?.status !== CvScreeningResumeStatus.SCORED &&
    (RECRUITING as string[]).includes(a.job_offer.status)
  );
}

/**
 * Scores careers-page and imported CVs on their offer without a model, soon
 * after they arrive (basic-cv-score.ts). At no cost: no « CV inclus » used, on
 * any plan, so candidates are sorted even when the business has none left.
 */
@Injectable()
export class BasicCvService {
  private readonly logger = new Logger(BasicCvService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Scores the CVs waiting; returns how many were. */
  async sweep(now = new Date()): Promise<number> {
    const due = await this.prisma.externalApplication.findMany({
      where: {
        ...DUE,
        AND: [
          {
            OR: [
              { cv_basic_tries: 0 },
              {
                cv_basic_tries: { lt: MAX_TRIES },
                updated_at: { lte: new Date(now.getTime() - RETRY_MS) },
              },
            ],
          },
        ],
      },
      // Those never tried first: files that fail hold up nobody.
      orderBy: [{ cv_basic_tries: 'asc' }, { created_at: 'desc' }],
      take: PER_SWEEP,
      select: {
        id: true,
        cv_storage_key: true,
        cv_storage_bucket: true,
        cv_mime_type: true,
        job_offer: {
          select: {
            title: true,
            description: true,
            note: true,
            city: true,
            is_remote: true,
            category: { select: { name: true } },
          },
        },
      },
    });
    let done = 0;
    for (const a of due) {
      await this.prisma.externalApplication.updateMany({
        where: { id: a.id },
        data: { cv_basic_tries: { increment: 1 } },
      });
      try {
        const o = a.job_offer;
        const result = basicCv(
          {
            title: o.title,
            description: o.description,
            note: o.note,
            categoryName: o.category?.name ?? null,
            city: o.city,
            isRemote: o.is_remote,
          },
          await storedCvText(this.storage, a),
          now,
        );
        // Deleted while it was being read: nothing of it is kept.
        const { count } = await this.prisma.externalApplication.updateMany({
          where: { id: a.id, cv_removed_at: null },
          data: {
            cv_basic: result,
            cv_basic_at: now,
          },
        });
        done += count;
      } catch (err) {
        this.logger.warn(
          `CV of ${a.id} not scored: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return done;
  }
}
