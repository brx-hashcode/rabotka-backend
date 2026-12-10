import type { Prisma } from '@prisma/client';
import {
  cardScore,
  gradeTest,
  readQuestions,
  readTestAnswers,
  testBadge,
  type TestQuestion,
} from '../careers/practical-test';
import { cleanReport } from '../interview/interview-report';

/**
 * What the recruitment knows of a candidate beyond the CV, for the CV chats:
 * where the application stands, the practical test (every answer), the
 * interviews and their « Compte rendu », the team's notes and Oui /
 * Peut-être / Non, and the references.
 *
 * Left out on purpose:
 * - the criterion ratings (« Grille d'entretien »): blind until a member has
 *   rated every criterion, and a chat's history is read by the whole team;
 * - the interview transcripts: the « Compte rendu » and the team's notes say
 *   what the call brought, at a fraction of the length;
 * - « S'entraîner à l'entretien »: the candidate's alone, never the business's;
 * - contact details (e-mail, phone), the referees' included.
 */

const member = { select: { name: true, role: true } } as const;

const INTERVIEW = {
  select: {
    id: true,
    starts_at: true,
    duration_minutes: true,
    mode: true,
    status: true,
    response_note: true,
    ended_at: true,
    call_started_at: true,
    report: { select: { notes: true, report: true } },
  },
} as const;

const TEAM = {
  team_notes: {
    where: { deleted_at: null },
    orderBy: { created_at: 'asc' },
    select: { body: true, created_at: true, member },
  },
  team_opinions: {
    orderBy: { updated_at: 'asc' },
    select: { verdict: true, member },
  },
} as const;

/** Loaded with a CV, for its dossier. */
export const DOSSIER_INCLUDE = {
  interviews: INTERVIEW,
  application: {
    select: {
      status: true,
      shortlisted_at: true,
      answers_score: true,
      created_at: true,
      interviews: INTERVIEW,
      ...TEAM,
    },
  },
  external_application: {
    select: {
      status: true,
      created_at: true,
      shortlisted_at: true,
      retained_at: true,
      refused_at: true,
      refusal_message: true,
      refused_automatically: true,
      withdrawn_at: true,
      knocked_out: true,
      answers_score: true,
      source: true,
      origin: true,
      referrer: { select: { name: true } },
      test_attempt: {
        select: {
          status: true,
          questions: true,
          answers: true,
          time_limit_minutes: true,
          sent_at: true,
          expires_at: true,
          started_at: true,
          submitted_at: true,
          score: true,
          points: true,
          max_points: true,
        },
      },
      reference_request: {
        select: {
          references: {
            select: {
              name: true,
              relationship: true,
              company: true,
              status: true,
              rehire: true,
              answers: true,
              answered_at: true,
              expires_at: true,
            },
          },
        },
      },
      interviews: INTERVIEW,
      ...TEAM,
    },
  },
} satisfies Prisma.CvScreeningResumeInclude;

export type DossierResume = Prisma.CvScreeningResumeGetPayload<{
  include: typeof DOSSIER_INCLUDE;
}>;

type Interview = DossierResume['interviews'][number];
type External = NonNullable<DossierResume['external_application']>;
type Attempt = NonNullable<External['test_attempt']>;
type TeamPart = {
  team_notes: External['team_notes'];
  team_opinions: External['team_opinions'];
};

/** A note or a report's notes, at most this long each: one rambling note must not drown the rest. */
const NOTE_CHARS = 1_200;

const day = (d: Date) => d.toISOString().slice(0, 10);
const cut = (s: string, max: number) =>
  s.length > max ? `${s.slice(0, max).trimEnd()}…` : s;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

const ROLE: Record<string, string> = {
  ADMIN: 'administrateur',
  RECRUITER: 'recruteur',
  REVIEWER: 'évaluateur',
};
const who = (m: { name: string; role: string }) =>
  `${m.name} (${ROLE[m.role] ?? m.role.toLowerCase()})`;

/**
 * The score the offer ranks the candidate by: the CV analysis mixed with a
 * graded test (business.test_cv_weight), as on the offer's cards. Null when
 * there is no graded test: the CV's own score is the one.
 */
export function overallScore(
  resume: Pick<DossierResume, 'score' | 'status' | 'external_application'>,
  cvWeight: number,
  now = new Date(),
): {
  score: number;
  cvScore: number;
  testScore: number;
  weight: number;
} | null {
  const testScore =
    testBadge(resume.external_application?.test_attempt, now)?.score ?? null;
  const cvScore = resume.status === 'SCORED' ? resume.score : null;
  if (cvScore === null || testScore === null || cvWeight <= 0) return null;
  const card = cardScore({ cvScore, testScore, rulesScore: null }, cvWeight);
  if (card.score === null || card.kind !== 'CV_TEST') return null;
  return {
    score: card.score,
    cvScore,
    testScore,
    weight: Math.min(cvWeight, 100),
  };
}

/** The score lines: the CV's, and the overall one once a test is graded. */
export function scoreLines(
  resume: Pick<DossierResume, 'score' | 'status' | 'external_application'>,
  cvWeight: number,
  now = new Date(),
): string {
  const overall = overallScore(resume, cvWeight, now);
  if (!overall) return `Score : ${resume.score ?? '?'}/100`;
  return [
    `Score global : ${overall.score}/100 (c’est celui qui classe le candidat sur l’offre : l’analyse du CV pour ${100 - overall.weight} %, le test pratique pour ${overall.weight} %)`,
    `Score de l’analyse du CV : ${overall.cvScore}/100`,
    `Score du test pratique : ${overall.testScore}/100`,
  ].join('\n');
}

/**
 * The dossier as the chat reads it, in French like the rest of its context;
 * null when there is nothing beyond the CV. Cut to `maxChars`.
 */
export function dossierText(
  resume: DossierResume,
  maxChars: number,
  now = new Date(),
): string | null {
  const ext = resume.external_application;
  const app = resume.application;
  const parts = [
    stageBlock(resume),
    ext ? testBlock(ext.test_attempt, now) : null,
    interviewsBlock(
      [
        ...resume.interviews,
        ...(ext?.interviews ?? []),
        ...(app?.interviews ?? []),
      ],
      now,
    ),
    teamBlock(ext ?? app),
    ext ? referencesBlock(ext.reference_request?.references ?? [], now) : null,
  ].filter((p): p is string => !!p);
  if (!parts.length) return null;
  const text = `Dossier du candidat dans ce recrutement :\n\n${parts.join('\n\n')}`;
  return cut(text, maxChars);
}

// ── Where the application stands ─────────────────────────────────────────

const APP_STATUS: Record<string, string> = {
  PENDING: 'reçue, sans réponse',
  VIEWED: 'vue, sans réponse',
  WAITING_PAYMENT: 'acceptée, contact en attente',
  ACCEPTED: 'retenue',
  REJECTED: 'refusée',
  CANCELLED: 'annulée',
  STARTED: 'en poste',
  END: 'mission terminée',
};

function stageBlock(resume: DossierResume): string | null {
  const ext = resume.external_application;
  const app = resume.application;
  if (ext) {
    const lines = [
      `- Candidature reçue le ${day(ext.created_at)}${ext.origin === 'IMPORT' ? ' (CV importé par l’équipe)' : ''}${ext.source ? `, source : ${ext.source}` : ''}.`,
      ext.referrer
        ? `- Cooptée par ${ext.referrer.name}, salarié de l’organisation.`
        : null,
      `- Étape : ${externalStage(ext)}.`,
      ext.refusal_message
        ? `- Message de refus envoyé : « ${cut(oneLine(ext.refusal_message), 300)} »`
        : null,
      ext.answers_score !== null
        ? `- Points obtenus aux questions de l’offre : ${ext.answers_score}/100.`
        : null,
      ext.knocked_out
        ? '- A mal répondu à une question éliminatoire de l’offre.'
        : null,
    ];
    return `#### Candidature\n${lines.filter(Boolean).join('\n')}`;
  }
  if (app) {
    const lines = [
      `- Candidature reçue par l’application Rabotka le ${day(app.created_at)}.`,
      `- Étape : ${app.shortlisted_at && (app.status === 'PENDING' || app.status === 'VIEWED') ? 'présélectionnée' : (APP_STATUS[app.status] ?? app.status)}.`,
      app.answers_score !== null
        ? `- Points obtenus aux questions de l’offre : ${app.answers_score}/100.`
        : null,
    ];
    return `#### Candidature\n${lines.filter(Boolean).join('\n')}`;
  }
  return null;
}

function externalStage(ext: External): string {
  if (ext.withdrawn_at || ext.status === 'WITHDRAWN') {
    return 'retirée par le candidat';
  }
  if (ext.status === 'RETAINED') {
    return `retenue${ext.retained_at ? ` le ${day(ext.retained_at)}` : ''}`;
  }
  if (ext.status === 'REFUSED') {
    return `refusée${ext.refused_at ? ` le ${day(ext.refused_at)}` : ''}${ext.refused_automatically ? ' (refus automatique de l’offre)' : ''}`;
  }
  return ext.shortlisted_at ? 'présélectionnée' : 'en attente de décision';
}

// ── Practical test ───────────────────────────────────────────────────────

function testBlock(attempt: Attempt | null, now: Date): string | null {
  if (!attempt)
    return '#### Test pratique\nAucun test pratique envoyé à ce candidat.';
  const status = testBadge(attempt, now)?.status ?? attempt.status;
  const head = `#### Test pratique\nEnvoyé le ${day(attempt.sent_at)}${attempt.time_limit_minutes ? `, ${attempt.time_limit_minutes} min pour le faire` : ', sans limite de temps'}.`;
  if (status === 'SENT') {
    return `${head}\nPas encore commencé (à rendre avant le ${day(attempt.expires_at)}).`;
  }
  if (status === 'STARTED') {
    return `${head}\nCommencé le ${attempt.started_at ? day(attempt.started_at) : '?'}, pas encore rendu.`;
  }
  if (status === 'EXPIRED')
    return `${head}\nJamais rendu : le délai est passé.`;
  if (status === 'CANCELLED') return `${head}\nAnnulé par l’équipe.`;

  const questions = readQuestions(attempt.questions);
  const answers = readTestAnswers(attempt.answers);
  const graded = gradeTest(questions, answers);
  const took =
    attempt.started_at && attempt.submitted_at
      ? Math.max(
          1,
          Math.round(
            (attempt.submitted_at.getTime() - attempt.started_at.getTime()) /
              60_000,
          ),
        )
      : null;
  const rows = questions.map((q, i) => {
    const r = graded.rows[i];
    return `${i + 1}. ${q.label} — réponse : ${answerText(q, r.answer)} — ${r.right ? 'juste' : `faux (attendu : ${expected(q)})`} — ${r.points}/${r.max} pt`;
  });
  return [
    head,
    `Rendu le ${attempt.submitted_at ? day(attempt.submitted_at) : '?'}${took ? ` en ${took} min` : ''} : ${attempt.score ?? graded.score}/100 (${attempt.points ?? graded.points} points sur ${attempt.max_points ?? graded.maxPoints}).`,
    ...rows,
  ].join('\n');
}

function answerText(q: TestQuestion, answer: string | null): string {
  if (answer === null) return '(sans réponse)';
  if (q.kind === 'CHOICE') return `« ${q.options[Number(answer)] ?? answer} »`;
  if (q.kind === 'YES_NO') return answer === 'yes' ? 'oui' : 'non';
  return answer;
}

function expected(q: TestQuestion): string {
  if (q.kind === 'CHOICE') {
    return q.correct.map((i) => `« ${q.options[i]} »`).join(' ou ');
  }
  if (q.kind === 'YES_NO') return q.correct === 'yes' ? 'oui' : 'non';
  return q.min === q.max ? String(q.min) : `entre ${q.min} et ${q.max}`;
}

// ── Interviews ───────────────────────────────────────────────────────────

const MODE: Record<string, string> = {
  IN_PERSON: 'sur place',
  PHONE: 'par téléphone',
  VIDEO: 'en visio',
};

function interviewsBlock(all: Interview[], now: Date): string | null {
  const seen = new Set<string>();
  const interviews = all
    .filter((i) => !seen.has(i.id) && seen.add(i.id))
    .sort((a, b) => a.starts_at.getTime() - b.starts_at.getTime());
  if (!interviews.length)
    return '#### Entretiens\nAucun entretien prévu ni passé.';
  return `#### Entretiens\n${interviews.map((i) => interviewText(i, now)).join('\n\n')}`;
}

function interviewText(i: Interview, now: Date): string {
  const held = !!(i.ended_at || i.call_started_at);
  const state =
    i.status === 'CANCELLED'
      ? 'annulé'
      : i.status === 'DECLINED'
        ? 'refusé par le candidat'
        : i.status === 'RESCHEDULE_REQUESTED'
          ? 'le candidat demande un autre horaire'
          : held
            ? 'tenu'
            : i.starts_at <= now
              ? 'date passée'
              : i.status === 'CONFIRMED'
                ? 'confirmé par le candidat, à venir'
                : 'à venir, sans réponse du candidat';
  const lines = [
    `- Entretien ${MODE[i.mode] ?? ''} du ${day(i.starts_at)} (${i.duration_minutes} min) : ${state}.`,
    i.response_note
      ? `  Mot du candidat : « ${cut(oneLine(i.response_note), 300)} »`
      : null,
  ];
  const notes = i.report?.notes?.trim();
  if (notes)
    lines.push(`  Notes de l’équipe : ${cut(oneLine(notes), NOTE_CHARS)}`);
  const report = i.report?.report ? cleanReport(i.report.report) : null;
  if (report?.resume) {
    lines.push(`  Compte rendu : ${report.resume}`);
    if (report.pointsForts.length)
      lines.push(`  Points forts : ${report.pointsForts.join(' ; ')}`);
    if (report.pointsDeVigilance.length)
      lines.push(
        `  Points de vigilance : ${report.pointsDeVigilance.join(' ; ')}`,
      );
    for (const r of report.reponsesCles)
      lines.push(`  Q : ${r.question} — R : ${r.reponse}`);
    const p = report.infosPratiques;
    const practical = [
      p.disponibilite && `disponibilité : ${p.disponibilite}`,
      p.pretentions && `prétentions : ${p.pretentions}`,
      p.mobilite && `mobilité : ${p.mobilite}`,
    ].filter(Boolean);
    if (practical.length)
      lines.push(`  Infos pratiques : ${practical.join(' ; ')}`);
    if (report.avisRecruteur)
      lines.push(`  Avis du recruteur : ${report.avisRecruteur}`);
    if (report.prochainesEtapes.length)
      lines.push(
        `  Prochaines étapes : ${report.prochainesEtapes.join(' ; ')}`,
      );
  }
  return lines.filter(Boolean).join('\n');
}

// ── The team ─────────────────────────────────────────────────────────────

const VERDICT: Record<string, string> = {
  YES: 'Oui',
  MAYBE: 'Peut-être',
  NO: 'Non',
};

function teamBlock(team: TeamPart | null | undefined): string | null {
  if (!team) return null;
  const opinions = team.team_opinions.map(
    (o) => `- ${who(o.member)} : ${VERDICT[o.verdict] ?? o.verdict}`,
  );
  const notes = team.team_notes.map(
    (n) =>
      `- ${who(n.member)}, le ${day(n.created_at)} : ${cut(oneLine(n.body), NOTE_CHARS)}`,
  );
  if (!opinions.length && !notes.length) return null;
  return [
    '#### Avis de l’équipe (des opinions, pas des faits)',
    opinions.length ? `Oui / Peut-être / Non :\n${opinions.join('\n')}` : null,
    notes.length ? `Notes :\n${notes.join('\n')}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

// ── References ───────────────────────────────────────────────────────────

const REHIRE: Record<string, string> = {
  YES: 'oui',
  MAYBE: 'peut-être',
  NO: 'non',
};

type Ref = NonNullable<External['reference_request']>['references'][number];

function referencesBlock(refs: Ref[], now: Date): string | null {
  const live = refs.filter((r) => r.status !== 'CANCELLED');
  if (!live.length) return null;
  const rows = live.map((r) => {
    const name = `${r.name} (${r.relationship}${r.company ? `, ${r.company}` : ''})`;
    if (r.status === 'DECLINED') return `- ${name} : a refusé de répondre.`;
    if (r.status !== 'ANSWERED') {
      return r.status === 'EXPIRED' || r.expires_at <= now
        ? `- ${name} : n’a pas répondu à temps.`
        : `- ${name} : réponse attendue.`;
    }
    const answers = Array.isArray(r.answers)
      ? r.answers.flatMap((a) => {
          if (!a || typeof a !== 'object' || Array.isArray(a)) return [];
          const { question, answer } = a as Record<string, unknown>;
          return typeof question === 'string' &&
            typeof answer === 'string' &&
            answer.trim()
            ? [`  Q : ${question} — R : ${cut(oneLine(answer), 500)}`]
            : [];
        })
      : [];
    return [
      `- ${name}, a répondu le ${r.answered_at ? day(r.answered_at) : '?'}${r.rehire ? ` — le réembaucherait : ${REHIRE[r.rehire] ?? r.rehire}` : ''}.`,
      ...answers,
    ].join('\n');
  });
  return `#### Références\n${rows.join('\n')}`;
}
