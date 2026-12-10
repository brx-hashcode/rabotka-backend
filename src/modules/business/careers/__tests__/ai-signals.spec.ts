import { OfferQuestionKind } from '@prisma/client';
import {
  cleanTyping,
  likeness,
  parseReading,
  signalsOf,
  similarAnswers,
  type TextToRead,
  writtenAnswers,
} from '../ai-signals';

const MINE =
  'J’ai tenu la caisse du marché Total pendant quatre ans, avec deux vendeuses à former, et je connais déjà les habitués du quartier de Bacongo.';
const OTHER =
  'Après mon BTS à Pointe-Noire, j’ai rejoint une pharmacie où je gérais les stocks, les commandes et la relation avec les grossistes chaque matin.';

const answer = (
  value: string,
  label = 'Pourquoi vous ?',
  kind: OfferQuestionKind = OfferQuestionKind.LONG_TEXT,
) => ({ label, kind, value });

describe('the answers looked at', () => {
  it('are the written ones, never a voice answer or a choice', () => {
    expect(
      writtenAnswers([
        answer('a'),
        answer('b', 'Ville', OfferQuestionKind.SHORT_TEXT),
        answer('c', 'Voix', OfferQuestionKind.VOICE),
        answer('yes', 'Permis ?', OfferQuestionKind.YES_NO),
        null,
      ]).map((a) => a.value),
    ).toEqual(['a', 'b']);
    expect(writtenAnswers(null)).toEqual([]);
  });
});

describe('how an answer was typed', () => {
  const questions = [
    { id: 'q1', label: 'Pourquoi ?', kind: OfferQuestionKind.LONG_TEXT },
    { id: 'q2', label: 'Permis ?', kind: OfferQuestionKind.YES_NO },
  ];
  const typing = { pasted: 92.4 };

  it('is kept for the written questions of the offer', () => {
    expect(
      cleanTyping(
        [
          { questionId: 'q1', value: 'x', typing },
          { questionId: 'q2', value: 'yes', typing },
          { questionId: 'other', value: 'x', typing },
        ],
        questions,
      ),
    ).toEqual([{ label: 'Pourquoi ?', pasted: 92 }]);
  });

  it.each([
    ['nothing', undefined],
    ['text', 'lots'],
    ['a share over 100', { pasted: 101 }],
    ['a negative share', { pasted: -1 }],
    ['not a number', { pasted: NaN }],
    ['no number', { pasted: '50' }],
  ])('is dropped when it is %s', (_what, bad) => {
    expect(cleanTyping([{ questionId: 'q1', typing: bad }], questions)).toEqual(
      [],
    );
  });
});

describe('near-identical answers', () => {
  it('are told apart from different ones', () => {
    expect(likeness(MINE, MINE)).toBe(100);
    expect(
      likeness(MINE, MINE.toUpperCase().replace(/,/g, '').replace(/é/g, 'e')),
    ).toBeGreaterThan(90);
    expect(likeness(MINE, OTHER)).toBeLessThan(10);
    expect(likeness('', '')).toBe(0);
  });

  it('are found for the same question, the closest earlier candidate', () => {
    expect(
      similarAnswers(
        [answer(MINE)],
        [
          { id: 'x1', answers: [answer(OTHER)] },
          { id: 'x2', answers: [answer(`Bonjour. ${MINE}`)] },
          { id: 'x3', answers: [answer(MINE)] },
          { id: 'x4', answers: [answer(MINE, 'Autre question')] },
        ],
      ),
    ).toEqual([
      { label: 'Pourquoi vous ?', applicationId: 'x3', percent: 100 },
    ]);
  });

  it('are never said of short answers: everyone is free « dès lundi »', () => {
    const short = [answer('Oui, je suis disponible dès lundi prochain.')];
    expect(similarAnswers(short, [{ id: 'x1', answers: short }])).toEqual([]);
  });
});

describe('the model’s reading', () => {
  const texts: TextToRead[] = [
    {
      id: 'q1',
      label: 'Pourquoi ?',
      question: 'Pourquoi ?',
      text: 'Bien sûr, voici une réponse adaptée à votre offre. Je suis motivé.',
    },
    { id: 'cv', label: null, question: null, text: 'Caissier, marché Total.' },
  ];
  const raw = (reasons: unknown, level = 'HIGH') =>
    JSON.stringify({ texts: [{ id: 'q1', level, reasons }] });

  it('keeps the reasons whose quote is in the text', () => {
    const out = parseReading(
      `Voici :\n${raw([
        { quote: 'voici une réponse adaptée', why: 'reste de conversation' },
        { quote: 'ce que le candidat n’a pas écrit', why: 'inventé' },
      ])}`,
      texts,
    )!;
    expect(out.get('q1')).toMatchObject({
      level: 'HIGH',
      reasons: [{ why: 'reste de conversation' }],
    });
    // Not spoken of: nothing to show.
    expect(out.get('cv')).toEqual({ level: 'LOW', reasons: [] });
  });

  it('accuses nobody on an invented quote, or on none', () => {
    for (const reasons of [[{ quote: 'invention pure', why: 'x' }], [], null]) {
      expect(parseReading(raw(reasons), texts)!.get('q1')!.level).toBe('LOW');
    }
  });

  it('never takes a CV’s quote for an answer’s', () => {
    const out = parseReading(
      raw([{ quote: 'Caissier, marché Total', why: 'x' }]),
      texts,
    )!;
    expect(out.get('q1')!.level).toBe('LOW');
  });

  it('is null when it is not the JSON asked for', () => {
    expect(parseReading('Je pense que oui.', texts)).toBeNull();
    expect(parseReading('{"texts":', texts)).toBeNull();
    expect(
      parseReading('{"texts":[{"id":"q1","level":"SURE"}]}', texts),
    ).toBeNull();
  });
});

describe('what the business reads', () => {
  const reason = { quote: 'voici', why: 'reste de conversation' };
  const none = {
    typing: [],
    similar: [],
    cv_reading: null,
    answer_readings: null,
  };
  const row = (over: object) => ({
    id: 'a1',
    name: 'Awa Samba',
    answers: [answer(MINE)],
    hasCv: true,
    signals: none,
    ...over,
  });
  const label = 'Pourquoi vous ?';

  it('is nothing when nothing stands out, or was not looked at', () => {
    expect(signalsOf([row({}), row({ id: 'a2', signals: null })]).size).toBe(0);
  });

  it('says an answer was pasted, when nearly all of it was and it is long', () => {
    const typed = (pasted: number, value = MINE) =>
      signalsOf([
        row({
          answers: [answer(value)],
          signals: { ...none, typing: [{ label, pasted }] },
        }),
      ]).get('a1')?.answers[0].pasted;
    expect(typed(100)).toBe(100);
    expect(typed(79)).toBeUndefined();
    expect(typed(100, '12 rue Moe Pratt, Bacongo')).toBeUndefined();
  });

  it('says « presque identique » on both candidates', () => {
    const out = signalsOf([
      row({}),
      row({
        id: 'a2',
        name: 'Jean Mbemba',
        signals: {
          ...none,
          similar: [
            { label, applicationId: 'a1', percent: 96 },
            // Deleted since.
            { label, applicationId: 'gone', percent: 90 },
          ],
        },
      }),
    ]);
    expect(out.get('a1')!.answers[0].similarTo).toEqual([
      { applicationId: 'a2', name: 'Jean Mbemba', percent: 96 },
    ]);
    expect(out.get('a2')!.answers[0].similarTo).toEqual([
      { applicationId: 'a1', name: 'Awa Samba', percent: 96 },
    ]);
  });

  it('shows a strong reading only', () => {
    const read = (level: string) =>
      signalsOf([
        row({
          signals: {
            ...none,
            answer_readings: [{ label, level, reasons: [reason] }],
          },
        }),
      ]).get('a1')?.answers[0].ai;
    expect(read('HIGH')).toEqual([reason]);
    expect(read('MEDIUM')).toBeUndefined();
  });

  it('quotes the CV no more once it is deleted', () => {
    const signals = {
      ...none,
      cv_reading: { level: 'HIGH', reasons: [reason] },
    };
    expect(signalsOf([row({ signals })]).get('a1')!.cv).toEqual([reason]);
    expect(signalsOf([row({ signals, hasCv: false })]).size).toBe(0);
  });
});
