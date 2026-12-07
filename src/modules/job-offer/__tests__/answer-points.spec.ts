import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  answerPoints,
  answersScore,
  checkAnswers,
  normalizeQuestions,
  ownerQuestion,
  candidateQuestion,
} from '../offer-questions';
import { rescoreAnswers } from '../answer-rescore';

const choice = {
  id: 'q1',
  kind: 'CHOICE' as const,
  label: 'Niveau en Excel',
  options: ['Débutant', 'Moyen', 'Expert'],
  required: true,
  knockout: false,
  accepted: [],
  position: 0,
  scoring: { points: [0, 5, 10] },
};
const permis = {
  id: 'q2',
  kind: 'YES_NO' as const,
  label: 'Avez-vous le permis B ?',
  options: [],
  required: true,
  knockout: false,
  accepted: [],
  position: 1,
  scoring: { yes: 5, no: 0 },
};
const years = {
  id: 'q3',
  kind: 'NUMBER' as const,
  label: "Années d'expérience",
  options: [],
  required: false,
  knockout: false,
  accepted: [],
  position: 2,
  scoring: {
    steps: [
      { min: 2, points: 5 },
      { min: 5, points: 10 },
    ],
  },
};
const start = {
  id: 'q4',
  kind: 'DATE' as const,
  label: 'Disponible à partir du',
  options: [],
  required: true,
  knockout: false,
  accepted: [],
  position: 3,
  scoring: {
    steps: [
      { until: '2027-01-31', points: 4 },
      { until: '2027-01-05', points: 8 },
    ],
  },
};
const why = {
  id: 'q5',
  kind: 'SHORT_TEXT' as const,
  label: 'Pourquoi ce poste ?',
  options: [],
  required: false,
  knockout: false,
  accepted: [],
  position: 4,
  scoring: null,
};

describe('points on the questions', () => {
  it('keeps the points a business sets, sorted, and drops a question worth nothing', () => {
    const [c, y, d, w] = normalizeQuestions([
      { ...choice },
      {
        ...years,
        scoring: {
          steps: [
            { min: '5', points: 10 },
            { min: 2, points: 5 },
          ],
        },
      },
      { ...start, scoring: { steps: [{ until: '2027-01-05', points: 8 }] } },
      { ...permis, scoring: { yes: 0, no: 0 } },
    ]);
    expect(c.scoring).toEqual({ points: [0, 5, 10] });
    expect(y.scoring).toEqual({
      steps: [
        { min: 2, points: 5 },
        { min: 5, points: 10 },
      ],
    });
    expect(d.scoring).toEqual({ steps: [{ until: '2027-01-05', points: 8 }] });
    expect(w.scoring).toBe(Prisma.DbNull);
  });

  it('refuses points out of range, missing ones, and points on a free answer', () => {
    const bad = (q: object) => () => normalizeQuestions([q as never]);
    expect(bad({ ...choice, scoring: { points: [0, 5] } })).toThrow(
      BadRequestException,
    );
    expect(bad({ ...choice, scoring: { points: [0, 5, 11] } })).toThrow(
      BadRequestException,
    );
    expect(bad({ ...permis, scoring: { yes: 2.5, no: 0 } })).toThrow(
      BadRequestException,
    );
    expect(
      bad({ ...start, scoring: { steps: [{ until: 'demain', points: 3 }] } }),
    ).toThrow(BadRequestException);
    expect(bad({ ...why, scoring: { points: [] } })).toThrow(
      BadRequestException,
    );
  });

  it('shows the points to the business, never to the candidate', () => {
    expect(ownerQuestion(choice).scoring).toEqual({ points: [0, 5, 10] });
    expect(candidateQuestion(choice)).not.toHaveProperty('scoring');
  });

  it('gives each answer its points and the most the question gives', () => {
    expect(answerPoints(choice, 'Moyen')).toEqual({ points: 5, max: 10 });
    expect(answerPoints(permis, 'no')).toEqual({ points: 0, max: 5 });
    expect(answerPoints(years, '1')).toEqual({ points: 0, max: 10 });
    expect(answerPoints(years, '3')).toEqual({ points: 5, max: 10 });
    expect(answerPoints(years, '12')).toEqual({ points: 10, max: 10 });
    // On or before the date: the earliest step gives the most.
    expect(answerPoints(start, '2027-01-02')).toEqual({ points: 8, max: 8 });
    expect(answerPoints(start, '2027-01-20')).toEqual({ points: 4, max: 8 });
    expect(answerPoints(start, '2027-03-01')).toEqual({ points: 0, max: 8 });
    expect(answerPoints(why, 'Parce que')).toBeNull();
  });

  it('scores the answers out of 100, an unanswered scored question counting nothing got', () => {
    const r = checkAnswers(
      [choice, permis, years, start, why],
      [
        { questionId: 'q1', value: 'Expert' },
        { questionId: 'q2', value: 'yes' },
        { questionId: 'q4', value: '2027-01-20' },
      ],
    );
    // 10 + 5 + 0 (q3 skipped) + 4, out of 10 + 5 + 10 + 8 = 33.
    expect(r.answersScore).toBe(Math.round((19 / 33) * 100));
    expect(r.rows.find((x) => x.question_id === 'q1')).toMatchObject({
      points: 10,
      max_points: 10,
    });
  });

  it('has no answers score when the offer scores nothing', () => {
    expect(
      checkAnswers([why], [{ questionId: 'q5', value: 'Parce que' }])
        .answersScore,
    ).toBeNull();
    expect(answersScore([why], [])).toBeNull();
  });
});

describe('rescoreAnswers', () => {
  it('re-scores the answers given, by label and kind, and leaves éliminatoire results alone', async () => {
    const run = (writes: unknown[]) => Promise.resolve(writes);
    const prisma: any = {
      offerQuestion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'n1',
            kind: 'CHOICE',
            label: 'Niveau en Excel',
            options: choice.options,
            scoring: { points: [0, 2, 10] },
          },
        ]),
      },
      applicationAnswer: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'x1',
            application_id: 'a1',
            label: 'Niveau en Excel',
            kind: 'CHOICE',
            value: 'Moyen',
          },
          {
            id: 'x2',
            application_id: 'a1',
            label: 'Question retirée',
            kind: 'YES_NO',
            value: 'yes',
          },
        ]),
        update: jest.fn((args) => ({ answer: args })),
      },
      application: { update: jest.fn((args) => ({ app: args })) },
      externalApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'e1',
            answers: [
              {
                label: 'Niveau en Excel',
                kind: 'CHOICE',
                value: 'Expert',
                passed: null,
              },
            ],
          },
          { id: 'e2', answers: [] },
        ]),
        update: jest.fn((args) => ({ ext: args })),
      },
      $transaction: jest.fn(run),
    };
    await rescoreAnswers(prisma, 'o1');
    expect(
      prisma.applicationAnswer.update.mock.calls.map((c: any[]) => c[0].data),
    ).toEqual([
      { question_id: 'n1', points: 2, max_points: 10 },
      { question_id: null, points: null, max_points: null },
    ]);
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: 'a1' },
      data: { answers_score: 20 },
    });
    expect(prisma.externalApplication.update).toHaveBeenCalledTimes(1);
    expect(prisma.externalApplication.update.mock.calls[0][0].data).toEqual({
      answers: [
        {
          label: 'Niveau en Excel',
          kind: 'CHOICE',
          value: 'Expert',
          passed: null,
          points: 10,
          max: 10,
        },
      ],
      answers_score: 100,
    });
    // Nothing touches knocked_out or passed.
    expect(JSON.stringify(prisma.application.update.mock.calls)).not.toContain(
      'knocked_out',
    );
  });
});
