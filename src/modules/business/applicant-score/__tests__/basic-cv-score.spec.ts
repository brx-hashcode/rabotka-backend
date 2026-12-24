import { cardScore } from '../../careers/practical-test';
import {
  basicCv,
  basicCvView,
  type BasicCvOffer,
  forgetBasicCv,
  storedBasicCv,
} from '../basic-cv-score';
import { SKILLS } from '../cv-lexicon';
import { outsideRulesScore, RULES_DEFAULTS } from '../rules-score';

const NOW = new Date('2026-12-15T00:00:00Z');

const offer = (over: Partial<BasicCvOffer> = {}): BasicCvOffer => ({
  title: 'Comptable (H/F)',
  description:
    'Vous tenez la comptabilité OHADA, préparez les déclarations fiscales et la paie sur Sage et Excel. 3 ans d’expérience demandés. Anglais apprécié.',
  note: null,
  categoryName: 'Comptabilité & Finance',
  city: 'Brazzaville',
  isRemote: false,
  ...over,
});

const pad = ' Rigueur et ponctualité au quotidien.'.repeat(6);
const ACCOUNTANT = `Comptable. Brazzaville. Tenue de la comptabilité OHADA, bulletins de paie, TVA, logiciel Sage, tableaux Excel.
Comptable, Société X, janvier 2020 - décembre 2021.${pad}`;

const part = (cv: ReturnType<typeof basicCv>, key: string): any =>
  cv.parts.find((p) => p.key === key);

describe('basicCv', () => {
  it('marks the trade, the skills named, the years and the town', () => {
    const cv = basicCv(offer(), ACCOUNTANT, NOW);
    expect(cv.readable).toBe(true);
    expect(part(cv, 'trade').mark).toBe(100);
    expect(part(cv, 'skills').missing).toEqual(['english']);
    expect(part(cv, 'experience')).toMatchObject({
      found: 24,
      asked: 36,
      mark: 67,
    });
    expect(part(cv, 'location').mark).toBe(100);
  });

  it('ranks a CV of the trade above one of another', () => {
    const score = (text: string) =>
      outsideRulesScore({
        answersScore: null,
        testScore: null,
        cv: basicCv(offer(), text, NOW),
      }).score as number;
    const cook = `Cuisinier. Pointe-Noire. Préparation des repas, hygiène alimentaire. Cuisinier depuis 2015 - 2024.${pad}`;
    expect(score(ACCOUNTANT)).toBeGreaterThan(80);
    expect(score(cook)).toBeLessThan(15);
  });

  it('does not count the years of another trade', () => {
    const cv = basicCv(offer(), `Cuisinier, 10 ans d'expérience.${pad}`, NOW);
    expect(part(cv, 'trade').mark).toBe(0);
    expect(part(cv, 'experience').mark).toBeNull();
  });

  it('gives a trade named once, in passing, half its mark', () => {
    const cv = basicCv(
      offer(),
      `Hôtesse. ${'Rigueur et ponctualité au quotidien. '.repeat(12)} Relations avec le service comptabilité.`,
      NOW,
    );
    expect(part(cv, 'trade').mark).toBe(50);
  });

  it('does not take studies for work', () => {
    const cv = basicCv(
      offer(),
      `Comptable.${pad} Licence de gestion, université Marien Ngouabi, 2015 - 2018.${pad}`,
      NOW,
    );
    // No period of work found: unknown, not a beginner.
    expect(part(cv, 'experience')).toMatchObject({ found: null, mark: null });
  });

  it.each([
    ['Serveur ou serveuse', 'Serveuse au restaurant.'],
    ['Agent de sécurité de nuit', 'Agents de sécurité, vigile.'],
    ['Chauffeur-livreur', 'Chauffeur livreur en ville.'],
    ['Delivery driver', 'Chauffeur en ville.'],
  ])('reads « %s » in « %s »', (title, text) => {
    const cv = basicCv(
      offer({ title, categoryName: null }),
      `${text}${pad}`,
      NOW,
    );
    expect(part(cv, 'trade').mark).toBe(100);
  });

  it('leaves out what the offer does not ask, and a remote job’s town', () => {
    const cv = basicCv(
      offer({ description: 'Poste à pourvoir.', isRemote: true }),
      ACCOUNTANT,
      NOW,
    );
    expect(part(cv, 'skills').mark).toBeNull();
    expect(part(cv, 'experience').mark).toBeNull();
    expect(part(cv, 'location').mark).toBeNull();
  });

  it('scores nothing on a photo or a scan', () => {
    const cv = basicCv(offer(), '', NOW);
    expect(cv).toEqual({ readable: false, parts: [] });
    expect(
      outsideRulesScore({ answersScore: null, testScore: null, cv }).score,
    ).toBeNull();
    // Its answers still count.
    expect(
      outsideRulesScore({ answersScore: 60, testScore: null, cv }).score,
    ).toBe(60);
  });

  it('stays quick on a long hostile text', () => {
    const start = Date.now();
    basicCv(offer(), 'experience de 1 a '.repeat(900), NOW);
    basicCv(offer(), '2015 - '.repeat(2100), NOW);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

it('is replaced by the AI’s score, and says when it is the one shown', () => {
  const marks = { testScore: null, rulesScore: 55, basicCv: true };
  expect(cardScore({ ...marks, cvScore: null }, 40)).toEqual({
    score: 55,
    kind: 'BASIC',
  });
  expect(cardScore({ ...marks, cvScore: 80 }, 40)).toEqual({
    score: 80,
    kind: 'CV',
  });
});

it('keeps the score of a deleted CV, not what it says', () => {
  const cv = basicCv(offer(), ACCOUNTANT, NOW);
  const kept = forgetBasicCv(cv);
  expect(basicCvView(cv)?.found.length).toBeGreaterThan(2);
  expect(basicCvView(kept)).toMatchObject({ found: [], missing: [] });
  const score = (c: typeof cv | null) =>
    outsideRulesScore(
      { answersScore: null, testScore: null, cv: c },
      RULES_DEFAULTS,
    ).score;
  expect(score(kept)).toBe(score(cv));
  expect(forgetBasicCv(null)).toBeNull();
  expect(storedBasicCv({ other: 1 })).toBeNull();
});

it('names each skill once, in terms as they are compared', () => {
  expect(new Set(SKILLS.map((s) => s.key)).size).toBe(SKILLS.length);
  for (const t of SKILLS.flatMap((s) => s.terms)) {
    expect(t).toBe(t.toLowerCase());
    expect(t).not.toMatch(/[À-ÿ’]/);
  }
});
