import {
  ApplicationStatus,
  CvScreeningResumeStatus,
  ExternalApplicationStatus,
  type Prisma,
} from '@prisma/client';
import { RECRUITING } from '../careers/retain-seat';
import { MAX_ANALYSIS_ATTEMPTS } from './analysis-attempts';

/** Never analysed, or (with `failedBefore`) failed before then with tries left. */
function unread(failedBefore?: Date) {
  return [
    { cv_resume_id: null },
    ...(failedBefore
      ? [
          {
            cv_resume: {
              status: CvScreeningResumeStatus.FAILED,
              updated_at: { lte: failedBefore },
            },
            analysis_attempts: { lt: MAX_ANALYSIS_ATTEMPTS },
          },
        ]
      : []),
  ];
}

/**
 * Rabotka applications still undecided whose CV has no analysis. Whatever
 * their age: as long as the offer recruits, the candidate can be hired.
 */
export function waitingApplications(
  failedBefore?: Date,
): Prisma.ApplicationWhereInput {
  return {
    OR: unread(failedBefore),
    deleted_at: null,
    cv_removed_at: null,
    status: { in: [ApplicationStatus.PENDING, ApplicationStatus.VIEWED] },
  };
}

/** The same for the careers page, where only a stored CV can be read. */
export function waitingExternal(
  failedBefore?: Date,
): Prisma.ExternalApplicationWhereInput {
  return {
    OR: unread(failedBefore),
    cv_storage_key: { not: null },
    cv_removed_at: null,
    status: ExternalApplicationStatus.PENDING,
  };
}

/** Offers of a business (or of any) that still take candidates. */
export function recruitingOffer(employerId?: string) {
  return {
    deleted_at: null,
    status: { in: RECRUITING },
    employer: { is_business: true },
    ...(employerId ? { employer_id: employerId } : {}),
  } satisfies Prisma.JobOfferWhereInput;
}
