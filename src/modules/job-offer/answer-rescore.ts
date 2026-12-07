import { OfferQuestionKind, Prisma, type PrismaClient } from '@prisma/client';
import { answerPoints, answersScore } from './offer-questions';

type Db = Pick<
  PrismaClient,
  | 'offerQuestion'
  | 'applicationAnswer'
  | 'application'
  | 'externalApplication'
  | '$transaction'
>;

type Question = {
  id: string;
  kind: OfferQuestionKind;
  label: string;
  options: string[];
  scoring: Prisma.JsonValue;
};

const keyOf = (label: string, kind: OfferQuestionKind) =>
  `${kind}\u0000${label}`;

/** Writes at a time: an offer can have a few hundred applications. */
const CHUNK = 100;

/**
 * After a business saved its questions, the points of the answers already
 * given, against the questions as they now read. An answer still matches its
 * question when the label and the kind are the same (saving replaces every
 * question, so ids never survive); one that matches nothing scores nothing.
 *
 * Only points move: what was answered, and whether an « éliminatoire »
 * answer set the application aside, stay as they were decided.
 */
export async function rescoreAnswers(
  prisma: Db,
  offerId: string,
): Promise<void> {
  const questions: Question[] = await prisma.offerQuestion.findMany({
    where: { job_offer_id: offerId },
    select: { id: true, kind: true, label: true, options: true, scoring: true },
  });
  const byKey = new Map(questions.map((q) => [keyOf(q.label, q.kind), q]));
  const score = (label: string, kind: OfferQuestionKind, value: string) => {
    const q = byKey.get(keyOf(label, kind));
    return { q, scored: q ? answerPoints(q, value) : null };
  };

  // Rabotka applications: each answer row, then each application's score.
  const answers = await prisma.applicationAnswer.findMany({
    where: { application: { job_offer_id: offerId } },
    select: {
      id: true,
      application_id: true,
      label: true,
      kind: true,
      value: true,
    },
  });
  const perApp = new Map<
    string,
    { question_id: string | null; points: number | null }[]
  >();
  const answerWrites: Prisma.PrismaPromise<unknown>[] = [];
  for (const a of answers) {
    const { q, scored } = score(a.label, a.kind, a.value);
    answerWrites.push(
      prisma.applicationAnswer.update({
        where: { id: a.id },
        data: {
          // Linked again to the question it still answers.
          question_id: q?.id ?? null,
          points: scored?.points ?? null,
          max_points: scored?.max ?? null,
        },
      }),
    );
    perApp.set(a.application_id, [
      ...(perApp.get(a.application_id) ?? []),
      { question_id: q?.id ?? null, points: scored?.points ?? null },
    ]);
  }
  const appWrites = [...perApp].map(([id, rows]) =>
    prisma.application.update({
      where: { id },
      data: { answers_score: answersScore(questions, rows) },
    }),
  );

  // Careers-page applications keep their answers as JSON.
  const outside = await prisma.externalApplication.findMany({
    where: { job_offer_id: offerId },
    select: { id: true, answers: true },
  });
  const outsideWrites = outside
    .filter((a) => Array.isArray(a.answers) && a.answers.length > 0)
    .map((a) => {
      const rows = (a.answers as Record<string, unknown>[]).map((x) => {
        const { points: _p, max: _m, ...rest } = x;
        void _p;
        void _m;
        const { q, scored } = score(
          String(x['label'] ?? ''),
          x['kind'] as OfferQuestionKind,
          String(x['value'] ?? ''),
        );
        return {
          json: scored
            ? { ...rest, points: scored.points, max: scored.max }
            : rest,
          row: { question_id: q?.id ?? null, points: scored?.points ?? null },
        };
      });
      return prisma.externalApplication.update({
        where: { id: a.id },
        data: {
          answers: rows.map((r) => r.json) as Prisma.InputJsonValue,
          answers_score: answersScore(
            questions,
            rows.map((r) => r.row),
          ),
        },
      });
    });

  const writes = [...answerWrites, ...appWrites, ...outsideWrites];
  for (let i = 0; i < writes.length; i += CHUNK) {
    await prisma.$transaction(writes.slice(i, i + CHUNK));
  }
}
