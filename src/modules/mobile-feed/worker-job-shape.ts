import { EmploymentType } from '@prisma/client';
import {
  type ownerQuestion,
  readerQuestion,
} from '../job-offer/offer-questions';

/**
 * The snake_case columns that the worker-facing job shape renames.
 *
 * `city` is deliberately absent: it is spelled the same either way, so it
 * passes straight through with the rest of the object.
 */
type RenamedColumns = {
  is_remote: boolean;
  employment_type: EmploymentType;
  country_name: string | null;
};

type OwnerQuestion = ReturnType<typeof ownerQuestion>;

/**
 * The one place a job offer becomes the shape the worker app expects.
 *
 * These responses are mostly a snake_case passthrough of the Prisma row, but
 * three fields are exposed in camelCase, so a client reading them has to know
 * which convention applies to which key. Three endpoints built that object
 * independently and two got it wrong: `/profile/job-search` left all three out
 * of its explicit field list, and `/profile/saved-jobs` spread the service
 * result straight through in snake_case. Both made every result read as an
 * on-site MISSION regardless of what it was, because the client's `??` defaults
 * turned the resulting `undefined` into exactly that.
 *
 * Renaming in one function means the three endpoints cannot disagree again.
 *
 * It is also where the offer's questions lose what only their owner may
 * read (findById gives the owner's shape): which answers pass, and their
 * points.
 */
export function toWorkerJobShape<
  T extends RenamedColumns & { questions?: OwnerQuestion[] },
>(
  offer: T,
): Omit<T, keyof RenamedColumns | 'questions'> & {
  isRemote: boolean;
  employmentType: EmploymentType;
  countryName: string | null;
  questions?: ReturnType<typeof readerQuestion>[];
} {
  const { is_remote, employment_type, country_name, questions, ...rest } =
    offer;
  return {
    ...rest,
    ...(questions ? { questions: questions.map(readerQuestion) } : {}),
    isRemote: is_remote,
    employmentType: employment_type,
    countryName: country_name,
  };
}
