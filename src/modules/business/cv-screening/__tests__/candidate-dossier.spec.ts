import {
  DOSSIER_INCLUDE,
  dossierText,
  overallScore,
  scoreLines,
  type DossierResume,
} from '../candidate-dossier';

const NOW = new Date('2026-12-09T12:00:00Z');
const d = (iso: string) => new Date(iso);

const alice = { name: 'Alice Mbemba', role: 'RECRUITER' };
const paul = { name: 'Paul Ngoma', role: 'REVIEWER' };

const QUESTIONS = [
  {
    kind: 'CHOICE',
    label: 'Quel état montre la trésorerie ?',
    options: ['Le bilan', 'Le tableau des flux', 'Le grand livre'],
    correct: [1],
    points: 4,
  },
  {
    kind: 'YES_NO',
    label: 'Un amortissement sort-il du cash ?',
    correct: 'no',
    points: 2,
  },
  {
    kind: 'NUMBER',
    label: 'Marge en % (CA 200, coût 150)',
    min: 25,
    max: 25,
    points: 4,
  },
];

function attempt(over: Record<string, unknown> = {}) {
  return {
    status: 'SUBMITTED',
    questions: QUESTIONS,
    answers: ['1', 'yes', '25'],
    time_limit_minutes: 30,
    sent_at: d('2026-12-01T08:00:00Z'),
    expires_at: d('2026-12-08T08:00:00Z'),
    started_at: d('2026-12-02T09:00:00Z'),
    submitted_at: d('2026-12-02T09:21:00Z'),
    score: 80,
    points: 8,
    max_points: 10,
    ...over,
  };
}

function external(over: Record<string, unknown> = {}) {
  return {
    status: 'PENDING',
    created_at: d('2026-11-28T10:00:00Z'),
    shortlisted_at: d('2026-11-30T10:00:00Z'),
    retained_at: null,
    refused_at: null,
    refusal_message: null,
    refused_automatically: false,
    withdrawn_at: null,
    knocked_out: false,
    answers_score: 70,
    source: 'linkedin',
    origin: 'CAREERS',
    referrer: null,
    test_attempt: attempt(),
    reference_request: null,
    interviews: [],
    team_notes: [],
    team_opinions: [],
    ...over,
  };
}

function resume(over: Partial<Record<keyof DossierResume, unknown>> = {}) {
  return {
    id: 'r1',
    status: 'SCORED',
    score: 91,
    interviews: [],
    application: null,
    external_application: external(),
    ...over,
  } as unknown as DossierResume;
}

const interview = (over: Record<string, unknown> = {}) => ({
  id: 'i1',
  starts_at: d('2026-12-05T09:00:00Z'),
  duration_minutes: 45,
  mode: 'VIDEO',
  status: 'CONFIRMED',
  response_note: null,
  ended_at: d('2026-12-05T09:50:00Z'),
  call_started_at: d('2026-12-05T09:02:00Z'),
  report: {
    notes: 'Très à l’aise sur Excel, hésite sur les flux de trésorerie.',
    report: {
      resume: 'Bon entretien, profil solide en analyse.',
      pointsForts: ['Modélisation Excel'],
      pointsDeVigilance: ['Prévisions de trésorerie peu pratiquées'],
      reponsesCles: [
        { question: 'Disponibilité ?', reponse: 'Un mois de préavis.' },
      ],
      infosPratiques: {
        disponibilite: 'janvier 2027',
        pretentions: '',
        mobilite: '',
      },
      avisRecruteur: 'À revoir avec le DAF.',
      prochainesEtapes: ['Second entretien'],
    },
  },
  ...over,
});

describe('candidate dossier', () => {
  describe('what is loaded', () => {
    it('never loads the blind ratings, the transcripts, the practice or contact details', () => {
      const text = JSON.stringify(DOSSIER_INCLUDE);
      expect(text).not.toMatch(/team_ratings|transcript|practice|email|phone/);
    });
  });

  describe('scores', () => {
    it('gives the offer’s overall score once the test is graded, with what makes it', () => {
      // 91 × 70 % + 80 × 30 % = 87.7
      expect(overallScore(resume(), 30, NOW)).toEqual({
        score: 88,
        cvScore: 91,
        testScore: 80,
        weight: 30,
      });
      const lines = scoreLines(resume(), 30, NOW);
      expect(lines).toContain('Score global : 88/100');
      expect(lines).toContain('Score de l’analyse du CV : 91/100');
      expect(lines).toContain('Score du test pratique : 80/100');
    });

    it('keeps the CV’s score alone without a graded test, or with the weight at 0', () => {
      const notTaken = resume({
        external_application: external({
          test_attempt: attempt({ status: 'SENT', score: null }),
        }),
      });
      expect(overallScore(notTaken, 30, NOW)).toBeNull();
      expect(scoreLines(notTaken, 30, NOW)).toBe('Score : 91/100');
      expect(overallScore(resume(), 0, NOW)).toBeNull();
    });
  });

  describe('the text', () => {
    it('lists every test answer, right or wrong, with the expected one', () => {
      const text = dossierText(resume(), 20_000, NOW)!;
      expect(text).toContain(
        'Rendu le 2026-12-02 en 21 min : 80/100 (8 points sur 10)',
      );
      expect(text).toContain(
        'réponse : « Le tableau des flux » — juste — 4/4 pt',
      );
      expect(text).toContain('réponse : oui — faux (attendu : non) — 0/2 pt');
      expect(text).toContain('réponse : 25 — juste');
    });

    it('says when no test was sent, rather than nothing', () => {
      const text = dossierText(
        resume({ external_application: external({ test_attempt: null }) }),
        20_000,
        NOW,
      )!;
      expect(text).toContain('Aucun test pratique envoyé à ce candidat.');
    });

    it('says a test is still out, or was never handed in', () => {
      const out = dossierText(
        resume({
          external_application: external({
            test_attempt: attempt({ status: 'SENT', score: null }),
          }),
        }),
        20_000,
        NOW,
      )!;
      expect(out).toContain('Jamais rendu');
      const fresh = dossierText(
        resume({
          external_application: external({
            test_attempt: attempt({
              status: 'SENT',
              score: null,
              expires_at: d('2026-12-20T00:00:00Z'),
            }),
          }),
        }),
        20_000,
        NOW,
      )!;
      expect(fresh).toContain(
        'Pas encore commencé (à rendre avant le 2026-12-20)',
      );
    });

    it('tells each interview once, with the team’s notes and the compte rendu', () => {
      const once = interview();
      const text = dossierText(
        resume({
          interviews: [once],
          external_application: external({ interviews: [once] }),
        }),
        20_000,
        NOW,
      )!;
      expect(text.match(/Entretien en visio du 2026-12-05/g)).toHaveLength(1);
      expect(text).toContain(': tenu.');
      expect(text).toContain('Notes de l’équipe : Très à l’aise sur Excel');
      expect(text).toContain('Compte rendu : Bon entretien');
      expect(text).toContain(
        'Points de vigilance : Prévisions de trésorerie peu pratiquées',
      );
      expect(text).toContain('Q : Disponibilité ? — R : Un mois de préavis.');
      expect(text).toContain('Avis du recruteur : À revoir avec le DAF.');
    });

    it('says when no interview took place', () => {
      expect(dossierText(resume(), 20_000, NOW)).toContain(
        'Aucun entretien prévu ni passé.',
      );
    });

    it('gives the team’s opinions and notes as opinions, with their author', () => {
      const text = dossierText(
        resume({
          external_application: external({
            team_opinions: [{ verdict: 'YES', member: alice }],
            team_notes: [
              {
                body: 'Très bon contact au téléphone.',
                created_at: d('2026-12-03T10:00:00Z'),
                member: paul,
              },
            ],
          }),
        }),
        20_000,
        NOW,
      )!;
      expect(text).toContain('Avis de l’équipe (des opinions, pas des faits)');
      expect(text).toContain('- Alice Mbemba (recruteur) : Oui');
      expect(text).toContain(
        '- Paul Ngoma (évaluateur), le 2026-12-03 : Très bon contact au téléphone.',
      );
    });

    it('gives the referees’ answers, never their address', () => {
      const text = dossierText(
        resume({
          external_application: external({
            reference_request: {
              references: [
                {
                  name: 'Jean Okemba',
                  relationship: 'Ancien responsable',
                  company: 'BCD',
                  status: 'ANSWERED',
                  rehire: 'YES',
                  answers: [
                    { question: 'Ses points forts ?', answer: 'Rigoureux.' },
                  ],
                  answered_at: d('2026-12-04T10:00:00Z'),
                  expires_at: d('2026-12-10T10:00:00Z'),
                },
                {
                  name: 'Marie Itoua',
                  relationship: 'Collègue',
                  company: null,
                  status: 'CANCELLED',
                  rehire: null,
                  answers: null,
                  answered_at: null,
                  expires_at: d('2026-12-10T10:00:00Z'),
                },
              ],
            },
          }),
        }),
        20_000,
        NOW,
      )!;
      expect(text).toContain(
        'Jean Okemba (Ancien responsable, BCD), a répondu le 2026-12-04 — le réembaucherait : oui.',
      );
      expect(text).toContain('Q : Ses points forts ? — R : Rigoureux.');
      expect(text).not.toContain('Marie Itoua');
    });

    it('says where the application stands', () => {
      const text = dossierText(
        resume({
          external_application: external({
            status: 'REFUSED',
            refused_at: d('2026-12-06T10:00:00Z'),
            refusal_message: 'Merci, profil retenu ailleurs.',
            referrer: { name: 'Sami' },
          }),
        }),
        20_000,
        NOW,
      )!;
      expect(text).toContain('Étape : refusée le 2026-12-06.');
      expect(text).toContain(
        'Message de refus envoyé : « Merci, profil retenu ailleurs. »',
      );
      expect(text).toContain('Cooptée par Sami');
    });

    it('still tells a CV with no application that no interview took place, and is cut to its length', () => {
      expect(
        dossierText(resume({ external_application: null }), 20_000, NOW),
      ).toContain('Aucun entretien');
      const long = dossierText(resume(), 200, NOW)!;
      expect(long.length).toBeLessThanOrEqual(201);
      expect(long.endsWith('…')).toBe(true);
    });
  });
});
